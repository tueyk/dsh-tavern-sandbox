// 插件跨局数据（日志与自动备份）的纯数据结构操作与容量淘汰。

import {
  DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K,
  createEmptyWorldbooks,
  normalizeWorldbooks,
  normalizeWorldbookParseInputBudgetK,
  normalizeWorldbookAgentSession,
  normalizeWorldbookEditPending,
  normalizeLocalEditPending,
} from './worldbook.mjs'

export const PLUGIN_SCHEMA = 'dsh-tavern-sandbox/plugin@1'
export const LOG_LEVELS = Object.freeze(['debug', 'info', 'warn', 'error'])
export const MAX_RECALL_TURNS = 100
export const MAX_EVENT_ENTRIES = 100
export const MAX_LOG_ENTRIES = 500
export const MAX_BACKUPS = 3
export const MAX_PLUGIN_DATA_BYTES = 256 * 1024 * 1024
export const DEFAULT_WORLDBOOK_PARSE_CONCURRENCY = 2
export const MAX_WORLDBOOK_PARSE_CONCURRENCY = 8

export function normalizeWorldbookParseConcurrency(value) {
  if (value === undefined || value === null || value === '') return DEFAULT_WORLDBOOK_PARSE_CONCURRENCY
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 1) return DEFAULT_WORLDBOOK_PARSE_CONCURRENCY
  return Math.min(MAX_WORLDBOOK_PARSE_CONCURRENCY, number)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function entriesOf(value) {
  return Array.isArray(value) ? value.filter(item => isPlainObject(item)) : []
}

function logEntriesOf(value) {
  if (Array.isArray(value.logs)) {
    return entriesOf(value.logs).map(entry => ({
      ...entry,
      level: LOG_LEVELS.includes(entry.level) ? entry.level : 'info',
    }))
  }
  return entriesOf(value.errors).map(entry => ({ ...entry, level: 'error' }))
}

export function createEmptyPluginData() {
  return {
    schema: PLUGIN_SCHEMA,
    settings: {
      worldbookParseConcurrency: DEFAULT_WORLDBOOK_PARSE_CONCURRENCY,
      worldbookParseInputBudgetK: DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K,
    },
    games: {},
    worldbooks: createEmptyWorldbooks(),
    worldbookParseJobs: {},
    worldbookAgentSession: null,
    worldbookEditPending: null,
    localEditPending: null,
  }
}

export function normalizePluginData(raw) {
  if (!isPlainObject(raw) || raw.schema !== PLUGIN_SCHEMA || !isPlainObject(raw.games)) {
    return createEmptyPluginData()
  }
  const doc = createEmptyPluginData()
  doc.settings.worldbookParseConcurrency = normalizeWorldbookParseConcurrency(raw.settings?.worldbookParseConcurrency)
  doc.settings.worldbookParseInputBudgetK = normalizeWorldbookParseInputBudgetK(raw.settings?.worldbookParseInputBudgetK)
  doc.worldbooks = normalizeWorldbooks(raw.worldbooks)
  doc.worldbookAgentSession = normalizeWorldbookAgentSession(raw.worldbookAgentSession)
  doc.worldbookEditPending = normalizeWorldbookEditPending(raw.worldbookEditPending)
  doc.localEditPending = normalizeLocalEditPending(raw.localEditPending)
  if (isPlainObject(raw.worldbookParseJobs)) {
    for (const [draftId, job] of Object.entries(raw.worldbookParseJobs)) {
      if (!draftId || draftId === '__proto__' || draftId === 'constructor' || draftId === 'prototype') continue
      if (isPlainObject(job)) doc.worldbookParseJobs[draftId] = job
    }
  }
  for (const [gameId, value] of Object.entries(raw.games)) {
    if (!gameId || !isPlainObject(value)) continue
    doc.games[gameId] = {
      recalls: entriesOf(value.recalls),
      events: entriesOf(value.events),
      logs: logEntriesOf(value),
      backups: entriesOf(value.backups),
    }
  }
  return doc
}

export function ensureGame(doc, gameId) {
  if (!isPlainObject(doc.games)) doc.games = {}
  let game = doc.games[gameId]
  if (!isPlainObject(game)) {
    game = { recalls: [], events: [], logs: [], backups: [] }
    doc.games[gameId] = game
  }
  for (const key of ['recalls', 'events', 'logs', 'backups']) {
    if (!Array.isArray(game[key])) game[key] = []
  }
  return game
}

function turnKey(entry) {
  const raw = entry?.turn
  if (raw === null || raw === undefined || raw === '') return null
  const turn = Number(raw)
  return Number.isFinite(turn) ? turn : null
}

export function appendRecallEntry(doc, gameId, entry) {
  const game = ensureGame(doc, gameId)
  game.recalls.push(entry)
  const turns = [...new Set(game.recalls.map(turnKey).filter(turn => turn !== null))].sort((a, b) => a - b)
  if (turns.length > MAX_RECALL_TURNS) {
    const keep = new Set(turns.slice(-MAX_RECALL_TURNS))
    game.recalls = game.recalls.filter(item => {
      const turn = turnKey(item)
      return turn === null || keep.has(turn)
    })
  }
  const unturned = game.recalls.filter(item => turnKey(item) === null)
  if (unturned.length > MAX_RECALL_TURNS) {
    const drop = new Set(unturned.slice(0, unturned.length - MAX_RECALL_TURNS))
    game.recalls = game.recalls.filter(item => !drop.has(item))
  }
  return game
}

export function appendEventEntry(doc, gameId, entry) {
  const game = ensureGame(doc, gameId)
  game.events.push(entry)
  if (game.events.length > MAX_EVENT_ENTRIES) game.events.splice(0, game.events.length - MAX_EVENT_ENTRIES)
  return game
}

export function appendLogEntry(doc, gameId, entry) {
  const game = ensureGame(doc, gameId)
  game.logs.push(entry)
  if (game.logs.length > MAX_LOG_ENTRIES) game.logs.splice(0, game.logs.length - MAX_LOG_ENTRIES)
  return game
}

export function addBackupEntry(doc, gameId, backup) {
  const game = ensureGame(doc, gameId)
  game.backups.push(backup)
  if (game.backups.length > MAX_BACKUPS) game.backups.splice(0, game.backups.length - MAX_BACKUPS)
  return game
}

export function findBackupEntry(doc, gameId, id) {
  const game = doc.games?.[gameId]
  if (!game || !Array.isArray(game.backups)) return null
  return game.backups.find(backup => backup.id === id) || null
}

export function removeGameData(doc, gameId) {
  if (doc?.games && Object.prototype.hasOwnProperty.call(doc.games, gameId)) delete doc.games[gameId]
  return doc
}

export function pluginDataBytes(doc) {
  return Buffer.byteLength(JSON.stringify(doc), 'utf8')
}

function removeOldestBackup(doc) {
  let target = null
  for (const game of Object.values(doc.games || {})) {
    for (const backup of game.backups || []) {
      const at = String(backup?.at ?? '')
      if (!target || at < target.at) target = { game, backup, at }
    }
  }
  if (!target) return false
  target.game.backups = target.game.backups.filter(item => item !== target.backup)
  return true
}

function removeOldestLogEntry(doc) {
  let target = null
  for (const game of Object.values(doc.games || {})) {
    for (const key of ['recalls', 'events', 'logs']) {
      const list = game[key]
      if (!Array.isArray(list) || !list.length) continue
      const at = String(list[0]?.at ?? '')
      if (!target || at < target.at) target = { list, at }
    }
  }
  if (!target) return false
  target.list.shift()
  return true
}

function removeOldestParseJob(doc) {
  const jobs = isPlainObject(doc.worldbookParseJobs) ? doc.worldbookParseJobs : null
  if (!jobs) return false
  let oldestId = ''
  let oldestAt = ''
  for (const [draftId, job] of Object.entries(jobs)) {
    const at = String(job?.updatedAt || job?.createdAt || '')
    if (!oldestId || at < oldestAt) {
      oldestId = draftId
      oldestAt = at
    }
  }
  if (!oldestId) return false
  delete jobs[oldestId]
  return true
}

// 超出插件数据总上限时：先淘汰最旧的自动备份与日志条目，再淘汰最旧的待续解析进度。
export function fitPluginData(doc, maxBytes = MAX_PLUGIN_DATA_BYTES) {
  let bytes = pluginDataBytes(doc)
  while (bytes > maxBytes) {
    if (!removeOldestBackup(doc) && !removeOldestLogEntry(doc) && !removeOldestParseJob(doc)) break
    bytes = pluginDataBytes(doc)
  }
  return { doc, bytes }
}
