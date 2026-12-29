// 宿主适配层：整局数据读写、串行写入、最近两轮召回与调试记录。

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
        store: nextStore,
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

  async function saveFact(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => {
      if (args?.id) return editRecord(store, args.id, args?.data, args?.baseRev, new Date())
      return addRecord(store, 'fact', args?.data, new Date())
    })
  }

  async function saveEntity(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => {
      if (args?.id) return editRecord(store, args.id, args?.data, args?.baseRev, new Date())
      return addRecord(store, 'entity', args?.data, new Date())
    })
  }

  async function saveProfile(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => {
      if (args?.id) return editRecord(store, args.id, args?.data, args?.baseRev, new Date())
      return addRecord(store, 'profileVariable', args?.data, new Date())
    })
  }

  async function retire(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => retireRecord(store, args?.id, args?.baseRev, new Date()))
  }

  async function restore(args) {
    const gameId = requireGameId(args?.gameId)
    return applyWrite(gameId, store => restoreRecord(store, args?.id, args?.rev, new Date()))
  }

  async function readRecentHistory(gameId) {
    if (typeof tavern?.getTurnState !== 'function' || typeof tavern?.getHistory !== 'function') return []
    const state = await tavern.getTurnState({ gameId })
    const latest = Number(state?.turn)
    if (!Number.isFinite(latest) || latest < 1) return []
    const from = Math.max(1, latest - RECENT_TURN_COUNT + 1)
    const rows = await tavern.getHistory({ gameId, from, to: latest })
    return Array.isArray(rows) ? rows : []
  }

  async function recallText(args) {
    const gameId = args?.gameId
    try {
      if (typeof gameId !== 'string' || !gameId.trim()) return ''
      if (!hostStatus().ok) return ''
      const store = await readStore(gameId)
      let history = []
      try {
        history = await readRecentHistory(gameId)
      } catch (error) {
        warn('读取最近楼层失败，只按本回合输入召回:', error?.message || error)
      }
      const result = computeRecall(store, { input: args?.input, history })
      receipts.set(gameId, {
        ...result.receipt,
        gameId,
        turn: Number.isFinite(Number(args?.turn)) ? Number(args?.turn) : null,
        at: new Date().toISOString(),
      })
      return result.text
    } catch (error) {
      warn('召回失败，跳过本段:', error?.message || error)
      return ''
    }
  }

  function recallDebug(args) {
    const gameId = requireGameId(args?.gameId)
    return receipts.get(gameId) || null
  }

  return {
    hostStatus,
    status: hostStatus,
    read,
    saveEntity,
    saveFact,
    saveProfile,
    retire,
    restore,
    recallText,
    recallDebug,
  }
}
