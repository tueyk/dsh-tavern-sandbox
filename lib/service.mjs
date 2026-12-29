// 宿主适配层：整局数据读写、串行写入、最近两轮召回与调试记录。

import { randomUUID } from 'node:crypto'

import {
  addRecord,
  byteLength,
  editRecord,
  normalizeStore,
  restoreRecord,
  retireRecord,
} from './store.mjs'
import { RECALL_BUDGET, RECENT_TURN_COUNT, computeRecall } from './recall.mjs'

export const HANDLER_PREFIX = 'dsh-tavern-sandbox/'
const MAX_DRAFT_CHUNK_CHARS = 128 * 1024
const MAX_OPEN_DRAFTS = 64
const DRAFT_ACTIONS = new Set(['save-entity', 'save-fact', 'save-profile'])
const MAX_HANDLER_RESULT_CHARS = 4 * 1024 * 1024
const RESULT_SAFE_CHARS = MAX_HANDLER_RESULT_CHARS - 8 * 1024
const READ_CHUNK_CHARS = 512 * 1024
const MAX_OPEN_PAGES = 4

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function warn(...args) {
  try { console.warn('[dsh-tavern-sandbox]', ...args) } catch { /* ignore */ }
}

export function createMemoryService(tavern) {
  const receipts = new Map()
  const queues = new Map()
  const drafts = new Map()
  const pages = new Map()

  function missingCapabilities() {
    const required = [
      'readGameData',
      'saveGameData',
      'turnSection',
      'getHistory',
      'getTurnState',
    ]
    return required.filter(name => typeof tavern?.[name] !== 'function')
  }

  function hostStatus() {
    const missing = missingCapabilities()
    return {
      ok: missing.length === 0,
      missing,
      recallBudget: RECALL_BUDGET,
      apiVersion: tavern?.apiVersion ?? null,
    }
  }

  function requireHostReady() {
    const status = hostStatus()
    if (!status.ok) {
      throw codedError('HOST_MISSING', `宿主缺少接口：${status.missing.join('、')}`)
    }
  }

  function requireGameId(gameId) {
    if (typeof gameId !== 'string' || !gameId.trim()) throw codedError('INVALID_ARGUMENT', '缺少对局 ID')
    return gameId
  }

  async function readStore(gameId) {
    if (typeof tavern?.readGameData !== 'function') {
      throw codedError('HOST_MISSING', '宿主缺少接口：readGameData')
    }
    const raw = await tavern.readGameData({ gameId })
    return normalizeStore(raw)
  }

  function meta(store) {
    return {
      bytes: byteLength(store),
      recallBudget: RECALL_BUDGET,
    }
  }

  function enqueue(gameId, task) {
    const previous = queues.get(gameId) || Promise.resolve()
    const run = previous.then(task, task)
    const settled = run.then(() => undefined, () => undefined)
    queues.set(gameId, settled)
    settled.finally(() => {
      if (queues.get(gameId) === settled) queues.delete(gameId)
    })
    return run
  }

  async function applyWrite(gameId, mutate) {
    requireHostReady()
    requireGameId(gameId)
    return enqueue(gameId, async () => {
      const store = await readStore(gameId)
      const result = mutate(store)
      const nextStore = result.store
      if (typeof tavern?.saveGameData !== 'function') {
        throw codedError('HOST_MISSING', '宿主缺少接口：saveGameData')
      }
      await tavern.saveGameData({ gameId, data: nextStore })
      return {
        meta: meta(nextStore),
        id: result.id,
        revision: result.revision,
      }
    })
  }

  async function read(args) {
    const gameId = requireGameId(args?.gameId)
    const store = await readStore(gameId)
    return { store, meta: meta(store) }
  }

  async function readTransport(args) {
    const result = await read(args)
    const text = JSON.stringify(result.store)
    if (text.length <= RESULT_SAFE_CHARS) return result
    const gameId = requireGameId(args?.gameId)
    if (pages.size >= MAX_OPEN_PAGES) {
      const oldest = pages.keys().next().value
      if (oldest !== undefined) pages.delete(oldest)
    }
    const pageToken = `read_${randomUUID()}`
    pages.set(pageToken, { gameId, text })
    return { meta: result.meta, pageToken, length: text.length }
  }

  function openPage(args) {
    const gameId = requireGameId(args?.gameId)
    const pageToken = args?.pageToken
    if (typeof pageToken !== 'string' || !pageToken) throw codedError('INVALID_ARGUMENT', '缺少读取分页标识')
    const page = pages.get(pageToken)
    if (!page || page.gameId !== gameId) throw codedError('NOT_FOUND', '读取分页已失效')
    return page
  }

  function readChunk(args) {
    const page = openPage(args)
    const offset = args?.offset
    if (!Number.isInteger(offset) || offset < 0 || offset > page.text.length) {
      throw codedError('INVALID_ARGUMENT', '读取分页偏移无效')
    }
    const chunk = page.text.slice(offset, offset + READ_CHUNK_CHARS)
    return { chunk, nextOffset: offset + chunk.length, length: page.text.length }
  }

  function readEnd(args) {
    const gameId = requireGameId(args?.gameId)
    const pageToken = args?.pageToken
    const page = typeof pageToken === 'string' ? pages.get(pageToken) : undefined
    if (page && page.gameId === gameId) {
      pages.delete(pageToken)
      return { ended: true }
    }
    return { ended: false }
  }

  async function saveFact(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => {
      if (args?.id) return editRecord(store, args.id, args?.data, args?.baseRev, new Date(), 'fact')
      return addRecord(store, 'fact', args?.data, new Date())
    })
  }

  async function saveEntity(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => {
      if (args?.id) return editRecord(store, args.id, args?.data, args?.baseRev, new Date(), 'entity')
      return addRecord(store, 'entity', args?.data, new Date())
    })
  }

  async function saveProfile(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => {
      if (args?.id) return editRecord(store, args.id, args?.data, args?.baseRev, new Date(), 'profileVariable')
      return addRecord(store, 'profileVariable', args?.data, new Date())
    })
  }

  async function retire(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => retireRecord(store, args?.id, args?.baseRev, new Date()))
  }

  async function restore(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => restoreRecord(store, args?.id, args?.rev, new Date(), args?.baseRev))
  }

  async function readRecentContext(gameId) {
    if (typeof tavern?.getTurnState !== 'function' || typeof tavern?.getHistory !== 'function') {
      return { history: [], state: null }
    }
    const state = await tavern.getTurnState({ gameId })
    const latest = Number(state?.turn)
    if (!Number.isFinite(latest) || latest < 1) return { history: [], state }
    // 多取一轮：宿主可能因最新轮未写完或还在结算而过滤掉最后一轮；
    // 取回来后再只保留最近两轮已完成的记录。
    const from = Math.max(1, latest - RECENT_TURN_COUNT)
    const rows = await tavern.getHistory({ gameId, from, to: latest })
    const sorted = Array.isArray(rows)
      ? rows.filter(row => row && typeof row === 'object').slice()
      : []
    sorted.sort((a, b) => {
      const left = Number(a.turn)
      const right = Number(b.turn)
      if (Number.isFinite(left) && Number.isFinite(right) && left !== right) return left - right
      return 0
    })
    return { history: sorted.slice(-RECENT_TURN_COUNT), state }
  }

  function failureReceipt(gameId, turn, error) {
    return {
      budget: RECALL_BUDGET,
      totalEntities: 0,
      totalFacts: 0,
      totalProfiles: 0,
      unlinkedFacts: 0,
      matchedEntities: [],
      included: [],
      omitted: [],
      outputLength: 0,
      inputLength: 0,
      historyTurns: 0,
      queryLength: 0,
      queryPreview: '',
      gameId,
      turn,
      textVersion: null,
      at: new Date().toISOString(),
      error: String(error?.message || error),
    }
  }

  async function recallText(args) {
    const gameId = args?.gameId
    const requestedTurn = Number.isFinite(Number(args?.turn)) ? Number(args.turn) : null
    try {
      if (typeof gameId !== 'string' || !gameId.trim()) return ''
      const status = hostStatus()
      if (!status.ok) {
        receipts.set(gameId, failureReceipt(gameId, requestedTurn, `宿主缺少接口：${status.missing.join('、')}`))
        return ''
      }
      const store = await readStore(gameId)
      let history = []
      let state = null
      try {
        const recent = await readRecentContext(gameId)
        history = recent.history
        state = recent.state
      } catch (error) {
        warn('读取最近楼层失败，只按本回合输入召回:', error?.message || error)
      }
      const result = computeRecall(store, { input: args?.input, history })
      receipts.set(gameId, {
        ...result.receipt,
        gameId,
        turn: requestedTurn ?? (Number.isFinite(Number(state?.turn)) ? Number(state.turn) : null),
        textVersion: typeof state?.textVersion === 'string' ? state.textVersion : null,
        at: new Date().toISOString(),
      })
      return result.text
    } catch (error) {
      warn('召回失败，跳过本段:', error?.message || error)
      if (typeof gameId === 'string' && gameId.trim()) {
        receipts.set(gameId, failureReceipt(gameId, requestedTurn, error))
      }
      return ''
    }
  }

  function recallDebug(args) {
    const gameId = requireGameId(args?.gameId)
    return receipts.get(gameId) || null
  }

  function beginWrite(args) {
    requireHostReady()
    const gameId = requireGameId(args?.gameId)
    if (drafts.size >= MAX_OPEN_DRAFTS) {
      const oldest = drafts.keys().next().value
      if (oldest !== undefined) drafts.delete(oldest)
    }
    const draftId = `draft_${randomUUID()}`
    drafts.set(draftId, { gameId, chunks: [], size: 0 })
    return { draftId }
  }

  function openDraft(args) {
    const gameId = requireGameId(args?.gameId)
    const draftId = args?.draftId
    if (typeof draftId !== 'string' || !draftId) throw codedError('INVALID_ARGUMENT', '缺少草稿 ID')
    const draft = drafts.get(draftId)
    if (!draft || draft.gameId !== gameId) throw codedError('NOT_FOUND', '草稿不存在或已失效')
    return { gameId, draftId, draft }
  }

  function appendWrite(args) {
    requireHostReady()
    const { draft } = openDraft(args)
    const chunk = args?.chunk
    if (typeof chunk !== 'string') throw codedError('INVALID_ARGUMENT', '分块必须是字符串')
    if (chunk.length > MAX_DRAFT_CHUNK_CHARS) throw codedError('INVALID_ARGUMENT', '分块过长')
    if (chunk) {
      draft.chunks.push(chunk)
      draft.size += chunk.length
    }
    return { size: draft.size }
  }

  async function commitWrite(args) {
    requireHostReady()
    const { gameId, draftId, draft } = openDraft(args)
    drafts.delete(draftId)
    let payload
    try {
      payload = JSON.parse(draft.chunks.join(''))
    } catch {
      throw codedError('INVALID_ARGUMENT', '保存内容格式无效')
    }
    const action = payload?.action
    const body = payload?.args
    if (!DRAFT_ACTIONS.has(action)) throw codedError('INVALID_ARGUMENT', '不支持的保存操作')
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw codedError('INVALID_ARGUMENT', '保存内容格式无效')
    const request = { ...body, gameId }
    if (action === 'save-entity') return await saveEntity(request)
    if (action === 'save-fact') return await saveFact(request)
    return await saveProfile(request)
  }

  function cancelWrite(args) {
    const { draftId } = openDraft(args)
    drafts.delete(draftId)
    return { cancelled: true }
  }

  return {
    hostStatus,
    status: hostStatus,
    read,
    readTransport,
    readChunk,
    readEnd,
    saveEntity,
    saveFact,
    saveProfile,
    retire,
    restore,
    recallText,
    recallDebug,
    beginWrite,
    appendWrite,
    commitWrite,
    cancelWrite,
  }
}
