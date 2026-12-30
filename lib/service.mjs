// 宿主适配层：初始世界根 + 按轮增量、串行写入、最近两轮召回与调试记录。

import { randomUUID } from 'node:crypto'

import {
  SCHEMA,
  TURN_SCHEMA,
  addRecord,
  applyTurnIncrement,
  byteLength,
  editRecord,
  normalizeStore,
  normalizeTurnIncrement,
  promoteItem,
  restoreRecord,
  retireRecord,
} from './store.mjs'
import { RECALL_BUDGET, RECENT_TURN_COUNT, computeRecall } from './recall.mjs'
import { buildExportDocument, validateExportDocument } from './transfer.mjs'
import {
  MAX_PLUGIN_DATA_BYTES,
  addBackupEntry,
  appendErrorEntry,
  appendEventEntry,
  appendRecallEntry,
  ensureGame,
  findBackupEntry,
  fitPluginData,
  normalizePluginData,
  removeGameData,
} from './logs.mjs'

export const HANDLER_PREFIX = 'dsh-tavern-sandbox/'
export const MAX_TURN_RECORD_BYTES = 64 * 1024
const MAX_IMPORT_BYTES = MAX_PLUGIN_DATA_BYTES
const MAX_DRAFT_CHUNK_CHARS = 128 * 1024
const MAX_OPEN_DRAFTS = 64
const DRAFT_ACTIONS = new Set([
  'save-entity', 'save-fact', 'save-event', 'save-profile', 'save-view', 'save-rule', 'save-item', 'promote-item',
  'import-memory',
])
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
      'saveTurnData',
      'listTurnData',
      'turnSection',
      'getHistory',
      'getTurnState',
      'readPluginData',
      'savePluginData',
      'onGameRemoved',
    ]
    const missing = required.filter(name => typeof tavern?.[name] !== 'function')
    // 当前宿主只有在提供分页读取按轮数据的能力时才保证 listTurnData 可用。
    if (tavern?.capabilities && typeof tavern.capabilities === 'object' && tavern.capabilities.turnDataPage !== 1) {
      missing.push('turnDataPage')
    }
    return missing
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
      throw codedError('HOST_MISSING', `宿主缺少接口或能力：${status.missing.join('、')}`)
    }
  }

  function requireGameId(gameId) {
    if (typeof gameId !== 'string' || !gameId.trim()) throw codedError('INVALID_ARGUMENT', '缺少对局 ID')
    return gameId
  }

  async function readGame(gameId) {
    if (typeof tavern?.readGameData !== 'function') {
      throw codedError('HOST_MISSING', '宿主缺少接口：readGameData')
    }
    const raw = await tavern.readGameData({ gameId })
    return normalizeStore(raw)
  }

  async function getTurnInfo(gameId) {
    if (typeof tavern?.getTurnState !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：getTurnState')
    const raw = await tavern.getTurnState({ gameId })
    if (!raw || typeof raw !== 'object') return null
    const turn = Number(raw.turn)
    return {
      turn: Number.isSafeInteger(turn) && turn >= 0 ? turn : 0,
      textVersion: typeof raw.textVersion === 'string' ? raw.textVersion : null,
      greeting: raw.greeting === true,
      settled: raw.settled === true,
      generating: raw.generating === true,
      settling: raw.settling === true,
      busy: raw.busy === true || raw.generating === true || raw.settling === true,
    }
  }

  async function safeTurnInfo(gameId) {
    try {
      return await getTurnInfo(gameId)
    } catch (error) {
      warn('读取当前轮次失败，只按初始世界读取:', error?.message || error)
      return null
    }
  }

  async function listIncrements(gameId, info) {
    if (!info || info.turn < 1 || typeof info.textVersion !== 'string') return []
    if (typeof tavern?.listTurnData !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：listTurnData')
    const records = []
    let cursor
    for (let page = 0; page < 200; page += 1) {
      const request = {
        gameId,
        turn: info.turn,
        textVersion: info.textVersion,
        from: 1,
        to: info.turn,
        limit: 50,
      }
      if (cursor !== undefined) request.cursor = cursor
      const result = await tavern.listTurnData(request)
      if (!result || !Array.isArray(result.records)) {
        throw codedError('INVALID_STORE', '宿主返回的按轮数据格式无效')
      }
      records.push(...result.records)
      if (result.nextCursor == null) {
        // 宿主 listTurnData 按轮次从新到旧返回；重放必须按轮次从旧到新。
        const ascending = records.slice().sort((a, b) => Number(a?.turn) - Number(b?.turn))
        const seen = new Set()
        for (const row of ascending) {
          const turn = Number(row?.turn)
          if (!Number.isSafeInteger(turn) || turn < 1 || seen.has(turn)) {
            throw codedError('INVALID_STORE', '宿主返回的按轮数据轮次无效或重复')
          }
          seen.add(turn)
        }
        return ascending
      }
      cursor = result.nextCursor
    }
    throw codedError('INVALID_STORE', '按轮数据分页过多，无法读取完整世界状态')
  }

  function mergeReading(root, rows) {
    const state = normalizeStore(root)
    const usedRows = []
    let incrementBytes = 0
    let turnCount = 0
    for (const row of rows) {
      if (!row || typeof row !== 'object') throw codedError('INVALID_STORE', '按轮记录无效')
      let increment
      try {
        increment = normalizeTurnIncrement(row.data)
      } catch (error) {
        if (error?.code === 'INVALID_STORE') {
          throw codedError('INVALID_STORE', `第 ${String(row.turn ?? '?')} 轮增量无法重放：${error.message}`)
        }
        throw error
      }
      if (increment.epoch !== state.epoch) continue
      try {
        applyTurnIncrement(state, increment)
      } catch (error) {
        if (error?.code === 'INVALID_STORE') {
          throw codedError('INVALID_STORE', `第 ${String(row.turn ?? '?')} 轮增量无法重放：${error.message}`)
        }
        throw error
      }
      usedRows.push({ ...row, data: increment })
      incrementBytes += byteLength(increment)
      turnCount += 1
    }
    return { state, incrementBytes, turnCount, rows: usedRows }
  }

  async function readState(gameId, options = {}) {
    const root = options.root ?? await readGame(gameId)
    const loadInfo = () => options.tolerateTurnState === true ? safeTurnInfo(gameId) : getTurnInfo(gameId)
    let info = options.info !== undefined ? options.info : await loadInfo()
    let rows
    try {
      rows = await listIncrements(gameId, info)
    } catch (error) {
      if (error?.code === 'TAVERN_PLUGIN_STALE_VERSION') {
        info = await loadInfo()
        rows = await listIncrements(gameId, info)
      } else {
        throw error
      }
    }
    const merged = mergeReading(root, rows)
    return {
      root,
      state: merged.state,
      rows: merged.rows,
      info,
      incrementBytes: merged.incrementBytes,
      turnCount: merged.turnCount,
    }
  }

  function metaOf(reading, info) {
    return {
      bytes: byteLength(reading.state),
      rootBytes: byteLength(reading.root),
      incrementBytes: reading.incrementBytes,
      turnCount: reading.turnCount,
      epoch: reading.state?.epoch ?? 1,
      turn: info?.turn ?? null,
      textVersion: info?.textVersion ?? null,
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

  let pluginTail = Promise.resolve()

  function errorMessage(error) {
    if (error && typeof error === 'object' && 'message' in error) return String(error.message || '')
    return String(error ?? '')
  }

  function requirePluginData() {
    if (typeof tavern?.readPluginData !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：readPluginData')
    if (typeof tavern?.savePluginData !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：savePluginData')
  }

  function enqueuePlugin(task) {
    const run = pluginTail.then(task, task)
    pluginTail = run.then(() => undefined, () => undefined)
    return run
  }

  async function readPluginDataDoc() {
    requirePluginData()
    return normalizePluginData(await tavern.readPluginData())
  }

  async function updatePluginData(change) {
    requirePluginData()
    return enqueuePlugin(async () => {
      const doc = await readPluginDataDoc()
      const changed = await change(doc)
      const next = changed && typeof changed === 'object' ? changed : doc
      const fitted = fitPluginData(next, MAX_PLUGIN_DATA_BYTES)
      if (fitted.bytes > MAX_PLUGIN_DATA_BYTES) {
        throw codedError('PLUGIN_DATA_TOO_LARGE', '插件跨局数据超过宿主上限（256 MiB），写入失败')
      }
      await tavern.savePluginData({ data: fitted.doc })
      return fitted.doc
    })
  }

  async function appendRecallAudit(gameId, receipt) {
    if (typeof gameId !== 'string' || !gameId.trim()) return
    try {
      await updatePluginData(doc => {
        const entry = JSON.parse(JSON.stringify(receipt))
        delete entry.gameId
        appendRecallEntry(doc, gameId, entry)
        return doc
      })
    } catch (error) {
      warn('写召回审计失败:', errorMessage(error))
    }
  }

  async function appendEvent(gameId, action, ok, summary, error) {
    if (typeof gameId !== 'string' || !gameId.trim()) return
    try {
      await updatePluginData(doc => {
        const entry = {
          at: new Date().toISOString(),
          action,
          ok: Boolean(ok),
          summary: summary && typeof summary === 'object' ? summary : {},
        }
        if (error !== undefined && error !== null) entry.error = errorMessage(error)
        appendEventEntry(doc, gameId, entry)
        return doc
      })
    } catch (failure) {
      warn('写操作事件日志失败:', errorMessage(failure))
    }
  }

  async function recordFailure(gameId, category, error, turn) {
    if (typeof gameId !== 'string' || !gameId.trim()) return false
    try {
      await updatePluginData(doc => {
        const entry = {
          at: new Date().toISOString(),
          category: String(category || 'error'),
          message: errorMessage(error),
        }
        if (Number.isFinite(Number(turn))) entry.turn = Number(turn)
        appendErrorEntry(doc, gameId, entry)
        return doc
      })
      return true
    } catch (failure) {
      warn('写运行错误日志失败:', errorMessage(failure))
      return false
    }
  }

  function storePage(gameId, text) {
    if (pages.size >= MAX_OPEN_PAGES) {
      const oldest = pages.keys().next().value
      if (oldest !== undefined) pages.delete(oldest)
    }
    const pageToken = `page_${randomUUID()}`
    pages.set(pageToken, { gameId, text })
    return pageToken
  }

  function logPayload(doc, gameId) {
    const game = doc.games?.[gameId]
    return {
      recalls: Array.isArray(game?.recalls) ? game.recalls.slice() : [],
      events: Array.isArray(game?.events) ? game.events.slice() : [],
      errors: Array.isArray(game?.errors) ? game.errors.slice() : [],
    }
  }

  async function readLogs(args) {
    requireHostReady()
    const gameId = requireGameId(args?.gameId)
    const doc = await readPluginDataDoc()
    return logPayload(doc, gameId)
  }

  async function readLogsTransport(args) {
    const payload = await readLogs(args)
    const gameId = requireGameId(args?.gameId)
    const text = JSON.stringify(payload)
    if (text.length <= RESULT_SAFE_CHARS) return { logs: payload }
    return { pageToken: storePage(gameId, text), length: text.length }
  }

  async function listBackups(args) {
    requireHostReady()
    const gameId = requireGameId(args?.gameId)
    const doc = await readPluginDataDoc()
    const backups = Array.isArray(doc.games?.[gameId]?.backups) ? doc.games[gameId].backups : []
    return {
      backups: backups.slice().reverse().map(backup => ({
        id: backup.id,
        at: backup.at,
        bytes: backup.bytes,
        records: backup.records,
        versions: backup.versions,
        operations: backup.operations,
      })),
    }
  }

  async function forgetGame(gameId) {
    requireGameId(gameId)
    return enqueue(gameId, async () => {
      await updatePluginData(doc => {
        removeGameData(doc, gameId)
        return doc
      })
      return { removed: true }
    })
  }

  async function exportMemory(args) {
    requireHostReady()
    const gameId = requireGameId(args?.gameId)
    try {
      const reading = await readState(gameId)
      const doc = buildExportDocument(reading.state)
      const text = JSON.stringify(doc)
      const meta = {
        bytes: Buffer.byteLength(text, 'utf8'),
        records: doc.stats.records,
        versions: doc.stats.versions,
        operations: doc.stats.operations,
      }
      const inline = JSON.stringify({ text, meta }).length <= RESULT_SAFE_CHARS
      const result = inline ? { text, meta } : { pageToken: storePage(gameId, text), length: text.length, meta }
      await appendEvent(gameId, 'export', true, {
        bytes: meta.bytes,
        records: meta.records,
        versions: meta.versions,
        operations: meta.operations,
      })
      return result
    } catch (error) {
      await appendEvent(gameId, 'export', false, {}, error)
      error.category = 'export'
      throw error
    }
  }

  async function importDocumentTask(gameId, input, action, bytesHint) {
    let bytes = Number.isSafeInteger(bytesHint) && bytesHint >= 0 ? bytesHint : null
    try {
      let doc
      if (typeof input === 'string') {
        if (!input.trim()) throw codedError('INVALID_IMPORT', '导入内容为空')
        bytes = Buffer.byteLength(input, 'utf8')
        if (bytes > MAX_IMPORT_BYTES) throw codedError('INVALID_IMPORT', '导入内容超过 256 MiB 大小上限')
        try {
          doc = JSON.parse(input)
        } catch {
          throw codedError('INVALID_IMPORT', '导入内容不是有效的 JSON')
        }
      } else {
        doc = input
        if (bytes === null) bytes = Buffer.byteLength(JSON.stringify(doc ?? null), 'utf8')
        if (bytes > MAX_IMPORT_BYTES) throw codedError('INVALID_IMPORT', '导入内容超过 256 MiB 大小上限')
      }
      const validated = validateExportDocument(doc)
      const info = await getTurnInfo(gameId)
      if (info && (info.generating || info.settling || info.busy)) {
        throw codedError('TURN_BUSY', '目标对话正在生成或结算中，请稍后再导入')
      }
      const reading = await readState(gameId, { info })
      const newEpoch = reading.root.epoch + 1
      const at = new Date().toISOString()
      const backupDoc = buildExportDocument(reading.state, new Date())
      const backup = {
        id: `bak_${randomUUID()}`,
        at,
        bytes: Buffer.byteLength(JSON.stringify(backupDoc), 'utf8'),
        records: backupDoc.stats.records,
        versions: backupDoc.stats.versions,
        operations: backupDoc.stats.operations,
        snapshot: backupDoc,
      }
      try {
        await updatePluginData(doc => {
          addBackupEntry(doc, gameId, backup)
          appendEventEntry(doc, gameId, {
            at,
            action: 'backup',
            ok: true,
            summary: {
              backupId: backup.id,
              bytes: backup.bytes,
              records: backup.records,
              versions: backup.versions,
              operations: backup.operations,
            },
          })
          return doc
        })
      } catch (failure) {
        await appendEvent(gameId, 'backup', false, { backupId: backup.id }, failure)
        throw codedError('BACKUP_FAILED', `覆盖前自动备份失败：${errorMessage(failure)}`)
      }
      const lateInfo = await getTurnInfo(gameId)
      if (lateInfo && (lateInfo.generating || lateInfo.settling || lateInfo.busy)) {
        throw codedError('TURN_BUSY', '目标对话正在生成或结算中，请稍后再导入')
      }
      if (typeof tavern?.saveGameData !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：saveGameData')
      await tavern.saveGameData({ gameId, data: { schema: SCHEMA, epoch: newEpoch, manual: validated.manual } })
      const actualBytes = bytes ?? Buffer.byteLength(JSON.stringify(validated.manual), 'utf8')
      await appendEvent(gameId, action, true, {
        bytes: actualBytes,
        records: validated.stats.records,
        versions: validated.stats.versions,
        operations: validated.stats.operations,
        epoch: newEpoch,
        backupId: backup.id,
      })
      return {
        epoch: newEpoch,
        bytes: actualBytes,
        backupId: backup.id,
        ...validated.stats,
      }
    } catch (error) {
      await appendEvent(gameId, action, false, bytes === null ? {} : { bytes }, error)
      error.category = action
      throw error
    }
  }

  async function importMemory(args) {
    requireHostReady()
    const gameId = requireGameId(args?.gameId)
    const input = typeof args?.text === 'string' ? args.text : ''
    const bytes = typeof args?.text === 'string' ? Buffer.byteLength(args.text, 'utf8') : null
    return enqueue(gameId, () => importDocumentTask(gameId, input, 'import', bytes))
  }

  async function restoreBackup(args) {
    requireHostReady()
    const gameId = requireGameId(args?.gameId)
    const backupId = typeof args?.id === 'string' ? args.id : ''
    return enqueue(gameId, async () => {
      let backup
      try {
        const doc = await readPluginDataDoc()
        backup = findBackupEntry(doc, gameId, backupId)
        if (!backup || !backup.snapshot) throw codedError('NOT_FOUND', '备份不存在或已失效')
      } catch (error) {
        await appendEvent(gameId, 'restore', false, {}, error)
        error.category = 'restore'
        throw error
      }
      return await importDocumentTask(
        gameId,
        backup.snapshot,
        'restore',
        Number.isSafeInteger(backup.bytes) && backup.bytes >= 0 ? backup.bytes : null,
      )
    })
  }

  async function reportClientError(args) {
    const gameId = requireGameId(args?.gameId)
    if (!hostStatus().ok) return { recorded: false }
    const message = typeof args?.message === 'string' ? args.message.trim().slice(0, 2000) : ''
    if (!message) throw codedError('INVALID_ARGUMENT', '缺少错误简述')
    const category = typeof args?.category === 'string' && args.category.trim()
      ? args.category.trim().slice(0, 60)
      : 'client'
    const recorded = await recordFailure(gameId, category, message, args?.turn)
    return { recorded }
  }

  async function saveIncrement(gameId, info, increment) {
    const bytes = byteLength(increment)
    if (bytes > MAX_TURN_RECORD_BYTES) {
      throw codedError('TURN_DATA_TOO_LARGE', `本轮追加的修改超过宿主按轮数据上限（64 KB）；请精简内容或拆分后再试`)
    }
    try {
      const saved = await tavern.saveTurnData({ gameId, turn: info.turn, textVersion: info.textVersion, data: increment })
      if (!saved || Number(saved.turn) !== Number(info.turn) || saved.textVersion !== info.textVersion) {
        throw codedError('TURN_VERSION_MISMATCH', `保存的按轮数据未能绑定到当前正文版本（期望第 ${info.turn} 轮 ${info.textVersion}，返回第 ${String(saved?.turn ?? '无')} 轮 ${String(saved?.textVersion ?? '无')}）`)
      }
    } catch (error) {
      if (error?.code === 'TURN_VERSION_MISMATCH') throw error
      const message = String(error?.message || error)
      if (/按轮数据|8 MB|64 KB/.test(message)) {
        throw codedError('TURN_DATA_TOO_LARGE', `保存失败：${message}`)
      }
      throw error
    }
  }

  async function readForWrite(gameId) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const info = await getTurnInfo(gameId)
      const root = await readGame(gameId)
      const rootTarget = !info || info.turn < 1 || info.greeting === true
      if (rootTarget) {
        return {
          info,
          rootTarget,
          reading: { root, state: root, rows: [], info, incrementBytes: 0, turnCount: 0 },
        }
      }
      if (info.settled !== true) {
        throw codedError('TURN_NOT_SETTLED', '本轮正文尚未写完或仍在结算，请等本轮结束后再修改')
      }
      if (typeof info.textVersion !== 'string') {
        throw codedError('TURN_NOT_SETTLED', '当前轮次还没有可用的正文版本，请稍后再改')
      }
      try {
        const rows = await listIncrements(gameId, info)
        const merged = mergeReading(root, rows)
        return {
          info,
          rootTarget,
          reading: { root, state: merged.state, rows: merged.rows, info, incrementBytes: merged.incrementBytes, turnCount: merged.turnCount },
        }
      } catch (error) {
        if (error?.code === 'TAVERN_PLUGIN_STALE_VERSION' && attempt === 0) continue
        throw error
      }
    }
    throw codedError('TAVERN_PLUGIN_STALE_VERSION', '当前轮次或正文版本正在变化，请稍后再试')
  }

  async function applyMutation(gameId, mutate) {
    requireHostReady()
    requireGameId(gameId)
    return enqueue(gameId, async () => {
      const { info, rootTarget, reading } = await readForWrite(gameId)
      const result = mutate(reading.state)
      const ops = Array.isArray(result.ops) ? result.ops : (result.op ? [result.op] : [])
      if (!ops.length) throw codedError('INVALID_ARGUMENT', '没有可保存的变更')
      if (rootTarget) {
        if (typeof tavern?.saveGameData !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：saveGameData')
        await tavern.saveGameData({ gameId, data: reading.state })
      } else {
        const existingRow = reading.rows.find(row => Number(row?.turn) === info.turn)
        const increment = existingRow
          ? normalizeTurnIncrement(existingRow.data)
          : { schema: TURN_SCHEMA, epoch: reading.state.epoch, ops: [] }
        increment.ops.push(...ops)
        await saveIncrement(gameId, info, increment)
        const existingIndex = reading.rows.findIndex(row => Number(row?.turn) === info.turn)
        if (existingIndex >= 0) {
          reading.incrementBytes -= byteLength(reading.rows[existingIndex].data)
          reading.rows[existingIndex] = { ...reading.rows[existingIndex], data: increment }
        } else {
          reading.rows.push({ turn: info.turn, data: increment })
        }
        reading.incrementBytes += byteLength(increment)
        reading.turnCount = reading.rows.length
      }
      return {
        meta: metaOf(reading, info),
        id: result.id,
        revision: result.revision,
        ...(result.relationId ? { relationId: result.relationId } : {}),
      }
    })
  }

  async function read(args) {
    requireGameId(args?.gameId)
    const reading = await readState(args.gameId)
    return { store: reading.state, meta: metaOf(reading, reading.info) }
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

  async function saveEntity(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = args?.id
        ? editRecord(state, args.id, args?.data, args?.baseRev, new Date(), 'entity')
        : addRecord(state, 'entity', args?.data, new Date())
      return { id: result.id, revision: result.revision, op: result.op }
    })
  }

  async function saveFact(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = args?.id
        ? editRecord(state, args.id, args?.data, args?.baseRev, new Date(), 'fact')
        : addRecord(state, 'fact', args?.data, new Date())
      return { id: result.id, revision: result.revision, op: result.op }
    })
  }

  async function saveEvent(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = args?.id
        ? editRecord(state, args.id, args?.data, args?.baseRev, new Date(), 'event')
        : addRecord(state, 'event', args?.data, new Date())
      return { id: result.id, revision: result.revision, op: result.op }
    })
  }

  async function saveProfile(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = args?.id
        ? editRecord(state, args.id, args?.data, args?.baseRev, new Date(), 'profileVariable')
        : addRecord(state, 'profileVariable', args?.data, new Date())
      return { id: result.id, revision: result.revision, op: result.op }
    })
  }

  async function saveView(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = args?.id
        ? editRecord(state, args.id, args?.data, args?.baseRev, new Date(), 'roleView')
        : addRecord(state, 'roleView', args?.data, new Date())
      return { id: result.id, revision: result.revision, op: result.op }
    })
  }

  async function saveRule(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = args?.id
        ? editRecord(state, args.id, args?.data, args?.baseRev, new Date(), 'placeRule')
        : addRecord(state, 'placeRule', args?.data, new Date())
      return { id: result.id, revision: result.revision, op: result.op }
    })
  }

  async function saveItem(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = args?.id
        ? editRecord(state, args.id, args?.data, args?.baseRev, new Date(), 'item')
        : addRecord(state, 'item', args?.data, new Date())
      return { id: result.id, revision: result.revision, op: result.op }
    })
  }

  async function promote(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = promoteItem(state, args?.id, args?.baseRev, new Date())
      return { id: result.id, revision: result.revision, ops: result.ops, relationId: result.relationId }
    })
  }

  async function retire(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = retireRecord(state, args?.id, args?.baseRev, new Date())
      return { id: result.id, revision: result.revision, op: result.op }
    })
  }

  async function restore(args) {
    const gameId = requireGameId(args?.gameId)
    return applyMutation(gameId, state => {
      const result = restoreRecord(state, args?.id, args?.rev, new Date(), args?.baseRev)
      return { id: result.id, revision: result.revision, op: result.op }
    })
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
      totalRelations: 0,
      totalProfiles: 0,
      totalEvents: 0,
      totalRoleViews: 0,
      unlinkedFacts: 0,
      hiddenRelations: 0,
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
        const receipt = failureReceipt(gameId, requestedTurn, `宿主缺少接口或能力：${status.missing.join('、')}`)
        receipts.set(gameId, receipt)
        await appendRecallAudit(gameId, receipt)
        await recordFailure(gameId, 'recall', receipt.error, requestedTurn)
        return ''
      }
      const reading = await readState(gameId, { tolerateTurnState: true })
      let history = []
      let state = null
      try {
        const recent = await readRecentContext(gameId)
        history = recent.history
        state = recent.state
      } catch (error) {
        warn('读取最近楼层失败，只按本回合输入召回:', error?.message || error)
        await recordFailure(gameId, 'recall-history', error, requestedTurn)
      }
      const result = computeRecall(reading.state, { input: args?.input, history })
      const receipt = {
        ...result.receipt,
        gameId,
        turn: requestedTurn ?? (Number.isFinite(Number(state?.turn)) ? Number(state.turn) : reading.info?.turn ?? null),
        textVersion: typeof state?.textVersion === 'string' ? state.textVersion : reading.info?.textVersion ?? null,
        at: new Date().toISOString(),
      }
      receipts.set(gameId, receipt)
      await appendRecallAudit(gameId, receipt)
      return result.text
    } catch (error) {
      warn('召回失败，跳过本段:', error?.message || error)
      if (typeof gameId === 'string' && gameId.trim()) {
        const receipt = failureReceipt(gameId, requestedTurn, error)
        receipts.set(gameId, receipt)
        await appendRecallAudit(gameId, receipt)
        await recordFailure(gameId, 'recall', error, requestedTurn)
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
    if (action === 'save-event') return await saveEvent(request)
    if (action === 'save-profile') return await saveProfile(request)
    if (action === 'save-view') return await saveView(request)
    if (action === 'save-rule') return await saveRule(request)
    if (action === 'save-item') return await saveItem(request)
    if (action === 'import-memory') return await importMemory(request)
    return await promote(request)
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
    readLogs,
    readLogsTransport,
    listBackups,
    forgetGame,
    exportMemory,
    importMemory,
    restoreBackup,
    reportClientError,
    recordFailure,
    saveEntity,
    saveFact,
    saveEvent,
    saveProfile,
    saveView,
    saveRule,
    saveItem,
    promote,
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
