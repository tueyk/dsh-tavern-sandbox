// 宿主适配层：初始世界根 + 按轮增量、串行写入、最近两轮召回与调试记录。

import { createHash, randomUUID } from 'node:crypto'

import {
  SCHEMA,
  TURN_SCHEMA,
  BASELINE_RECORD_KINDS,
  KIND_LABELS,
  addRecord,
  applyTurnIncrement,
  byteLength,
  collectActiveRecords,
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
  WORLDBOOK_MODEL_SESSION_PREFIX,
  WORLDBOOK_MODEL_SYSTEM_PROMPT,
  WORLDBOOK_BATCH_PLAN_VERSION,
  DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K,
  MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K,
  MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K,
  WORLDBOOK_RECONCILE_MODEL_SESSION_PREFIX,
  WORLDBOOK_RECONCILE_MODEL_SYSTEM_PROMPT,
  WORLDBOOK_CHECK_MODEL_SESSION_PREFIX,
  WORLDBOOK_CHECK_MODEL_SYSTEM_PROMPT,
  WORLDBOOK_DIRECTORY_MODEL_SYSTEM_PROMPT,
  WORLDBOOK_REPAIR_MODEL_SESSION_PREFIX,
  WORLDBOOK_REPAIR_MODEL_SYSTEM_PROMPT,
  WORLDBOOK_VERIFY_MODEL_SYSTEM_PROMPT,
  addWorldbookVersion,
  applyParsedDelta,
  applyWorldbookReconciliation,
  baselineSummary,
  bookNameFromCardBook,
  buildParsedDelta,
  buildWorldbookParsePlan,
  buildWorldbookConditionGroups,
  buildWorldbookReconciliationChunks,
  buildWorldbookRules,
  buildWorldbookSourceIndex,
  buildWorldbookCandidateCheckPrompt,
  buildWorldbookClusterVerifyPrompt,
  buildWorldbookDirectoryPrompt,
  buildWorldbookRepairPrompt,
  buildWorldbookSemanticCheckPrompt,
  buildWorldbookUserPrompt,
  compactWorldbooks,
  createEmptyWorldbooks,
  diffWorldbookVersions,
  entriesFromCardBook,
  normalizeBookEntries,
  normalizeBookRecord,
  normalizeFactCategory,
  normalizeSource,
  normalizeWorldbookEditPending,
  MAX_WORLDBOOK_EDIT_PENDING_BYTES,
  normalizeLocalEditPending,
  MAX_LOCAL_EDIT_PENDING_BYTES,
  normalizeWorldbookParseInputBudgetK,
  normalizeWorldbookProposal,
  normalizeWorldbookRules,
  parseModelJson,
  restoreWorldbookVersion,
  sourceKeyOf,
} from './worldbook.mjs'
import {
  analyzeWorldbookQuality,
  buildReportFromParsed,
  mergeDuplicateItems,
  mergeDuplicateRecordGroup,
  mergeEntitiesByKeys,
  mergeParsedForMissing,
  mergeSameNameEntityTypes,
  reclassifyCharacterProfileFacts,
  relinkRoleViews,
  setFactCategories,
  updateConditionGroupFields,
  updateFactFields,
} from './worldbook-quality.mjs'
import { applyWorldbookEditOperations } from './worldbook-edit.mjs'
import { buildWorldbookIssues, ISSUE_STATUSES } from './worldbook-issues.mjs'
import {
  WORLDBOOK_AGENT_MODEL_SESSION_PREFIX,
  WORLDBOOK_AGENT_REPAIR_SYSTEM_PROMPT,
  buildWorldbookAgentBatchPayload,
  buildWorldbookAgentRepairPrompt,
  chunkWorldbookAgentIssues,
} from './worldbook-agent.mjs'
import {
  DEFAULT_WORLDBOOK_PARSE_CONCURRENCY,
  LOG_LEVELS,
  MAX_LOG_ENTRIES,
  MAX_PLUGIN_DATA_BYTES,
  MAX_WORLDBOOK_PARSE_CONCURRENCY,
  PLUGIN_SCHEMA,
  addBackupEntry,
  appendEventEntry,
  appendLogEntry,
  appendRecallEntry,
  ensureGame,
  findBackupEntry,
  fitPluginData,
  normalizePluginData,
  normalizeWorldbookParseConcurrency,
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
  'local-edit-apply',
  'worldbook-commit',
  'worldbook-edit-pending-save',
])
// §59 记忆页待保存修改：本局可新增/删除的记录类型（条件变体组与世界书侧一致，不能新增或删除）。
const LOCAL_EDIT_ADD_KINDS = new Set([
  'entity', 'fact', 'event', 'roleView', 'profileVariable', 'placeRule', 'item',
  'latentSetting', 'presetNode', 'storyRule',
])
// 条件变体组只能改标题、存疑标记、分支正文和引用，不能在本局新增或删除。
const LOCAL_EDIT_UPDATE_KINDS = new Set([...LOCAL_EDIT_ADD_KINDS, 'conditionGroup'])
const LOCAL_EDIT_OPS = new Set(['add', 'update', 'delete', 'override', 'hide', 'restore-baseline'])
const MAX_LOCAL_EDIT_OPERATIONS = 300
const CONDITION_GROUP_PATCH_KEYS = new Set(['title', 'uncertain', 'cases', 'refs'])
const MAX_HANDLER_RESULT_CHARS = 4 * 1024 * 1024
const RESULT_SAFE_CHARS = MAX_HANDLER_RESULT_CHARS - 8 * 1024
const READ_CHUNK_CHARS = 512 * 1024
const MAX_OPEN_PAGES = 4
const MAX_WORLDBOOK_DRAFTS = 8
const MAX_WORLDBOOK_PARSE_JOBS = 8
const WORLDBOOK_PARSE_JOB_VERSION = 2
const WORLDBOOK_PARSE_JOB_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const MAX_COMMITTED_WORLDBOOK_DRAFTS = 32
const MODEL_CHECK_BATCH_CHARS = 18000
const MODEL_CHECK_MAX_FINDINGS = 120
const MODEL_CHECK_MAX_CONCURRENCY = 2
const MODEL_CHECK_DIRECTORY_CHARS = 48000
const MODEL_CHECK_MAX_CLUSTERS = 60
const MODEL_CHECK_RETRY_ATTEMPTS = 3
const MAX_WORLDBOOK_MODEL_JOBS = 12
const MAX_WORLDBOOK_MODEL_PLANS = 16
const MAX_WORLDBOOK_AGENT_JOBS = 12
const MAX_WORLDBOOK_AGENT_BATCHES = 200
export const RULE_INJECTION_SECTIONS = 8
const RULE_INJECTION_CHUNK_CHARS = 7000

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function warn(...args) {
  try { console.warn('[dsh-tavern-sandbox]', ...args) } catch { /* ignore */ }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// §59 条件变体组的世界书侧限制同样用于本局：只能改标题、存疑标记、分支正文（逐分支）和引用。
function mergeLocalConditionGroup(existing, patch) {
  if (!isPlainObject(patch)) throw codedError('INVALID_ARGUMENT', '条件变体组内容格式无效')
  for (const key of Object.keys(patch)) {
    if (key === 'id' && String(patch.id) === String(existing.id)) continue
    if (!CONDITION_GROUP_PATCH_KEYS.has(key)) {
      throw codedError('INVALID_ARGUMENT', '条件变体组只能修改标题、存疑标记、分支正文和引用')
    }
  }
  const next = {
    title: existing.title,
    uncertain: existing.uncertain === true,
    cases: (Array.isArray(existing.cases) ? existing.cases : []).map(item => ({ id: item.id, text: item.text })),
  }
  if (Array.isArray(existing.refs) && existing.refs.length) next.refs = existing.refs.map(ref => ({ ...ref }))
  if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
    if (typeof patch.title !== 'string' || !patch.title.trim()) throw codedError('INVALID_ARGUMENT', '条件变体组标题不能为空')
    next.title = patch.title.trim()
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'uncertain')) {
    if (typeof patch.uncertain !== 'boolean') throw codedError('INVALID_ARGUMENT', '条件变体组存疑标记必须是布尔值')
    next.uncertain = patch.uncertain
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'refs')) {
    if (!Array.isArray(patch.refs)) throw codedError('INVALID_ARGUMENT', '条件变体组引用格式无效')
    next.refs = patch.refs
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'cases')) {
    if (!Array.isArray(patch.cases)) throw codedError('INVALID_ARGUMENT', '条件变体组分支格式无效')
    const byId = new Map(next.cases.map(item => [item.id, item]))
    for (const change of patch.cases) {
      if (!isPlainObject(change)) throw codedError('INVALID_ARGUMENT', '条件变体组分支修改格式无效')
      const changeId = typeof change.id === 'string' ? change.id.trim() : ''
      const extra = Object.keys(change).filter(key => key !== 'id' && key !== 'text')
      if (extra.length) throw codedError('INVALID_ARGUMENT', '条件变体组分支只能修改正文')
      const target = byId.get(changeId)
      if (!target) throw codedError('INVALID_ARGUMENT', `条件分支不存在：${changeId || '（空）'}`)
      if (typeof change.text !== 'string' || !change.text.trim()) throw codedError('INVALID_ARGUMENT', '条件分支正文不能为空')
      target.text = change.text.trim()
    }
  }
  return next
}

function cloneValue(value) {
  return JSON.parse(JSON.stringify(value))
}

// 解析检查点不保存整本原条目：用书目指纹在续跑时校验重读或重建的书目与当时一致。
function worldbookBookFingerprint(book) {
  const source = normalizeSource(book?.source)
  const entries = (Array.isArray(book?.entries) ? book.entries : []).map(entry => ({
    ref: String(entry?.ref ?? ''),
    title: String(entry?.title ?? entry?.comment ?? entry?.name ?? ''),
    enabled: entry?.enabled !== false,
    content: typeof entry?.content === 'string' ? entry.content : String(entry?.content ?? ''),
    primaryKeys: Array.isArray(entry?.primaryKeys) ? entry.primaryKeys.map(String) : [],
    secondaryKeys: Array.isArray(entry?.secondaryKeys) ? entry.secondaryKeys.map(String) : [],
    constant: entry?.constant === true,
  }))
  return createHash('sha256').update(JSON.stringify({
    source,
    name: String(book?.name ?? ''),
    entries,
  })).digest('hex')
}

function worldbookPlanFingerprint(plan) {
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex')
}

function truncateModelText(value, max = 400) {
  const text = String(value ?? '')
  return text.length > max ? `${text.slice(0, max)}…` : text
}

// 日志用：只统计结构化数量，不输出候选正文或模型原文。
function worldbookLogCounts(source) {
  const count = key => (Array.isArray(source?.[key]) ? source[key].length : 0)
  return {
    entities: count('entities'),
    facts: count('facts'),
    events: count('events'),
    latentSettings: count('latentSettings'),
    presetNodes: count('presetNodes'),
    roleViews: count('roleViews'),
    rules: count('rules'),
    unresolved: count('unresolved'),
  }
}

function worldbookLogPhaseLabel(phase) {
  return ({ batches: '批次解析', reconcile: '跨批核对', finalize: '收尾合并', agent: 'Agent 整理', succeeded: '已完成' })[phase] || String(phase || '批次解析')
}

function worldbookLogElapsed(startedAt, finishedAt) {
  const start = Date.parse(String(startedAt || ''))
  const end = Date.parse(String(finishedAt || ''))
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return ''
  return `，耗时 ${((end - start) / 1000).toFixed(1)} 秒`
}

// 批次结果先按已知字段合并；约定外的顶层字段也保留，交给归一化写入未解析报告，不静默丢弃。
function mergeWorldbookModelOutput(combined, raw) {
  if (!isPlainObject(raw)) return
  for (const [key, value] of Object.entries(raw)) {
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype' || key === 'conditionGroups') continue
    if (Object.hasOwn(combined, key)) {
      if (Array.isArray(value)) combined[key].push(...value)
      continue
    }
    if (!Array.isArray(combined[key])) combined[key] = []
    combined[key].push(...(Array.isArray(value) ? value : [value]))
  }
}

function unresolvedSignature(item) {
  return JSON.stringify([
    String(item?.text ?? ''),
    String(item?.reason ?? ''),
    (Array.isArray(item?.sources) ? item.sources : []).map(String),
  ])
}

function mergeUnresolvedItems(...lists) {
  const out = []
  const seen = new Set()
  for (const list of lists) {
    for (const item of Array.isArray(list) ? list : []) {
      if (!isPlainObject(item)) continue
      const key = unresolvedSignature(item)
      if (seen.has(key)) continue
      seen.add(key)
      out.push(cloneValue(item))
    }
  }
  return out
}

const SKIP_PLUGIN_WRITE = Symbol('skip-plugin-write')

const lowerText = value => String(value ?? '').trim().toLowerCase()

function chunkModelItems(items, maxChars = MODEL_CHECK_BATCH_CHARS) {
  const batches = []
  let batch = []
  let size = 0
  for (const item of Array.isArray(items) ? items : []) {
    const itemSize = JSON.stringify(item).length
    if (batch.length && size + itemSize > maxChars) {
      batches.push(batch)
      batch = []
      size = 0
    }
    batch.push(item)
    size += itemSize + 1
    if (size > maxChars && batch.length === 1) {
      batches.push(batch)
      batch = []
      size = 0
    }
  }
  if (batch.length) batches.push(batch)
  return batches
}

function chunkModelLines(lines, maxChars = MODEL_CHECK_DIRECTORY_CHARS) {
  const batches = []
  let batch = []
  let size = 0
  for (const line of Array.isArray(lines) ? lines : []) {
    const lineSize = String(line).length + 1
    if (batch.length && size + lineSize > maxChars) {
      batches.push(batch)
      batch = []
      size = 0
    }
    batch.push(line)
    size += lineSize
  }
  if (batch.length) batches.push(batch)
  return batches
}

function normalizeModelRepairType(value) {
  const token = String(value || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
  const aliases = {
    merge_entities: 'merge_entities', merge_entity: 'merge_entities', merge: 'merge_entities',
    merge_entities_group: 'merge_entities', merge_same_name_entities: 'merge_entities', 合并实体: 'merge_entities',
    set_fact_categories: 'set_fact_categories', set_fact_category: 'set_fact_categories',
    set_category: 'set_fact_categories', reclassify: 'set_fact_categories',
    reclassify_fact: 'set_fact_categories', update_fact_category: 'set_fact_categories', 调整事实类别: 'set_fact_categories',
    update_fact: 'update_fact', edit_fact: 'update_fact', revise_fact: 'update_fact', update: 'update_fact', 订正事实: 'update_fact',
    merge_duplicate_records: 'merge_duplicate_records', merge_duplicate_record: 'merge_duplicate_records',
    merge_duplicates: 'merge_duplicate_records', merge_duplicate: 'merge_duplicate_records',
    deduplicate: 'merge_duplicate_records', 合并重复记录: 'merge_duplicate_records',
    update_condition_group: 'update_condition_group', edit_condition_group: 'update_condition_group',
    mark_condition_group: 'update_condition_group', revise_condition_group: 'update_condition_group',
    订正条件变体组: 'update_condition_group', 调整条件变体组: 'update_condition_group',
  }
  return aliases[token] || token
}

function extractModelRepairItems(raw) {
  if (!isPlainObject(raw)) return []
  for (const key of ['items', 'repairs', 'fixes', 'actions', 'suggestions']) {
    if (Array.isArray(raw[key])) return raw[key]
  }
  if (isPlainObject(raw.plan) && Array.isArray(raw.plan.items)) return raw.plan.items
  return []
}

async function mapWithConcurrency(items, limit, worker) {
  const list = Array.isArray(items) ? items : []
  const results = new Array(list.length)
  let next = 0
  const run = async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= list.length) return
      results[index] = await worker(list[index], index)
    }
  }
  const count = Math.max(1, Math.min(list.length, Number.isFinite(Number(limit)) ? Number(limit) : 1))
  await Promise.all(Array.from({ length: count }, () => run()))
  return results
}

function textFromLlmChunk(chunk) {
  if (!chunk) return ''
  if (typeof chunk === 'string') return chunk
  const piece = chunk.text ?? chunk.delta ?? chunk.content ?? chunk.output
  if (typeof piece === 'string') return piece
  if (piece && typeof piece === 'object' && typeof piece.text === 'string') return piece.text
  const content = chunk.message?.content ?? chunk.content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(part => typeof part === 'string' ? part : (part?.text || '')).join('')
  return ''
}

async function collectLlmResult(result) {
  let text = ''
  let finish = null
  let hadReasoning = false
  const accept = chunk => {
    if (!chunk) return
    if (typeof chunk === 'string') { text += chunk; return }
    if (typeof chunk !== 'object') return
    if (chunk.type === 'text-delta') {
      if (typeof chunk.text === 'string') text += chunk.text
      return
    }
    if (chunk.type === 'reasoning-delta') { hadReasoning = true; return }
    if (chunk.type === 'finish') { finish = chunk.reason || null; return }
    if (['block-start', 'block-end', 'tool-call-delta', 'usage'].includes(chunk.type)) return
    // 仅兼容 type 缺省的简单流；带类型的思考内容不能混进正文 JSON。
    if (chunk.type === undefined) text += textFromLlmChunk(chunk)
  }
  if (!result) return { text, finish, hadReasoning }
  if (typeof result === 'string') return { text: result, finish, hadReasoning }
  if (typeof result[Symbol.asyncIterator] === 'function') {
    for await (const chunk of result) accept(chunk)
    return { text, finish, hadReasoning }
  }
  if (typeof result.text === 'string') text = result.text
  else accept(result)
  if (!finish && result.finish) finish = result.finish
  if (result.reasoning) hadReasoning = true
  return { text, finish, hadReasoning }
}

async function callJsonModel({ llm, tavern, gameId, sessionPrefix, system, user, temperature = 0.2 }) {
  if (!llm || typeof llm.stream !== 'function') {
    throw codedError('MODEL_UNAVAILABLE', '当前环境没有可用的模型服务（llm）')
  }
  if (typeof tavern?.backgroundModel !== 'function') {
    throw codedError('MODEL_UNAVAILABLE', '宿主缺少接口：backgroundModel')
  }
  let selection = null
  try {
    selection = await tavern.backgroundModel({ gameId })
  } catch (error) {
    throw codedError('MODEL_UNAVAILABLE', `读取当前对局后台模型失败：${error?.message || error}`)
  }
  if (!selection?.provider || !selection?.model) {
    throw codedError('MODEL_UNAVAILABLE', '当前对局没有配置后台模型')
  }
  let collected
  try {
    const stream = await llm.stream({
      sessionId: `${sessionPrefix}${gameId}:${randomUUID()}`,
      provider: selection.provider,
      model: selection.model,
      ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
      system,
      temperature,
      messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
    })
    collected = await collectLlmResult(stream)
  } catch (error) {
    const detail = error?.failure?.message || error?.message || String(error)
    const code = error?.failure?.code || error?.code
    throw codedError('MODEL_CALL_FAILED', `模型调用失败${code ? `[${code}]` : ''}：${detail}`)
  }
  const { text, finish, hadReasoning } = collected
  if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
    const failure = finish.failure || {}
    const detail = failure.message || (finish.kind === 'aborted' ? '调用被中止' : '提供方返回失败')
    throw codedError('MODEL_CALL_FAILED', `模型调用失败${failure.code ? `[${failure.code}]` : ''}：${detail}`)
  }
  if (!text.trim()) {
    if (finish?.kind === 'max-tokens') throw codedError('MODEL_CALL_FAILED', '模型达到输出上限，未返回正文')
    if (hadReasoning) throw codedError('MODEL_CALL_FAILED', '模型只返回了思考内容，没有正文')
    throw codedError('MODEL_OUTPUT_INVALID', `模型没有返回正文（停止原因：${finish?.kind || '未知'}）`)
  }
  const raw = parseModelJson(text)
  if (!isPlainObject(raw)) throw codedError('MODEL_OUTPUT_INVALID', '模型返回内容不是 JSON 对象')
  return raw
}

function isTransientModelError(error) {
  if (error?.code !== 'MODEL_CALL_FAILED') return false
  return /TRANSPORT|stream ended|finish_reason|timeout|timed out|ECONNRESET|ECONNABORTED|socket hang up|rate.?limit|429|overloaded|temporarily|暂时/i
    .test(String(error?.message || error || ''))
}

async function runModelCallWithRetry(task, { attempts = MODEL_CHECK_RETRY_ATTEMPTS, isCancelled } = {}) {
  let lastError = null
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (typeof isCancelled === 'function' && isCancelled()) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
    try {
      return await task(attempt)
    } catch (error) {
      lastError = error
      if (!isTransientModelError(error) || attempt >= attempts - 1) throw error
      if (typeof isCancelled === 'function' && isCancelled()) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
      await new Promise(resolve => setTimeout(resolve, 250 * (2 ** attempt)))
    }
  }
  throw lastError
}

async function callJsonModelWithRetry(options, attempts = MODEL_CHECK_RETRY_ATTEMPTS) {
  return runModelCallWithRetry(() => callJsonModel(options), { attempts })
}

async function callWorldbookModel({
  llm, tavern, gameId, batches, concurrency = DEFAULT_WORLDBOOK_PARSE_CONCURRENCY,
  directory = [], completedResults = null, onBatchComplete, onDebug, onProgress, isCancelled,
}) {
  if (!llm || typeof llm.stream !== 'function') {
    throw codedError('MODEL_UNAVAILABLE', '当前环境没有可用的模型服务（llm），无法解析世界书')
  }
  if (typeof tavern?.backgroundModel !== 'function') {
    throw codedError('MODEL_UNAVAILABLE', '宿主缺少接口：backgroundModel，无法选择解析模型')
  }
  let selection = null
  try {
    selection = await tavern.backgroundModel({ gameId })
  } catch (error) {
    throw codedError('MODEL_UNAVAILABLE', `读取当前对局后台模型失败：${error?.message || error}`)
  }
  if (!selection?.provider || !selection?.model) {
    throw codedError('MODEL_UNAVAILABLE', '当前对局没有配置后台模型，无法解析世界书')
  }
  const combined = {
    entities: [], facts: [], events: [], roleViews: [],
    latentSettings: [], presetNodes: [], entryClassifications: [], rules: [], unresolved: [], uncertain: [],
  }
  const workerCount = Math.max(1, Math.min(batches.length, normalizeWorldbookParseConcurrency(concurrency)))
  const modelLabel = `${selection.provider}/${selection.model}`
  if (typeof onDebug === 'function') {
    onDebug(`调用 ${selection.provider}/${selection.model} 解析世界书：${batches.length} 批，最多同时 ${workerCount} 批`)
  }
  const rawResults = new Array(batches.length)
  let nextIndex = 0
  let completed = 0
  for (let index = 0; index < batches.length; index += 1) {
    const value = completedResults && typeof completedResults === 'object'
      ? (Array.isArray(completedResults) ? completedResults[index] : (completedResults[index] ?? completedResults[String(index)]))
      : null
    if (isPlainObject(value)) {
      rawResults[index] = value
      completed += 1
    }
  }
  let firstError = null

  const runBatch = index => runModelCallWithRetry(async () => {
    if (typeof isCancelled === 'function' && isCancelled()) {
      throw codedError('PARSE_CANCELLED', '世界书解析已取消')
    }
    let collected
    try {
      const stream = await llm.stream({
        sessionId: `${WORLDBOOK_MODEL_SESSION_PREFIX}${gameId}:${randomUUID()}`,
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
        system: WORLDBOOK_MODEL_SYSTEM_PROMPT,
        temperature: 0.2,
        messages: [{ role: 'user', content: [{ type: 'text', text: buildWorldbookUserPrompt(batches[index], { directory }) }] }],
      })
      collected = await collectLlmResult(stream)
    } catch (error) {
      const detail = error?.failure?.message || error?.message || String(error)
      const code = error?.failure?.code || error?.code
      throw codedError('MODEL_CALL_FAILED', `模型调用失败（第 ${index + 1} 批，共 ${batches.length} 批，${modelLabel}）${code ? `[${code}] ` : ''}：${detail}`)
    }
    const { text, finish, hadReasoning } = collected
    if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
      const failure = finish.failure || {}
      const detail = failure.message || (finish.kind === 'aborted' ? '调用被中止' : '提供方返回失败')
      throw codedError('MODEL_CALL_FAILED', `模型调用失败（第 ${index + 1} 批，共 ${batches.length} 批，${modelLabel}）${failure.code ? `[${failure.code}] ` : ''}：${detail}`)
    }
    if (!text.trim()) {
      if (finish?.kind === 'max-tokens') {
        throw codedError('MODEL_CALL_FAILED', `模型达到输出上限，未返回正文（第 ${index + 1} 批，共 ${batches.length} 批，${modelLabel}）`)
      }
      if (hadReasoning) {
        throw codedError('MODEL_CALL_FAILED', `模型只返回了思考内容，没有正文（第 ${index + 1} 批，共 ${batches.length} 批，${modelLabel}）；可重试或更换后台模型`)
      }
      throw codedError('MODEL_OUTPUT_INVALID', `模型没有返回正文（第 ${index + 1} 批，共 ${batches.length} 批，${modelLabel}；停止原因：${finish?.kind || '未知'}）`)
    }
    const raw = parseModelJson(text)
    if (!isPlainObject(raw)) throw codedError('MODEL_OUTPUT_INVALID', '模型返回内容不是 JSON 对象')
    return raw
  }, { attempts: MODEL_CHECK_RETRY_ATTEMPTS, isCancelled })

  const worker = async () => {
    for (;;) {
      if (firstError) return
      if (typeof isCancelled === 'function' && isCancelled()) {
        if (!firstError) firstError = codedError('PARSE_CANCELLED', '世界书解析已取消')
        return
      }
      const index = nextIndex
      if (index >= batches.length) return
      nextIndex += 1
      if (rawResults[index] !== undefined) continue
      try {
        const raw = await runBatch(index)
        rawResults[index] = raw
        if (typeof onBatchComplete === 'function') await onBatchComplete(index, raw)
        completed += 1
        if (typeof onProgress === 'function') {
          onProgress({ batchIndex: index, batchesDone: completed, batchesTotal: batches.length })
        }
      } catch (error) {
        if (!firstError) firstError = error
        return
      }
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()))
  if (typeof isCancelled === 'function' && isCancelled()) {
    throw codedError('PARSE_CANCELLED', '世界书解析已取消')
  }
  if (firstError) throw firstError
  // 按原始批次顺序合并，避免并发完成顺序影响实体、规则等候选的合并结果。
  for (const raw of rawResults) mergeWorldbookModelOutput(combined, raw)
  return combined
}

async function callWorldbookReconcileModel({ llm, tavern, gameId, prompt, onDebug, isCancelled }) {
  if (!llm || typeof llm.stream !== 'function') {
    throw codedError('MODEL_UNAVAILABLE', '当前环境没有可用的模型服务（llm），无法完成世界书跨批核对')
  }
  if (typeof tavern?.backgroundModel !== 'function') {
    throw codedError('MODEL_UNAVAILABLE', '宿主缺少接口：backgroundModel，无法选择跨批核对模型')
  }
  let selection = null
  try {
    selection = await tavern.backgroundModel({ gameId })
  } catch (error) {
    throw codedError('MODEL_UNAVAILABLE', `读取当前对局后台模型失败：${error?.message || error}`)
  }
  if (!selection?.provider || !selection?.model) {
    throw codedError('MODEL_UNAVAILABLE', '当前对局没有配置后台模型，无法完成世界书跨批核对')
  }
  const modelLabel = `${selection.provider}/${selection.model}`
  if (typeof onDebug === 'function') onDebug(`调用 ${modelLabel} 做世界书跨批汇总核对`)
  return runModelCallWithRetry(async () => {
    let collected
    try {
      const stream = await llm.stream({
        sessionId: `${WORLDBOOK_RECONCILE_MODEL_SESSION_PREFIX}${gameId}:${randomUUID()}`,
        provider: selection.provider,
        model: selection.model,
        ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}),
        system: WORLDBOOK_RECONCILE_MODEL_SYSTEM_PROMPT,
        temperature: 0.1,
        messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
      })
      collected = await collectLlmResult(stream)
    } catch (error) {
      const detail = error?.failure?.message || error?.message || String(error)
      const code = error?.failure?.code || error?.code
      throw codedError('MODEL_CALL_FAILED', `世界书跨批汇总核对调用失败${code ? `[${code}]` : ''}（${modelLabel}）：${detail}`)
    }
    const { text, finish, hadReasoning } = collected
    if (finish && (finish.kind === 'error' || finish.kind === 'aborted')) {
      const failure = finish.failure || {}
      const detail = failure.message || (finish.kind === 'aborted' ? '调用被中止' : '提供方返回失败')
      throw codedError('MODEL_CALL_FAILED', `世界书跨批汇总核对调用失败${failure.code ? `[${failure.code}]` : ''}（${modelLabel}）：${detail}`)
    }
    if (!text.trim()) {
      if (finish?.kind === 'max-tokens') throw codedError('MODEL_CALL_FAILED', '世界书跨批汇总核对达到输出上限，未返回正文')
      if (hadReasoning) throw codedError('MODEL_CALL_FAILED', '世界书跨批汇总核对只返回了思考内容，没有正文')
      throw codedError('MODEL_OUTPUT_INVALID', `世界书跨批汇总核对没有返回正文（${modelLabel}）`)
    }
    const raw = parseModelJson(text)
    if (!isPlainObject(raw)) throw codedError('MODEL_OUTPUT_INVALID', '世界书跨批汇总核对返回内容不是 JSON 对象')
    return raw
  }, { attempts: MODEL_CHECK_RETRY_ATTEMPTS, isCancelled })
}

function splitRuleInjectionChunks(rule) {
  const title = String(rule?.title || rule?.id || '规则').replace(/\s+/g, ' ').trim().slice(0, 100)
  const body = String(rule?.text ?? '').trim()
  if (!body) return []
  const parts = []
  let rest = body
  while (rest.length > RULE_INJECTION_CHUNK_CHARS) {
    const marks = [
      rest.lastIndexOf('\n', RULE_INJECTION_CHUNK_CHARS),
      rest.lastIndexOf('。', RULE_INJECTION_CHUNK_CHARS),
      rest.lastIndexOf('；', RULE_INJECTION_CHUNK_CHARS),
    ]
    let cut = Math.max(...marks)
    if (cut < Math.floor(RULE_INJECTION_CHUNK_CHARS * 0.5)) cut = RULE_INJECTION_CHUNK_CHARS
    else cut += 1
    parts.push(rest.slice(0, cut))
    rest = rest.slice(cut)
  }
  if (rest.length || !parts.length) parts.push(rest)
  return parts.map((content, index) => {
    const label = parts.length > 1 ? `（${index + 1}/${parts.length}）` : ''
    return `【世界书规则·${title}${label}】\n${content}`
  })
}

export function createMemoryService(tavern, options = {}) {
  const receipts = new Map()
  const queues = new Map()
  const drafts = new Map()
  const pages = new Map()
  const worldbookDrafts = new Map()
  const committedWorldbookDrafts = new Map()
  const worldbookCommits = new Map()
  const worldbookModelJobs = new Map()
  const worldbookModelPlans = new Map()
  const worldbookAgentJobs = new Map()
  const pendingLogs = new Map()
  const pendingRuleChunks = new Map()
  const getLlm = typeof options.getLlm === 'function'
    ? options.getLlm
    : (() => options.llm || null)
  const customWorldbookGenerate = typeof options.generateWorldbookProposal === 'function'
    ? options.generateWorldbookProposal
    : null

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
    const hasBoundReader = typeof tavern?.worldbook?.listEntries === 'function'
    const worldbook = {
      catalog: typeof tavern?.listWorldbooks === 'function' && typeof tavern?.readWorldbook === 'function',
      read: typeof tavern?.readWorldbook === 'function',
      direct: (typeof tavern?.getGameCardId === 'function' && typeof tavern?.getCard === 'function')
        || hasBoundReader,
      bound: hasBoundReader && (tavern?.capabilities === undefined || tavern.capabilities?.boundWorldbookEntries === 1),
      model: Boolean(getLlm()) && typeof tavern?.backgroundModel === 'function',
    }
    return {
      ok: missing.length === 0,
      missing,
      recallBudget: RECALL_BUDGET,
      apiVersion: tavern?.apiVersion ?? null,
      worldbook,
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

  async function readCharacterCardName(gameId) {
    if (typeof tavern?.getCard !== 'function') return ''
    try {
      const card = await tavern.getCard({ gameId })
      return card && typeof card.name === 'string' ? card.name.trim() : ''
    } catch (error) {
      warn('读取当前角色卡名称失败，导出不含角色卡名称:', error?.message || error)
      return ''
    }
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
      await recordLog(gameId, 'warn', 'turn', `读取当前轮次失败，按初始世界读取：${error?.message || error}`)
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
      const raw = await tavern.readPluginData()
      if (raw !== null && raw !== undefined
        && (!isPlainObject(raw) || raw.schema !== PLUGIN_SCHEMA || !isPlainObject(raw.games))) {
        throw codedError('PLUGIN_DATA_INVALID', '插件跨局数据格式无法识别，已拒绝写入，避免覆盖已有世界书、日志与备份')
      }
      const doc = normalizePluginData(raw)
      const changed = await change(doc)
      if (changed === SKIP_PLUGIN_WRITE) return doc
      const next = changed && typeof changed === 'object' ? changed : doc
      const storage = { ...next, worldbooks: compactWorldbooks(next.worldbooks) }
      const fitted = fitPluginData(storage, MAX_PLUGIN_DATA_BYTES)
      if (fitted.bytes > MAX_PLUGIN_DATA_BYTES) {
        if (isPlainObject(next.worldbookAgentSession)) {
          throw codedError('AGENT_SESSION_TOO_LARGE', '检查会话临时数据超过宿主上限（256 MiB），请先确认或放弃当前草稿')
        }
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

  function logEntryOf(level, category, message, extra = {}) {
    const entry = {
      at: new Date().toISOString(),
      level: LOG_LEVELS.includes(level) ? level : 'info',
      category: String(category || 'app'),
      message: errorMessage(message),
    }
    if (Number.isFinite(Number(extra?.turn))) entry.turn = Number(extra.turn)
    return entry
  }

  function queueLog(gameId, level, category, message, extra = {}) {
    if (typeof gameId !== 'string' || !gameId.trim()) return false
    const pending = pendingLogs.get(gameId) || []
    pending.push(logEntryOf(level, category, message, extra))
    if (pending.length > MAX_LOG_ENTRIES) pending.splice(0, pending.length - MAX_LOG_ENTRIES)
    pendingLogs.set(gameId, pending)
    return true
  }

  async function recordFailure(gameId, category, error, turn) {
    return recordLog(gameId, 'error', category || 'error', errorMessage(error), { turn })
  }

  async function recordLog(gameId, level, category, message, extra = {}) {
    if (typeof gameId !== 'string' || !gameId.trim()) return false
    const entry = logEntryOf(level, category, message, extra)
    const consumed = []
    try {
      await updatePluginData(doc => {
        // 在串行队列内取快照并立即从待写列表移除，避免并发写日志时重复或误删新追加的条目。
        const pending = (pendingLogs.get(gameId) || []).slice()
        consumed.push(...pending)
        if (pending.length) pendingLogs.delete(gameId)
        for (const item of pending) appendLogEntry(doc, gameId, item)
        appendLogEntry(doc, gameId, entry)
        return doc
      })
      return true
    } catch (failure) {
      if (consumed.length) {
        const current = pendingLogs.get(gameId) || []
        pendingLogs.set(gameId, [...consumed, ...current].slice(-MAX_LOG_ENTRIES))
      }
      warn('写运行日志失败:', errorMessage(failure))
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
    const stored = Array.isArray(game?.logs) ? game.logs.slice() : []
    const logs = stored.concat(pendingLogs.get(gameId) || [])
    if (logs.length > MAX_LOG_ENTRIES) logs.splice(0, logs.length - MAX_LOG_ENTRIES)
    return {
      recalls: Array.isArray(game?.recalls) ? game.recalls.slice() : [],
      events: Array.isArray(game?.events) ? game.events.slice() : [],
      logs,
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
        ...(backup.worldbooks !== undefined ? { worldbooks: backup.worldbooks, worldbookVersions: backup.worldbookVersions } : {}),
      })),
    }
  }

  async function forgetGame(gameId) {
    requireGameId(gameId)
    return enqueue(gameId, async () => {
      for (const [draftId, draft] of worldbookDrafts) {
        if (draft.gameId === gameId) discardWorldbookDraft(draftId)
      }
      for (const [draftId, committed] of committedWorldbookDrafts) {
        if (committed.gameId === gameId) committedWorldbookDrafts.delete(draftId)
      }
      for (const [draftId, committing] of worldbookCommits) {
        if (committing.gameId === gameId) worldbookCommits.delete(draftId)
      }
      for (const [taskId, job] of worldbookModelJobs) {
        if (job.gameId === gameId) {
          job.invalidated = true
          worldbookModelJobs.delete(taskId)
        }
      }
      for (const [planId, plan] of worldbookModelPlans) {
        if (plan.gameId === gameId) worldbookModelPlans.delete(planId)
      }
      for (const [taskId, job] of worldbookAgentJobs) {
        if (job.gameId === gameId) {
          job.invalidated = true
          job.cancelled = true
          worldbookAgentJobs.delete(taskId)
        }
      }
      await updatePluginData(doc => {
        removeGameData(doc, gameId)
        if (doc.worldbookAgentSession?.gameId === gameId) clearAgentSessionSlot(doc)
        if (doc.worldbookEditPending?.gameId === gameId) doc.worldbookEditPending = null
        if (doc.localEditPending?.gameId === gameId) doc.localEditPending = null
        if (isPlainObject(doc.worldbookParseJobs)) {
          for (const [draftId, job] of Object.entries(doc.worldbookParseJobs)) {
            if (isPlainObject(job) && job.gameId === gameId) delete doc.worldbookParseJobs[draftId]
          }
        }
        return doc
      })
      pendingLogs.delete(gameId)
      pendingRuleChunks.delete(gameId)
      return { removed: true }
    })
  }

  function dispose() {
    for (const draft of worldbookDrafts.values()) draft.cancelled = true
    worldbookDrafts.clear()
    for (const job of worldbookModelJobs.values()) {
      job.cancelled = true
      job.invalidated = true
      if (job.status === 'running') {
        job.status = 'failed'
        job.error = '服务已重新加载'
        job.finishedAt = new Date().toISOString()
      }
    }
    for (const job of worldbookAgentJobs.values()) {
      job.cancelled = true
      job.invalidated = true
      if (job.status === 'running') {
        job.status = 'failed'
        job.error = '服务已重新加载'
        job.finishedAt = new Date().toISOString()
      }
    }
    worldbookModelJobs.clear()
    worldbookModelPlans.clear()
    worldbookAgentJobs.clear()
    worldbookCommits.clear()
    committedWorldbookDrafts.clear()
    drafts.clear()
    pages.clear()
  }

  async function exportMemory(args) {
    requireHostReady()
    const gameId = requireGameId(args?.gameId)
    try {
      const reading = await readState(gameId)
      const plugin = await readPluginDataDoc()
      const characterCardName = await readCharacterCardName(gameId)
      const doc = buildExportDocument(reading.state, new Date(), plugin.worldbooks, { characterCardName })
      const text = JSON.stringify(doc)
      const meta = {
        bytes: Buffer.byteLength(text, 'utf8'),
        records: doc.stats.records,
        versions: doc.stats.versions,
        operations: doc.stats.operations,
        worldbooks: doc.stats.worldbooks,
        worldbookVersions: doc.stats.worldbookVersions,
        characterCardName: doc.characterCardName,
      }
      const inline = JSON.stringify({ text, meta }).length <= RESULT_SAFE_CHARS
      const result = inline ? { text, meta } : { pageToken: storePage(gameId, text), length: text.length, meta }
      await appendEvent(gameId, 'export', true, {
        bytes: meta.bytes,
        records: meta.records,
        versions: meta.versions,
        operations: meta.operations,
        worldbooks: meta.worldbooks,
        worldbookVersions: meta.worldbookVersions,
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
      const backupId = `bak_${randomUUID()}`
      let backup = null
      try {
        await updatePluginData(doc => {
          const backupDoc = buildExportDocument(reading.state, new Date(at), doc.worldbooks)
          backup = {
            id: backupId,
            at,
            bytes: Buffer.byteLength(JSON.stringify(backupDoc), 'utf8'),
            records: backupDoc.stats.records,
            versions: backupDoc.stats.versions,
            operations: backupDoc.stats.operations,
            ...(backupDoc.stats.worldbooks !== undefined ? {
              worldbooks: backupDoc.stats.worldbooks,
              worldbookVersions: backupDoc.stats.worldbookVersions,
            } : {}),
            snapshot: backupDoc,
          }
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
              ...(backup.worldbooks !== undefined ? {
                worldbooks: backup.worldbooks,
                worldbookVersions: backup.worldbookVersions,
              } : {}),
            },
          })
          return doc
        })
      } catch (failure) {
        await appendEvent(gameId, 'backup', false, { backupId }, failure)
        throw codedError('BACKUP_FAILED', `覆盖前自动备份失败：${errorMessage(failure)}`)
      }
      const lateInfo = await getTurnInfo(gameId)
      if (lateInfo && (lateInfo.generating || lateInfo.settling || lateInfo.busy)) {
        throw codedError('TURN_BUSY', '目标对话正在生成或结算中，请稍后再导入')
      }
      if (typeof tavern?.saveGameData !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：saveGameData')
      let previousWorldbooks = null
      if (validated.worldbooks) {
        await updatePluginData(doc => {
          previousWorldbooks = cloneValue(doc.worldbooks)
          doc.worldbooks = cloneValue(validated.worldbooks)
          invalidateBaselineSession(doc)
          return doc
        })
      }
      try {
        await tavern.saveGameData({ gameId, data: { schema: SCHEMA, epoch: newEpoch, manual: validated.manual } })
      } catch (failure) {
        if (previousWorldbooks) {
          try {
            await updatePluginData(doc => {
              doc.worldbooks = previousWorldbooks
              return doc
            })
          } catch (rollbackFailure) {
            warn('导入失败后回滚世界书基线失败:', errorMessage(rollbackFailure))
          }
        }
        throw failure
      }
      if (validated.worldbooks) invalidateWorldbookModelCaches()
      const actualBytes = bytes ?? Buffer.byteLength(JSON.stringify(validated.manual), 'utf8')
      await appendEvent(gameId, action, true, {
        bytes: actualBytes,
        records: validated.stats.records,
        versions: validated.stats.versions,
        operations: validated.stats.operations,
        ...(validated.stats.worldbooks !== undefined ? {
          worldbooks: validated.stats.worldbooks,
          worldbookVersions: validated.stats.worldbookVersions,
        } : {}),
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

  function pageOrValue(gameId, payload) {
    const text = JSON.stringify(payload)
    if (text.length <= RESULT_SAFE_CHARS) return payload
    return { pageToken: storePage(gameId, text), length: text.length }
  }

  async function catalogRows() {
    if (typeof tavern?.listWorldbooks !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：listWorldbooks')
    const raw = await tavern.listWorldbooks()
    const items = Array.isArray(raw)
      ? raw
      : (Array.isArray(raw?.standalone) || Array.isArray(raw?.embedded)
        ? [
          ...(Array.isArray(raw?.standalone) ? raw.standalone : []),
          ...(Array.isArray(raw?.embedded) ? raw.embedded : []),
        ]
        : [])
    const rows = []
    for (const item of items) {
      if (!isPlainObject(item)) continue
      if (item.kind === 'standalone' && typeof item.path === 'string' && item.path.trim()) {
        const source = { kind: 'standalone', path: item.path.trim() }
        rows.push({
          source,
          sourceKey: sourceKeyOf(source),
          kind: 'standalone',
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : (source.path.split('/').pop() || '世界书'),
          cardName: '',
          entryCount: Number.isFinite(Number(item.entryCount)) ? Number(item.entryCount) : 0,
          enabledCount: Number.isFinite(Number(item.enabledCount)) ? Number(item.enabledCount) : 0,
          globalEnabled: item.globalEnabled === true,
          revision: item.revision ?? null,
        })
      } else if (item.kind === 'card' && typeof item.cardPath === 'string' && item.cardPath.trim()) {
        const source = { kind: 'card', cardPath: item.cardPath.trim() }
        rows.push({
          source,
          sourceKey: sourceKeyOf(source),
          kind: 'card',
          name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : '世界书',
          cardName: typeof item.cardName === 'string' ? item.cardName : '',
          entryCount: Number.isFinite(Number(item.entryCount)) ? Number(item.entryCount) : 0,
          enabledCount: Number.isFinite(Number(item.enabledCount)) ? Number(item.enabledCount) : 0,
          globalEnabled: false,
          revision: item.revision ?? null,
        })
      }
    }
    return rows
  }

  function directBookSummary(book) {
    return {
      sourceKey: book.sourceKey,
      source: cloneValue(book.source),
      name: book.name,
      kind: book.kind,
      fromSnapshot: book.fromSnapshot === true,
      entryCount: book.entries.length,
      enabledCount: book.entries.filter(entry => entry.enabled !== false).length,
      revision: book.revision ?? null,
    }
  }

  async function resolveDirectBooks(gameId) {
    const warnings = []
    let catalogByKey = new Map()
    try {
      for (const row of await catalogRows()) catalogByKey.set(row.sourceKey, row)
    } catch (error) {
      warnings.push(`读取世界书目录失败：${errorMessage(error)}`)
    }
    let cardId = ''
    let card = null
    try {
      if (typeof tavern?.getGameCardId === 'function') {
        const id = await tavern.getGameCardId({ gameId })
        if (typeof id === 'string' && id.trim()) cardId = id.trim()
      }
    } catch (error) {
      warnings.push(`读取当前人物卡失败：${errorMessage(error)}`)
    }
    try {
      if (typeof tavern?.getCard === 'function') card = await tavern.getCard({ gameId })
    } catch (error) {
      warnings.push(`读取当前人物卡快照失败：${errorMessage(error)}`)
    }
    const books = new Map()
    if (card && isPlainObject(card.character_book) && cardId) {
      const source = { kind: 'card', cardPath: cardId }
      const key = sourceKeyOf(source)
      try {
        const entries = entriesFromCardBook(card.character_book, source)
        // 卡上有 character_book 就按开局快照为准，即使快照里暂时 0 条，
        // 也不回落到库里已被改过的当前版（这局实际用的就是快照）。
        books.set(key, {
          sourceKey: key,
          source,
          kind: '内置世界书',
          fromSnapshot: true,
          globalEnabled: false,
          name: bookNameFromCardBook(card.character_book, card.name || cardId),
          revision: null,
          entries,
        })
      } catch (error) {
        warnings.push(`读取当前人物卡内置世界书失败：${errorMessage(error)}`)
      }
    }
    let boundEntries = []
    if (typeof tavern?.worldbook?.listEntries === 'function') {
      try {
        const raw = await tavern.worldbook.listEntries(gameId)
        boundEntries = Array.isArray(raw) ? raw : []
      } catch (error) {
        if (error?.code !== 'TAVERN_PLUGIN_NOT_FOUND') warnings.push(`读取绑定世界书失败：${errorMessage(error)}`)
      }
    }
    const boundGroups = new Map()
    for (const rawEntry of boundEntries) {
      if (!isPlainObject(rawEntry)) continue
      let source
      try { source = normalizeSource(rawEntry.source) } catch { continue }
      const key = sourceKeyOf(source)
      if (!boundGroups.has(key)) boundGroups.set(key, { source, entries: [] })
      boundGroups.get(key).entries.push(cloneValue(rawEntry))
    }
    for (const [key, group] of boundGroups) {
      if (books.has(key)) continue
      try {
        const entries = normalizeBookEntries(group.entries)
        const row = catalogByKey.get(key)
        let name = row?.name || ''
        if (!name) name = group.source.kind === 'card' ? '内置世界书' : (group.source.path.split('/').pop() || '世界书')
        const revisions = entries.map(entry => entry.revision).filter(value => value !== undefined && value !== null)
        books.set(key, {
          sourceKey: key,
          source: group.source,
          kind: group.source.kind === 'card' ? '内置世界书' : '绑定世界书',
          fromSnapshot: false,
          globalEnabled: row?.globalEnabled === true,
          name,
          revision: revisions.length ? revisions[0] : (row?.revision ?? null),
          entries,
        })
      } catch (error) {
        warnings.push(`整理绑定世界书失败：${errorMessage(error)}`)
      }
    }
    // 只有在拿不到当前人物卡（无 getCard 或读取失败）时才回退到 readWorldbook({card})。
    // getCard 成功时 character_book 为 null 就说明这张卡没有内置世界书，不能再回退——
    // 宿主对没有内置书的卡也会返回一个合成的空书，回退会把幻影空书列进当前对局。
    if (cardId && !card && typeof tavern?.readWorldbook === 'function'
      && ![...books.values()].some(book => book.source.kind === 'card' && book.source.cardPath === cardId)) {
      try {
        const record = await tavern.readWorldbook({ card: cardId })
        if (record) {
          const normalized = normalizeBookRecord(record)
          const key = sourceKeyOf(normalized.source)
          // 拿不到卡时同样无法区分真实空书与合成空书，只登记确有条目或有目录行的书。
          if (!books.has(key) && (normalized.entries.length > 0 || catalogByKey.has(key))) {
            books.set(key, {
              sourceKey: key,
              source: normalized.source,
              kind: '内置世界书',
              fromSnapshot: false,
              globalEnabled: normalized.globalEnabled === true,
              name: catalogByKey.get(key)?.name || normalized.name,
              revision: normalized.revision,
              entries: normalized.entries,
            })
          }
        }
      } catch (error) {
        if (error?.code !== 'TAVERN_PLUGIN_NOT_FOUND') warnings.push(`读取当前人物卡内置世界书失败：${errorMessage(error)}`)
      }
    }
    return {
      card: { id: cardId || null, name: card && typeof card.name === 'string' ? card.name : '' },
      books: [...books.values()],
      warnings,
    }
  }

  async function readWorldbookSource(source) {
    if (typeof tavern?.readWorldbook !== 'function') throw codedError('HOST_MISSING', '宿主缺少接口：readWorldbook')
    const normalized = normalizeSource(source)
    let raw
    try {
      raw = normalized.kind === 'card'
        ? await tavern.readWorldbook({ card: normalized.cardPath })
        : await tavern.readWorldbook({ path: normalized.path })
    } catch (error) {
      if (error?.code === 'TAVERN_PLUGIN_NOT_FOUND') throw codedError('NOT_FOUND', '宿主中找不到这本世界书')
      throw error
    }
    if (!raw) throw codedError('NOT_FOUND', '宿主中找不到这本世界书')
    return normalizeBookRecord(raw)
  }

  async function worldbookCatalog(args) {
    requireGameId(args?.gameId)
    return { worldbooks: await catalogRows() }
  }

  async function worldbookDirect(args) {
    const gameId = requireGameId(args?.gameId)
    const resolved = await resolveDirectBooks(gameId)
    return {
      card: resolved.card,
      books: resolved.books.map(directBookSummary),
      warnings: resolved.warnings.slice(0, 20),
    }
  }

  function worldbookParseJobMap(doc) {
    if (!isPlainObject(doc.worldbookParseJobs)) doc.worldbookParseJobs = {}
    return doc.worldbookParseJobs
  }

  function buildWorldbookParseCheckpoint(draft) {
    const succeeded = draft.parseState?.status === 'succeeded' && draft.parsed && draft.report
    const resultReady = succeeded || (draft.parsePhase === 'agent' && draft.parsed && draft.report)
    return {
      version: WORLDBOOK_PARSE_JOB_VERSION,
      draftId: draft.draftId,
      gameId: draft.gameId,
      sourceKey: draft.sourceKey,
      name: draft.name,
      source: cloneValue(draft.book.source),
      bookHash: draft.bookHash || worldbookBookFingerprint(draft.book),
      ...(draft.repair?.kind === 'missing' ? { entryRefs: draft.book.entries.map(entry => entry.ref) } : {}),
      fromSnapshot: draft.fromSnapshot === true,
      origin: draft.origin,
      ...(draft.repair ? { repair: cloneValue(draft.repair) } : {}),
      createdAt: draft.createdAt,
      updatedAt: new Date().toISOString(),
      phase: draft.parsePhase || 'batches',
      planVersion: WORLDBOOK_BATCH_PLAN_VERSION,
      planHash: draft.parsePlanHash || (draft.parsePlan ? worldbookPlanFingerprint(draft.parsePlan) : ''),
      inputBudgetK: draft.parsePlan?.inputBudgetK ?? null,
      batchResults: cloneValue(draft.batchResults || {}),
      reconcileResults: cloneValue(draft.reconcileResults || {}),
      parseState: cloneValue(draft.parseState || {}),
      ...(resultReady ? {
        result: {
          parsed: cloneValue(draft.parsed),
          report: cloneValue(draft.report),
          runtimeRules: cloneValue(draft.runtimeRules || []),
          rules: cloneValue(draft.rules || []),
          parsedAt: draft.parsedAt || '',
          ...(draft.agentReview ? { agentReview: cloneValue(draft.agentReview) } : {}),
        },
      } : {}),
    }
  }

  function pruneWorldbookParseJobs(jobs, keepId) {
    for (const [draftId, job] of Object.entries(jobs)) {
      if (draftId === keepId) continue
      if (!isPlainObject(job) || job.version !== WORLDBOOK_PARSE_JOB_VERSION || isWorldbookParseJobExpired(job)) {
        delete jobs[draftId]
      }
    }
    const entries = Object.entries(jobs)
    if (entries.length <= MAX_WORLDBOOK_PARSE_JOBS) return jobs
    entries.sort((a, b) => String(b[1]?.updatedAt || b[1]?.createdAt || '')
      .localeCompare(String(a[1]?.updatedAt || a[1]?.createdAt || '')))
    const kept = new Set([keepId])
    for (const [draftId] of entries) {
      if (kept.size >= MAX_WORLDBOOK_PARSE_JOBS) break
      kept.add(draftId)
    }
    const next = {}
    for (const [draftId, job] of entries) {
      if (kept.has(draftId)) next[draftId] = job
    }
    return next
  }

  function isWorldbookParseJobExpired(job) {
    const at = Date.parse(String(job?.updatedAt || job?.createdAt || ''))
    return Number.isFinite(at) && Date.now() - at > WORLDBOOK_PARSE_JOB_MAX_AGE_MS
  }

  async function saveWorldbookParseCheckpoint(draft) {
    if (!draft || draft.cancelled || worldbookDrafts.get(draft.draftId) !== draft) return
    try {
      await updatePluginData(doc => {
        if (draft.cancelled || worldbookDrafts.get(draft.draftId) !== draft) return doc
        const jobs = worldbookParseJobMap(doc)
        jobs[draft.draftId] = buildWorldbookParseCheckpoint(draft)
        doc.worldbookParseJobs = pruneWorldbookParseJobs(jobs, draft.draftId)
        return doc
      })
    } catch (error) {
      queueLog(draft.gameId, 'warn', 'worldbook', `保存世界书解析进度失败：${errorMessage(error)}`)
    }
  }

  async function removeWorldbookParseCheckpoint(draftId) {
    if (!draftId) return
    try {
      // 判空与删除都放进串行队列，避免和正在保存的首次检查点竞争；没有残留时不写插件数据。
      await updatePluginData(doc => {
        if (!isPlainObject(doc.worldbookParseJobs) || !Object.hasOwn(doc.worldbookParseJobs, draftId)) {
          return SKIP_PLUGIN_WRITE
        }
        delete doc.worldbookParseJobs[draftId]
        return doc
      })
    } catch (error) {
      warn('删除世界书解析进度失败:', errorMessage(error))
    }
  }

  async function removeWorldbookParseCheckpointsForSource(gameId, sourceKey) {
    if (!gameId || !sourceKey) return
    try {
      await updatePluginData(doc => {
        const jobs = doc.worldbookParseJobs
        if (!isPlainObject(jobs)) return SKIP_PLUGIN_WRITE
        let changed = false
        for (const [draftId, job] of Object.entries(jobs)) {
          if (isPlainObject(job) && job.gameId === gameId && job.sourceKey === sourceKey) {
            delete jobs[draftId]
            changed = true
          }
        }
        return changed ? doc : SKIP_PLUGIN_WRITE
      })
    } catch (error) {
      warn('清理同来源世界书解析检查点失败:', errorMessage(error))
    }
  }

  async function worldbookBookForJob(job, doc) {
    if (job.origin === 'repair' && job.repair?.kind === 'missing') {
      const baseline = doc?.worldbooks?.baselines?.[job.repair.baselineId]
      const version = baseline?.versions?.find(item => item.rev === job.repair.baselineRev)
      if (!version || !isPlainObject(version.book) || !Array.isArray(version.book.entries)) return null
      const refs = new Set((Array.isArray(job.entryRefs) ? job.entryRefs : []).map(String))
      if (!refs.size) return null
      const entries = version.book.entries.filter(entry => refs.has(String(entry.ref)))
      if (entries.length !== refs.size) return null
      return { ...cloneValue(version.book), entries: cloneValue(entries) }
    }
    try {
      if (job.origin === 'direct') {
        if (typeof job.sourceKey !== 'string' || !job.sourceKey) return null
        const resolved = await resolveDirectBooks(job.gameId)
        const hit = resolved.books.find(book => book.sourceKey === job.sourceKey)
        if (!hit) return null
        return {
          name: hit.name || '世界书',
          source: normalizeSource(hit.source),
          revision: hit.revision ?? null,
          globalEnabled: hit.globalEnabled === true,
          entries: hit.entries,
        }
      }
      const source = normalizeSource(job.source)
      const record = await readWorldbookSource(source)
      return {
        name: record.name || '世界书',
        source: normalizeSource(record.source),
        revision: record.revision ?? null,
        globalEnabled: record.globalEnabled === true,
        entries: normalizeBookEntries(record.entries),
      }
    } catch {
      return null
    }
  }

  async function hydrateWorldbookParseJob(job, doc) {
    if (!isPlainObject(job) || job.version !== WORLDBOOK_PARSE_JOB_VERSION) return null
    if (isWorldbookParseJobExpired(job)) return null
    if (typeof job.draftId !== 'string' || typeof job.gameId !== 'string') return null
    if (typeof job.bookHash !== 'string' || typeof job.planHash !== 'string') return null
    if (job.planVersion !== WORLDBOOK_BATCH_PLAN_VERSION) return null
    const book = await worldbookBookForJob(job, doc)
    if (!book || worldbookBookFingerprint(book) !== job.bookHash) return null
    let parsePlan
    try {
      parsePlan = buildWorldbookParsePlan(book.entries, { inputBudgetK: job.inputBudgetK })
    } catch {
      return null
    }
    if (parsePlan.version !== job.planVersion || worldbookPlanFingerprint(parsePlan) !== job.planHash) return null
    const batchResults = {}
    if (isPlainObject(job.batchResults)) {
      for (const [key, value] of Object.entries(job.batchResults)) {
        if (/^\d+$/.test(key) && isPlainObject(value)) batchResults[key] = cloneValue(value)
      }
    }
    const reconcileResults = {}
    if (isPlainObject(job.reconcileResults)) {
      for (const [key, value] of Object.entries(job.reconcileResults)) {
        if (/^\d+$/.test(key) && isPlainObject(value)) reconcileResults[key] = cloneValue(value)
      }
    }
    const parsed = isPlainObject(job.result?.parsed) ? cloneValue(job.result.parsed) : null
    const report = isPlainObject(job.result?.report) ? cloneValue(job.result.report) : null
    const runtimeRules = Array.isArray(job.result?.runtimeRules) ? cloneValue(job.result.runtimeRules) : []
    const storedRules = Array.isArray(job.result?.rules) ? cloneValue(job.result.rules) : null
    const succeeded = job.phase === 'succeeded' && parsed && report
    const hasPreview = succeeded || (job.phase === 'agent' && parsed && report)
    const state = isPlainObject(job.parseState) ? cloneValue(job.parseState) : {}
    const phase = ['batches', 'reconcile', 'finalize', 'agent', 'succeeded'].includes(job.phase) ? job.phase : 'batches'
    const wasFailed = !succeeded && state.status === 'failed'
    let restoredState = { ...state }
    if (succeeded) {
      restoredState = { ...state, status: 'succeeded', error: '', errorCode: '' }
    } else if (wasFailed) {
      restoredState = {
        ...state,
        status: 'failed',
        error: typeof state.error === 'string' ? state.error : '',
        errorCode: typeof state.errorCode === 'string' ? state.errorCode : '',
      }
    } else {
      // 进程在解析中退出：用最后一次检查点时间补记已运行时间，暂停等待手动继续。
      const elapsedBefore = Math.max(0, Number(state.elapsedMs) || 0)
      const startedAt = Date.parse(String(state.startedAt || ''))
      const lastCheckpointAt = Date.parse(String(job.updatedAt || ''))
      const extra = Number.isFinite(startedAt) && Number.isFinite(lastCheckpointAt)
        ? Math.max(0, lastCheckpointAt - startedAt)
        : 0
      restoredState = { ...state, status: 'paused', error: '', errorCode: '', elapsedMs: elapsedBefore + extra, startedAt: '' }
    }
    if (!succeeded && !wasFailed) {
      const batchTotal = Array.isArray(parsePlan?.batches) ? parsePlan.batches.length : 0
      const batchesDone = Object.keys(batchResults).length
      queueLog(
        job.gameId,
        'info',
        'worldbook',
        `从检查点恢复世界书解析「${job.name || book.name || '世界书'}」：已暂停于${worldbookLogPhaseLabel(phase === 'succeeded' ? 'finalize' : phase)}阶段，已完成 ${batchesDone}/${batchTotal} 批、核对结果 ${Object.keys(reconcileResults).length} 块，待继续`,
      )
    }
    return {
      draftId: job.draftId,
      gameId: job.gameId,
      sourceKey: job.sourceKey || sourceKeyOf(book.source),
      name: job.name || book.name || '世界书',
      book,
      bookHash: job.bookHash,
      fromSnapshot: job.fromSnapshot === true,
      origin: job.origin || 'extra',
      ...(job.repair ? { repair: cloneValue(job.repair) } : {}),
      createdAt: job.createdAt || new Date().toISOString(),
      parsed: hasPreview ? parsed : null,
      report: hasPreview ? report : null,
      runtimeRules: hasPreview ? runtimeRules : [],
      rules: hasPreview ? (storedRules || buildWorldbookRules(book.entries, runtimeRules, parsed?.entryClassifications)) : buildWorldbookRules(book.entries, [], []),
      parsedAt: hasPreview ? (job.result?.parsedAt || job.updatedAt || '') : '',
      ...(isPlainObject(job.result?.agentReview) ? { agentReview: cloneValue(job.result.agentReview) } : {}),
      parseState: restoredState,
      parseRun: null,
      cancelled: false,
      parsePlan,
      parsePlanHash: job.planHash,
      batchResults,
      reconcileResults,
      parsePhase: succeeded ? 'succeeded' : (phase === 'succeeded' ? 'finalize' : phase),
    }
  }

  async function restoreWorldbookDraftFromStore(gameId, draftId) {
    const existing = worldbookDrafts.get(draftId)
    if (existing && existing.gameId === gameId) return existing
    const doc = await readPluginDataDoc()
    const job = isPlainObject(doc.worldbookParseJobs) ? doc.worldbookParseJobs[draftId] : null
    if (!isPlainObject(job) || job.gameId !== gameId) return null
    const draft = await hydrateWorldbookParseJob(job, doc)
    if (!draft) return null
    worldbookDrafts.set(draftId, draft)
    return draft
  }

  async function openWorldbookDraftForAction(args) {
    const gameId = requireGameId(args?.gameId)
    const draftId = typeof args?.draftId === 'string' ? args.draftId : ''
    let draft = worldbookDrafts.get(draftId)
    if (!draft) draft = await restoreWorldbookDraftFromStore(gameId, draftId)
    if (!draft || draft.gameId !== gameId || draft.cancelled) {
      throw codedError('NOT_FOUND', '世界书导入草稿不存在或已失效')
    }
    return { gameId, draftId, draft }
  }

  async function worldbookPrepare(args) {
    const gameId = requireGameId(args?.gameId)
    const source = normalizeSource(args?.source)
    let book
    let origin = 'extra'
    let fromSnapshot = false
    if (args?.direct === true) {
      const resolved = await resolveDirectBooks(gameId)
      const key = sourceKeyOf(source)
      const hit = resolved.books.find(item => item.sourceKey === key)
      if (!hit) throw codedError('NOT_FOUND', '当前对局没有这本世界书')
      book = {
        name: hit.name,
        source: hit.source,
        revision: hit.revision ?? null,
        globalEnabled: hit.globalEnabled === true,
        entries: hit.entries,
      }
      origin = 'direct'
      fromSnapshot = hit.fromSnapshot === true
    } else {
      // 额外导入只限当前对局角色卡内置与绑定世界书之外的世界书；
      // 当前对局书目必须按直读规则（快照优先）进入，不能被额外导入用库当前版顶替。
      const key = sourceKeyOf(source)
      const resolved = await resolveDirectBooks(gameId)
      if (resolved.books.some(item => item.sourceKey === key)) {
        throw codedError('INVALID_ARGUMENT', '这本世界书属于当前对局的内置或绑定世界书，请从“当前对局的世界书”读取，不能作为额外导入')
      }
      book = await readWorldbookSource(source)
    }
    const normalizedBook = {
      name: book.name || '世界书',
      source: normalizeSource(book.source),
      revision: book.revision ?? null,
      globalEnabled: book.globalEnabled === true,
      entries: normalizeBookEntries(Array.isArray(book.entries) ? book.entries : []),
    }
    const sourceKey = sourceKeyOf(normalizedBook.source)
    for (const old of [...worldbookDrafts.values()]) {
      if (old.gameId !== gameId || old.sourceKey !== sourceKey) continue
      discardWorldbookDraft(old.draftId)
      await removeWorldbookParseCheckpoint(old.draftId)
    }
    await removeWorldbookParseCheckpointsForSource(gameId, sourceKey)
    const draftId = `wb_${randomUUID()}`
    if (worldbookDrafts.size >= MAX_WORLDBOOK_DRAFTS) {
      const oldest = worldbookDrafts.keys().next().value
      if (oldest !== undefined) {
        discardWorldbookDraft(oldest)
        await removeWorldbookParseCheckpoint(oldest)
      }
    }
    const draft = {
      draftId,
      gameId,
      sourceKey,
      name: normalizedBook.name,
      book: normalizedBook,
      bookHash: worldbookBookFingerprint(normalizedBook),
      fromSnapshot,
      origin,
      createdAt: new Date().toISOString(),
      parsed: null,
      report: null,
      runtimeRules: [],
      rules: buildWorldbookRules(normalizedBook.entries, [], []),
      parsePlan: null,
      batchResults: {},
      reconcileResults: {},
      parsePhase: 'batches',
      parseState: {
        status: 'idle', batchesDone: 0, batchesTotal: 0,
        entriesDone: 0, entriesTotal: 0,
        concurrency: 0,
        startedAt: '', finishedAt: '', elapsedMs: 0, error: '', errorCode: '',
      },
      parseRun: null,
      cancelled: false,
    }
    worldbookDrafts.set(draftId, draft)
    queueLog(
      gameId,
      'info',
      'worldbook',
      `准备世界书「${normalizedBook.name}」：${normalizedBook.entries.length} 条，启用 ${normalizedBook.entries.filter(entry => entry.enabled !== false).length} 条，${origin === 'direct' ? '当前对局直读' : '额外导入'}`,
    )
    return pageOrValue(gameId, {
      draftId,
      sourceKey: draft.sourceKey,
      name: draft.name,
      source: cloneValue(normalizedBook.source),
      book: normalizedBook,
      origin,
      fromSnapshot,
    })
  }

  function findWorldbookBaselineVersion(doc, id, rev) {
    const baseline = doc.worldbooks?.baselines?.[id]
    if (!baseline) throw codedError('NOT_FOUND', '世界书基线不存在')
    const targetRev = rev === undefined || rev === null ? baseline.activeRev : Number(rev)
    if (!Number.isSafeInteger(targetRev)) throw codedError('INVALID_ARGUMENT', '世界书基线版本号无效')
    const version = baseline.versions.find(item => item.rev === targetRev)
    if (!version) throw codedError('NOT_FOUND', '世界书基线版本不存在')
    return { baseline, version }
  }

  async function worldbookQuality(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const doc = await readPluginDataDoc()
    const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
    const quality = analyzeWorldbookQuality({
      entries: version.book?.entries || [],
      parsed: version.parsed || {},
      rules: version.rules || [],
      report: version.report || {},
    })
    const session = sessionOf(doc, gameId, id, version.rev)
    const modelCheck = session?.check || null
    const issues = buildWorldbookIssues({
      parsed: version.parsed || {},
      quality,
      modelCheck,
      reviews: version.reviews || {},
    })
    const issueIds = new Set(issues.map(issue => issue.id))
    const orphanReviews = Object.entries(version.reviews || {})
      .filter(([key]) => key.startsWith('model:') && !issueIds.has(key))
      .map(([key, value]) => ({ id: key, ...cloneValue(value) }))
    return pageOrValue(gameId, {
      id: baseline.id,
      name: baseline.name,
      rev: version.rev,
      activeRev: baseline.activeRev,
      ...quality,
      issues,
      issueReviews: cloneValue(version.reviews || {}),
      ...(orphanReviews.length ? { orphanReviews } : {}),
      check: modelCheck ? sessionCheckSummary(modelCheck) : null,
    })
  }

  async function worldbookIssueReview(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const issueKey = typeof args?.issueKey === 'string' ? args.issueKey.trim() : ''
    if (!issueKey || issueKey.length > 260 || ['__proto__', 'constructor', 'prototype'].includes(issueKey)) {
      throw codedError('INVALID_ARGUMENT', '问题标识无效')
    }
    const status = typeof args?.status === 'string' ? args.status : ''
    if (!ISSUE_STATUSES.includes(status)) throw codedError('INVALID_ARGUMENT', '问题处理状态无效')
    const note = typeof args?.note === 'string' ? args.note.trim().slice(0, 1000) : ''
    let saved = null
    await updatePluginData(doc => {
      const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
      const reviews = isPlainObject(version.reviews) ? cloneValue(version.reviews) : {}
      if (status === 'open' && !note) {
        delete reviews[issueKey]
      } else {
        reviews[issueKey] = { status, note, updatedAt: new Date().toISOString() }
      }
      version.reviews = reviews
      if (!Object.keys(reviews).length) delete version.reviews
      saved = { baseline, version }
      return doc
    })
    await recordLog(gameId, 'info', 'worldbook', `更新世界书「${saved.baseline.name}」v${saved.version.rev} 的问题处理状态：${status}`)
    return {
      id,
      name: saved.baseline.name,
      rev: saved.version.rev,
      issueKey,
      disposition: status === 'open' && !note
        ? { status: 'open', note: '', updatedAt: '' }
        : { status, note, updatedAt: saved.version.reviews?.[issueKey]?.updatedAt || '' },
    }
  }

  async function worldbookPrepareMissing(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const doc = await readPluginDataDoc()
    const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
    if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新检查后再补解析')
    const quality = analyzeWorldbookQuality({
      entries: version.book?.entries || [],
      parsed: version.parsed || {},
      rules: version.rules || [],
      report: version.report || {},
    })
    const selected = Array.isArray(args?.refs) && args.refs.length ? new Set(args.refs.map(String)) : null
    const missing = new Set(quality.missingEntries.map(item => String(item.ref)).filter(ref => !selected || selected.has(ref)))
    if (!missing.size) throw codedError('INVALID_ARGUMENT', '没有漏解析的启用内容条目')
    const entries = (version.book?.entries || []).filter(entry => missing.has(String(entry.ref)))
    const subsetBook = {
      ...cloneValue(version.book),
      entries: cloneValue(entries),
    }
    const draftId = `wb_${randomUUID()}`
    if (worldbookDrafts.size >= MAX_WORLDBOOK_DRAFTS) {
      const oldest = worldbookDrafts.keys().next().value
      if (oldest !== undefined) discardWorldbookDraft(oldest)
    }
    const draft = {
      draftId,
      gameId,
      sourceKey: baseline.sourceKey || baseline.id,
      name: baseline.name,
      book: subsetBook,
      bookHash: worldbookBookFingerprint(subsetBook),
      fromSnapshot: false,
      origin: 'repair',
      repair: { kind: 'missing', baselineId: baseline.id, baselineRev: version.rev },
      createdAt: new Date().toISOString(),
      parsed: null,
      report: null,
      runtimeRules: [],
      rules: buildWorldbookRules(subsetBook.entries, [], []),
      parsePlan: null,
      batchResults: {},
      reconcileResults: {},
      parsePhase: 'batches',
      parseState: {
        status: 'idle', batchesDone: 0, batchesTotal: 0,
        entriesDone: 0, entriesTotal: 0,
        concurrency: 0,
        startedAt: '', finishedAt: '', elapsedMs: 0, error: '', errorCode: '',
      },
      parseRun: null,
      cancelled: false,
    }
    worldbookDrafts.set(draftId, draft)
    queueLog(gameId, 'info', 'worldbook', `准备补解析世界书「${baseline.name}」v${version.rev}：缺失 ${entries.length} 条`)
    return pageOrValue(gameId, {
      draftId,
      sourceKey: draft.sourceKey,
      name: draft.name,
      source: cloneValue(subsetBook.source),
      book: subsetBook,
      origin: 'repair',
      fromSnapshot: false,
      repair: { ...draft.repair },
    })
  }

  async function worldbookRepairReclassify(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    let changed = []
    let saved = null
    await updatePluginData(doc => {
      const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
      if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新检查后再修复')
      const result = reclassifyCharacterProfileFacts(version.parsed || {}, args?.factIds)
      if (!result.changed.length) throw codedError('INVALID_ARGUMENT', '没有可归入人物档案的信息')
      const report = buildReportFromParsed(result.parsed, version.report?.unresolved || [])
      invalidateBaselineSession(doc)
      saved = addWorldbookVersion(doc.worldbooks, {
        source: cloneValue(version.book.source),
        name: baseline.name,
        book: cloneValue(version.book),
        parsed: result.parsed,
        report,
        rules: cloneValue(version.rules || []),
        at: new Date().toISOString(),
      })
      changed = result.changed
      return doc
    })
    await recordLog(gameId, 'info', 'worldbook', `重分类世界书「${saved.baseline.name}」：${changed.length} 条人物信息归入人物档案，版本 v${saved.version.rev}`)
    return { id, name: saved.baseline.name, rev: saved.version.rev, changed: changed.length, counts: saved.version.report?.counts }
  }

  async function worldbookRepairDedupe(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    let merged = null
    let saved = null
    await updatePluginData(doc => {
      const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
      if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新检查后再修复')
      const result = mergeDuplicateItems(version.parsed || {})
      const kinds = ['facts', 'events', 'presets']
      if (!kinds.some(kind => result.merged[kind].length)) throw codedError('INVALID_ARGUMENT', '没有可合并的同名重复项')
      const report = buildReportFromParsed(result.parsed, version.report?.unresolved || [])
      invalidateBaselineSession(doc)
      saved = addWorldbookVersion(doc.worldbooks, {
        source: cloneValue(version.book.source),
        name: baseline.name,
        book: cloneValue(version.book),
        parsed: result.parsed,
        report,
        rules: cloneValue(version.rules || []),
        at: new Date().toISOString(),
      })
      merged = result.merged
      return doc
    })
    const counts = Object.fromEntries(['facts', 'events', 'presets'].map(kind => [kind, merged[kind].length]))
    await recordLog(gameId, 'info', 'worldbook', `合并世界书「${saved.baseline.name}」重复项：事实 ${counts.facts} 组、事件 ${counts.events} 组、预设 ${counts.presets} 组，版本 v${saved.version.rev}`)
    return { id, name: saved.baseline.name, rev: saved.version.rev, merged: counts, counts: saved.version.report?.counts }
  }

  async function worldbookRepairMergeEntities(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const name = typeof args?.name === 'string' ? args.name.trim() : ''
    if (!name) throw codedError('INVALID_ARGUMENT', '缺少要合并的同名实体组名称')
    let merged = []
    let saved = null
    await updatePluginData(doc => {
      const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
      if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新检查后再修复')
      const result = mergeSameNameEntityTypes(version.parsed || {}, name)
      if (!result.merged.length) throw codedError('INVALID_ARGUMENT', '没有该名称的同名跨类型实体可合并')
      const report = buildReportFromParsed(result.parsed, version.report?.unresolved || [])
      invalidateBaselineSession(doc)
      saved = addWorldbookVersion(doc.worldbooks, {
        source: cloneValue(version.book.source),
        name: baseline.name,
        book: cloneValue(version.book),
        parsed: result.parsed,
        report,
        rules: cloneValue(version.rules || []),
        at: new Date().toISOString(),
      })
      merged = result.merged
      return doc
    })
    await recordLog(gameId, 'info', 'worldbook', `合并世界书「${saved.baseline.name}」同名实体「${name}」：生成多类型实体，版本 v${saved.version.rev}`)
    return { id, name: saved.baseline.name, rev: saved.version.rev, merged: merged.length, counts: saved.version.report?.counts }
  }

  async function worldbookRepairLinkRoleViews(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const links = Array.isArray(args?.links) ? args.links : []
    if (!links.length) throw codedError('INVALID_ARGUMENT', '缺少角色视角链接修改')
    let changed = []
    let saved = null
    await updatePluginData(doc => {
      const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
      if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新检查后再修复')
      const result = relinkRoleViews(version.parsed || {}, links)
      if (!result.changed.length) throw codedError('INVALID_ARGUMENT', '角色视角链接没有变化')
      const report = buildReportFromParsed(result.parsed, version.report?.unresolved || [])
      invalidateBaselineSession(doc)
      saved = addWorldbookVersion(doc.worldbooks, {
        source: cloneValue(version.book.source),
        name: baseline.name,
        book: cloneValue(version.book),
        parsed: result.parsed,
        report,
        rules: cloneValue(version.rules || []),
        at: new Date().toISOString(),
      })
      changed = result.changed
      return doc
    })
    await recordLog(gameId, 'info', 'worldbook', `调整世界书「${saved.baseline.name}」角色视角链接 ${changed.length} 条，版本 v${saved.version.rev}`)
    return { id, name: saved.baseline.name, rev: saved.version.rev, changed: changed.length, counts: saved.version.report?.counts }
  }

  function applyWorldbookEditToVersion(version, operations) {
    const result = applyWorldbookEditOperations({
      parsed: version.parsed || {},
      rules: version.rules || [],
      entries: version.book?.entries || [],
      operations,
    })
    const report = buildReportFromParsed(result.parsed, version.report?.unresolved || [])
    const diff = diffWorldbookVersions(
      { parsed: version.parsed || {}, rules: version.rules || [] },
      { parsed: result.parsed, rules: result.rules },
    )
    return { ...result, report, diff }
  }

  async function worldbookEditPreview(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const doc = await readPluginDataDoc()
    const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
    if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '只能编辑当前基线版本')
    const result = applyWorldbookEditToVersion(version, args?.operations)
    return pageOrValue(gameId, {
      id: baseline.id,
      name: baseline.name,
      rev: version.rev,
      changed: result.changed,
      diff: result.diff,
      counts: result.report.counts,
    })
  }

  async function worldbookEditApply(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    let saved = null
    let changed = []
    let diff = null
    await updatePluginData(doc => {
      const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
      if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新编辑')
      const result = applyWorldbookEditToVersion(version, args?.operations)
      invalidateBaselineSession(doc)
      if (isPlainObject(doc.worldbookEditPending) && doc.worldbookEditPending.gameId === gameId) {
        doc.worldbookEditPending = null
      }
      saved = addWorldbookVersion(doc.worldbooks, {
        source: cloneValue(version.book.source),
        name: baseline.name,
        book: cloneValue(version.book),
        parsed: result.parsed,
        report: result.report,
        rules: result.rules,
        at: new Date().toISOString(),
      })
      changed = result.changed
      diff = result.diff
      return doc
    })
    await recordLog(
      gameId,
      'info',
      'worldbook',
      `编辑世界书「${saved.baseline.name}」v${saved.version.rev - 1}→v${saved.version.rev}：变更 ${changed.length} 项（新增 ${changed.filter(item => item.op === 'add').length}、修改 ${changed.filter(item => item.op === 'update').length}、删除 ${changed.filter(item => item.op === 'delete').length}）`,
    )
    return {
      id,
      name: saved.baseline.name,
      rev: saved.version.rev,
      changed: changed.length,
      counts: saved.version.report?.counts,
    }
  }

  // 待保存修改（编辑草稿队列）的临时槽：只防重启与重开面板丢失；确认保存、清空、删局或版本变化后失效。
  function editPendingSlotOf(doc, gameId, id = '', rev = null) {
    const slot = doc?.worldbookEditPending
    if (!isPlainObject(slot) || slot.gameId !== gameId) return null
    if (id && slot.baselineId !== id) return null
    if (rev !== null && slot.rev !== rev) return null
    const baseline = doc?.worldbooks?.baselines?.[slot.baselineId]
    if (!baseline || baseline.activeRev !== slot.rev) return null
    return slot
  }

  async function worldbookEditPendingRead(args) {
    const gameId = requireGameId(args?.gameId)
    const doc = await readPluginDataDoc()
    const id = typeof args?.id === 'string' ? args.id : ''
    const rev = args?.rev === undefined || args?.rev === null ? null : Number(args?.rev)
    if (rev !== null && !Number.isSafeInteger(rev)) throw codedError('INVALID_ARGUMENT', '世界书基线版本号无效')
    const slot = editPendingSlotOf(doc, gameId, id, rev)
    if (!slot) {
      // 槽所属基线版本已失效（如检查修复或回退产生新版本）时顺手清理，避免陈旧槽长期占用插件数据。
      const raw = doc?.worldbookEditPending
      if (isPlainObject(raw) && raw.gameId === gameId) {
        const baseline = doc?.worldbooks?.baselines?.[raw.baselineId]
        if (!baseline || baseline.activeRev !== raw.rev) {
          await updatePluginData(current => {
            if (isPlainObject(current.worldbookEditPending)
              && current.worldbookEditPending.gameId === gameId
              && current.worldbookEditPending.baselineId === raw.baselineId
              && current.worldbookEditPending.rev === raw.rev) {
              current.worldbookEditPending = null
              return current
            }
            return SKIP_PLUGIN_WRITE
          })
        }
      }
      return { pending: null }
    }
    return pageOrValue(gameId, {
      pending: {
        baselineId: slot.baselineId,
        rev: slot.rev,
        updatedAt: slot.updatedAt || '',
        operations: slot.operations,
      },
    })
  }

  async function worldbookEditPendingSave(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const operations = Array.isArray(args?.operations) ? args.operations : []
    if (!operations.length) throw codedError('INVALID_ARGUMENT', '缺少待保存修改')
    const rev = Number(args?.rev)
    const raw = { gameId, baselineId: id, rev, updatedAt: new Date().toISOString(), operations }
    const slot = normalizeWorldbookEditPending(raw)
    if (!slot) {
      if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_WORLDBOOK_EDIT_PENDING_BYTES) {
        throw codedError('EDIT_PENDING_TOO_LARGE', '待保存修改过大，暂存失败；请先预览并确认保存或精简修改')
      }
      throw codedError('INVALID_ARGUMENT', '待保存修改格式无效')
    }
    await updatePluginData(doc => {
      const baseline = doc?.worldbooks?.baselines?.[id]
      const version = baseline?.versions?.find(item => item.rev === slot.rev)
      if (!baseline || !version) throw codedError('NOT_FOUND', '世界书基线版本不存在')
      if (baseline.activeRev !== slot.rev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，待保存修改无法暂存')
      doc.worldbookEditPending = slot
      return doc
    })
    return { saved: true, count: slot.operations.length }
  }

  async function worldbookEditPendingClear(args) {
    const gameId = requireGameId(args?.gameId)
    let cleared = false
    await updatePluginData(current => {
      if (!isPlainObject(current.worldbookEditPending) || current.worldbookEditPending.gameId !== gameId) {
        return SKIP_PLUGIN_WRITE
      }
      current.worldbookEditPending = null
      cleared = true
      return current
    })
    return { cleared }
  }

  // §59 本局待保存修改（记忆页队列）的临时槽：只对当前对局有效，确认保存、清空或删局后清除。
  async function localEditPendingRead(args) {
    const gameId = requireGameId(args?.gameId)
    const doc = await readPluginDataDoc()
    const slot = doc?.localEditPending
    if (!isPlainObject(slot) || slot.gameId !== gameId) return { pending: null }
    return pageOrValue(gameId, { pending: { updatedAt: slot.updatedAt || '', operations: slot.operations } })
  }

  async function localEditPendingSave(args) {
    const gameId = requireGameId(args?.gameId)
    const operations = Array.isArray(args?.operations) ? args.operations : []
    if (!operations.length) throw codedError('INVALID_ARGUMENT', '缺少待保存修改')
    const raw = { gameId, updatedAt: new Date().toISOString(), operations }
    const slot = normalizeLocalEditPending(raw)
    if (!slot) {
      if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_LOCAL_EDIT_PENDING_BYTES) {
        throw codedError('LOCAL_EDIT_PENDING_TOO_LARGE', '待保存修改过大，暂存失败；请先确认保存或精简修改')
      }
      throw codedError('INVALID_ARGUMENT', '待保存修改格式无效')
    }
    await updatePluginData(doc => {
      doc.localEditPending = slot
      return doc
    })
    return { saved: true, count: slot.operations.length }
  }

  async function localEditPendingClear(args) {
    const gameId = requireGameId(args?.gameId)
    let cleared = false
    await updatePluginData(current => {
      if (!isPlainObject(current.localEditPending) || current.localEditPending.gameId !== gameId) {
        return SKIP_PLUGIN_WRITE
      }
      current.localEditPending = null
      cleared = true
      return current
    })
    return { cleared }
  }

  function rememberWorldbookModelJob(job) {
    while (worldbookModelJobs.size >= MAX_WORLDBOOK_MODEL_JOBS) {
      const oldestFinished = [...worldbookModelJobs.entries()].find(([, item]) => item.status !== 'running')
      if (!oldestFinished) break
      worldbookModelJobs.delete(oldestFinished[0])
    }
    worldbookModelJobs.set(job.taskId, job)
  }

  function rememberWorldbookModelPlan(plan) {
    while (worldbookModelPlans.size >= MAX_WORLDBOOK_MODEL_PLANS) {
      const oldest = worldbookModelPlans.keys().next().value
      if (oldest === undefined) break
      worldbookModelPlans.delete(oldest)
    }
    worldbookModelPlans.set(plan.planId, plan)
  }

  // 检查与修复临时会话槽：单槽覆盖，不进 worldbooks 版本历史与导出包。
  function clearAgentSessionSlot(doc) {
    if (isPlainObject(doc)) doc.worldbookAgentSession = null
  }

  function sessionOf(doc, gameId, baselineId, rev) {
    const session = doc?.worldbookAgentSession
    if (!isPlainObject(session) || session.gameId !== gameId || session.baselineId !== baselineId || session.rev !== rev) return null
    const baseline = doc?.worldbooks?.baselines?.[baselineId]
    if (!baseline || baseline.activeRev !== rev) return null
    return session
  }

  function writeSessionSlot(doc, gameId, baselineId, rev, patch = {}) {
    const prev = isPlainObject(doc.worldbookAgentSession) ? doc.worldbookAgentSession : null
    const reusable = prev && prev.gameId === gameId && prev.baselineId === baselineId && prev.rev === rev ? prev : null
    const draft = patch.draft !== undefined ? patch.draft : (reusable?.draft || null)
    const check = patch.check !== undefined ? patch.check : (reusable?.check || null)
    doc.worldbookAgentSession = draft || check
      ? { gameId, baselineId, rev, updatedAt: new Date().toISOString(), draft, check }
      : null
    return doc
  }

  function buildSessionCheck(kind, result, fallback = {}) {
    return {
      kind,
      checkedAt: result?.checkedAt || new Date().toISOString(),
      id: result?.id || fallback.id || '',
      name: result?.name || fallback.name || '',
      rev: result?.rev ?? fallback.rev ?? 0,
      findings: cloneValue(result?.findings || []),
      conclusions: cloneValue(result?.conclusions || []),
      actions: cloneValue(result?.actions || []),
      counts: cloneValue(result?.counts || {}),
      ...(Array.isArray(result?.candidateJudgments)
        ? { candidateJudgments: cloneValue(result.candidateJudgments) }
        : {}),
    }
  }

  function sessionCheckSummary(check) {
    if (!isPlainObject(check)) return null
    return {
      kind: check.kind,
      checkedAt: check.checkedAt,
      id: check.id,
      name: check.name,
      rev: check.rev,
      findings: Array.isArray(check.findings) ? check.findings.length : 0,
      counts: check.counts || {},
    }
  }

  function sessionDraftSummary(session) {
    const draft = session?.draft
    if (!isPlainObject(draft)) return null
    return {
      draftId: draft.draftId,
      baselineId: session.baselineId,
      name: draft.name,
      rev: draft.rev,
      createdAt: draft.createdAt,
      counts: draft.counts,
      changed: draft.changed,
      check: draft.check || null,
    }
  }

  function hydrateSessionDraft(doc, session) {
    const draft = session?.draft
    if (!isPlainObject(draft)) return null
    const baseline = doc?.worldbooks?.baselines?.[session.baselineId]
    const version = baseline?.versions?.find(item => item.rev === draft.rev)
    if (!version) return null
    let parsed
    try {
      parsed = draft.parsedDelta
        ? applyParsedDelta(version.parsed, draft.parsedDelta)
        : (isPlainObject(draft.parsed) ? cloneValue(draft.parsed) : null)
    } catch {
      return null
    }
    if (!parsed) return null
    return { ...cloneValue(draft), gameId: session.gameId, name: draft.name || baseline.name, parsed }
  }

  function invalidateWorldbookModelCaches() {
    for (const job of worldbookModelJobs.values()) {
      if (job.status === 'running') {
        job.invalidated = true
        job.status = 'failed'
        job.error = '世界书数据已变化，检查结果已失效'
        job.finishedAt = new Date().toISOString()
      }
    }
    for (const job of worldbookAgentJobs.values()) {
      if (job.status === 'running') {
        job.invalidated = true
        job.status = 'failed'
        job.error = '世界书数据已变化，检查并修复草稿已失效'
        job.finishedAt = new Date().toISOString()
      }
    }
    worldbookModelPlans.clear()
  }

  function invalidateBaselineSession(doc) {
    clearAgentSessionSlot(doc)
    invalidateWorldbookModelCaches()
  }

  function setWorldbookModelProgress(job, phase, done = 0, total = 0) {
    if (typeof job.onProgress === 'function') {
      job.onProgress(phase, done, total)
      return
    }
    const ranges = {
      preparing: [0, 2],
      candidate: [2, 30],
      directory: [30, 45],
      verify: [45, 70],
      scan: [70, 100],
      done: [100, 100],
    }
    const [start, end] = ranges[phase] || [0, 100]
    const fraction = total > 0 ? Math.max(0, Math.min(1, done / total)) : 1
    job.progress = { phase, percent: Math.min(100, Math.round(start + (end - start) * fraction)) }
  }

  function buildModelCheckDirectory(parsed) {
    const maps = {
      entity: new Map(),
      fact: new Map(),
      event: new Map(),
      preset: new Map(),
      latent: new Map(),
    }
    const entityCodeByKey = new Map()
    const lines = []
    const typeList = entity => {
      const values = Array.isArray(entity?.types) && entity.types.length ? entity.types : [entity?.entityType]
      return values.filter(Boolean).join('/')
    }
    for (const entity of parsed.entities || []) {
      const code = `E${maps.entity.size + 1}`
      maps.entity.set(code, entity.key)
      entityCodeByKey.set(entity.key, code)
      const parts = [code, entity.name || '', typeList(entity)]
      const aliases = Array.isArray(entity.aliases) ? entity.aliases.filter(Boolean) : []
      if (aliases.length) parts.push(aliases.join(','))
      lines.push(parts.join('|'))
    }
    const refCodes = refs => (Array.isArray(refs) ? refs : []).map(key => entityCodeByKey.get(key)).filter(Boolean).join(',')
    for (const fact of parsed.facts || []) {
      const code = `F${maps.fact.size + 1}`
      maps.fact.set(code, fact.id)
      const refs = refCodes(fact.entityRefs)
      const parts = [code, fact.category || 'fact', fact.title || '']
      if (refs) parts.push(refs)
      if (fact.validFrom || fact.validTo) parts.push(`${fact.validFrom || ''}~${fact.validTo || ''}`)
      lines.push(parts.join('|'))
    }
    for (const event of parsed.events || []) {
      const code = `V${maps.event.size + 1}`
      maps.event.set(code, event.id)
      const people = [
        ...(Array.isArray(event.participants) ? event.participants.map(item => item?.entityRef) : []),
        ...(event.placeRef ? [event.placeRef] : []),
      ]
      const refs = refCodes(people)
      const parts = [code, event.title || '']
      if (refs) parts.push(refs)
      lines.push(parts.join('|'))
    }
    for (const item of parsed.presetNodes || []) {
      const code = `P${maps.preset.size + 1}`
      maps.preset.set(code, item.id)
      lines.push([code, item.title || ''].join('|'))
    }
    for (const item of parsed.latentSettings || []) {
      const code = `L${maps.latent.size + 1}`
      maps.latent.set(code, item.id)
      lines.push([code, item.title || ''].join('|'))
    }
    return { lines, maps }
  }

  function sanitizeModelDirectoryClusters(rawClusters, maps) {
    const allowedKinds = new Set(['duplicate_entity', 'duplicate_record', 'related_records'])
    const pick = (codes, map) => [...new Set((Array.isArray(codes) ? codes : [])
      .map(code => map.get(String(code)))
      .filter(Boolean))]
    const clusters = []
    const seen = new Set()
    for (const raw of Array.isArray(rawClusters) ? rawClusters : []) {
      if (!isPlainObject(raw)) continue
      const kind = allowedKinds.has(raw.kind) ? raw.kind : 'related_records'
      const cluster = {
        kind,
        entityKeys: pick(raw.entityCodes, maps.entity),
        factIds: pick(raw.factCodes, maps.fact),
        eventIds: pick(raw.eventCodes, maps.event),
        presetIds: pick(raw.presetCodes, maps.preset),
        latentIds: pick(raw.latentCodes, maps.latent),
        reason: truncateModelText(raw.reason, 500),
      }
      const total = cluster.entityKeys.length + cluster.factIds.length + cluster.eventIds.length
        + cluster.presetIds.length + cluster.latentIds.length
      if (total < 2) continue
      if (kind === 'duplicate_entity' && cluster.entityKeys.length < 2) continue
      const signature = [
        kind,
        [...cluster.entityKeys].sort().join(','),
        [...cluster.factIds].sort().join(','),
        [...cluster.eventIds].sort().join(','),
        [...cluster.presetIds].sort().join(','),
        [...cluster.latentIds].sort().join(','),
      ].join('|').toLowerCase()
      if (seen.has(signature)) continue
      seen.add(signature)
      cluster.id = `cluster_${clusters.length + 1}`
      clusters.push(cluster)
    }
    return clusters.slice(0, MODEL_CHECK_MAX_CLUSTERS)
  }

  function buildModelCheckRecordMaps(parsed) {
    const rows = buildModelCheckSemanticRows(parsed, [])
    const ofKind = kind => new Map(rows.filter(item => item.kind === kind).map(item => [item.key ?? item.id, item]))
    return {
      entities: ofKind('entity'),
      facts: ofKind('fact'),
      events: ofKind('event'),
      presetNodes: ofKind('presetNode'),
      latentSettings: ofKind('latentSetting'),
    }
  }

  function buildModelCheckClusterPayload(cluster, recordMaps) {
    return {
      kind: cluster.kind,
      reason: cluster.reason,
      records: {
        entities: cluster.entityKeys.map(key => recordMaps.entities.get(key)).filter(Boolean),
        facts: cluster.factIds.map(id => recordMaps.facts.get(id)).filter(Boolean),
        events: cluster.eventIds.map(id => recordMaps.events.get(id)).filter(Boolean),
        presetNodes: cluster.presetIds.map(id => recordMaps.presetNodes.get(id)).filter(Boolean),
        latentSettings: cluster.latentIds.map(id => recordMaps.latentSettings.get(id)).filter(Boolean),
      },
    }
  }

  function buildModelCheckCandidates(quality) {
    const candidates = []
    for (const group of quality.sameNameEntities || []) {
      if (!group?.name) continue
      candidates.push({
        kind: 'same_name_entity',
        ref: group.name,
        items: (group.items || []).map(item => ({
          key: item.key,
          types: item.types,
          note: truncateModelText(item.note, 500),
          sources: (item.sources || []).slice(0, 12),
        })),
      })
    }
    for (const group of quality.sharedAliases || []) {
      if (!group?.alias) continue
      candidates.push({
        kind: 'shared_alias',
        ref: group.alias,
        entities: (group.entities || []).map(item => ({ key: item.key, name: item.name, types: item.types })),
      })
    }
    for (const fact of quality.characterProfileFacts || []) {
      candidates.push({
        kind: 'profile_fact',
        ref: fact.id,
        title: fact.title,
        text: truncateModelText(fact.text, 400),
        entityRefs: fact.entityRefs,
        currentCategory: fact.currentCategory,
      })
    }
    for (const [recordKind, list] of Object.entries(quality.duplicateGroups || {})) {
      for (const group of list) {
        candidates.push({
          kind: 'duplicate_record',
          ref: `${recordKind}:${group.title}`,
          recordKind,
          title: group.title,
          items: (group.items || []).slice(0, 12).map(item => ({
            id: item.id,
            title: item.title,
            category: item.category,
            occurredAt: item.occurredAt,
            trigger: item.trigger,
            timeAnchor: item.timeAnchor,
          })),
        })
      }
    }
    for (const [index, item] of (quality.unresolved || []).entries()) {
      candidates.push({
        kind: 'unresolved',
        ref: `unresolved:${index}`,
        text: truncateModelText(item?.text, 300),
        reason: truncateModelText(item?.reason, 200),
        sources: (item?.sources || []).slice(0, 8),
      })
    }
    return candidates
  }

  function modelCandidateDefaults(candidate) {
    if (candidate.kind === 'same_name_entity') {
      return { entityKeys: (candidate.items || []).map(item => item.key).filter(Boolean), recordIds: [] }
    }
    if (candidate.kind === 'shared_alias') {
      return { entityKeys: (candidate.entities || []).map(item => item.key).filter(Boolean), recordIds: [] }
    }
    if (candidate.kind === 'profile_fact') return { entityKeys: [], recordIds: candidate.ref ? [candidate.ref] : [] }
    if (candidate.kind === 'duplicate_record') {
      return { entityKeys: [], recordIds: (candidate.items || []).map(item => item.id).filter(Boolean) }
    }
    return { entityKeys: [], recordIds: [] }
  }

  function buildModelCheckSemanticRows(parsed, rules) {
    const typeList = entity => {
      const values = []
      for (const value of Array.isArray(entity?.types) ? entity.types : [entity?.entityType]) {
        if (value) values.push(String(value))
      }
      return [...new Set(values)]
    }
    const rows = []
    const add = (sortKey, item) => rows.push({ sortKey: lowerText(sortKey), item })
    for (const entity of parsed.entities || []) {
      add(entity.name, {
        kind: 'entity',
        key: entity.key,
        name: entity.name,
        types: typeList(entity),
        aliases: (entity.aliases || []).slice(0, 12),
        note: truncateModelText(entity.note, 400),
        uncertain: Boolean(entity.uncertain),
      })
    }
    for (const fact of parsed.facts || []) {
      add(fact.title, {
        kind: 'fact',
        id: fact.id,
        category: fact.category,
        title: fact.title,
        text: truncateModelText(fact.text, 600),
        entityRefs: (fact.entityRefs || []).slice(0, 12),
        relationType: fact.relationType || '',
        participants: (fact.participants || []).slice(0, 8),
        validFrom: fact.validFrom || '',
        validTo: fact.validTo || '',
        note: truncateModelText(fact.note, 200),
        uncertain: Boolean(fact.uncertain),
      })
    }
    for (const event of parsed.events || []) {
      add(event.title, {
        kind: 'event',
        id: event.id,
        title: event.title,
        occurredAt: event.occurredAt || '',
        text: truncateModelText(event.text, 500),
        placeRef: event.placeRef || '',
        participants: (event.participants || []).slice(0, 8),
        result: truncateModelText(event.result, 200),
        note: truncateModelText(event.note, 200),
        uncertain: Boolean(event.uncertain),
      })
    }
    for (const view of parsed.roleViews || []) {
      add(view.about, {
        kind: 'roleView',
        ownerRef: view.ownerRef,
        about: view.about,
        awareness: view.awareness,
        targetKind: view.targetKind || '',
        targetId: view.targetId || '',
        uncertain: Boolean(view.uncertain),
      })
    }
    for (const item of parsed.latentSettings || []) {
      add(item.title, {
        kind: 'latentSetting',
        id: item.id,
        title: item.title,
        text: truncateModelText(item.text, 400),
        condition: truncateModelText(item.condition, 200),
        entityRefs: (item.entityRefs || []).slice(0, 12),
        uncertain: Boolean(item.uncertain),
      })
    }
    for (const item of parsed.presetNodes || []) {
      add(item.title, {
        kind: 'presetNode',
        id: item.id,
        title: item.title,
        text: truncateModelText(item.text, 400),
        timeAnchor: item.timeAnchor || '',
        trigger: item.trigger || '',
        entityRefs: (item.entityRefs || []).slice(0, 12),
        dependsOn: (item.dependsOn || []).slice(0, 8),
        branch: item.branch || '',
        uncertain: Boolean(item.uncertain),
      })
    }
    for (const group of parsed.conditionGroups || []) {
      add(group.title, {
        kind: 'conditionGroup',
        id: group.id,
        title: group.title,
        sources: (group.sources || []).slice(0, 8),
        variables: (group.variables || []).slice(0, 16).map(variable => ({
          kind: variable.kind, path: variable.path, via: variable.via,
          dynamic: variable.dynamic === true, fallback: variable.fallback === true,
        })),
        activation: isPlainObject(group.activation) ? truncateModelText(JSON.stringify(group.activation), 300) : '',
        cases: (group.cases || []).slice(0, 12).map(branch => ({
          conditions: (branch.conditions || []).slice(0, 8).map(condition => ({
            op: condition.op || '',
            ...(condition.condition ? { condition: truncateModelText(condition.condition, 300) } : {}),
            ...(condition.header ? { header: truncateModelText(condition.header, 200) } : {}),
          })),
          text: truncateModelText(branch.text, 300),
          entityRefs: (branch.entityRefs || []).slice(0, 10),
        })),
        tables: (group.tables || []).slice(0, 6).map(table => ({
          name: table.name,
          rowCount: Array.isArray(table.rows) ? table.rows.length : null,
          rows: truncateModelText(JSON.stringify(table.rows ?? []), 300),
        })),
        dynamic: (group.dynamic || []).slice(0, 8).map(item => item.reason || '').filter(Boolean),
        uncertain: Boolean(group.uncertain),
      })
    }
    for (const rule of rules || []) {
      add(rule.title, {
        kind: 'rule',
        id: rule.id,
        title: rule.title,
        text: truncateModelText(rule.text, 500),
        trigger: truncateModelText(rule.trigger, 200),
      })
    }
    rows.sort((a, b) => a.sortKey.localeCompare(b.sortKey))
    return rows.map(row => row.item)
  }

  function sanitizeModelCheckFindings(rawList, parsed) {
    const allowedCategories = new Set(['contradiction', 'duplicate_entity', 'duplicate_record', 'type_error', 'profile_misclassification', 'relation_error', 'condition_error', 'other'])
    const allowedSeverities = new Set(['high', 'medium', 'low'])
    const allowedActions = new Set(['merge_entities', 'set_fact_categories', 'update_fact', 'merge_duplicate_records', 'update_condition_group', 'manual_review'])
    const entityKeys = new Set((parsed.entities || []).map(item => item.key).filter(Boolean))
    const factIds = new Set((parsed.facts || []).map(item => item.id).filter(Boolean))
    const eventIds = new Set((parsed.events || []).map(item => item.id).filter(Boolean))
    const conditionIds = new Set((parsed.conditionGroups || []).map(item => item.id).filter(Boolean))
    const strings = value => Array.isArray(value) ? value.map(String) : []
    const out = []
    const seen = new Set()
    for (const raw of Array.isArray(rawList) ? rawList : []) {
      if (!isPlainObject(raw)) continue
      const category = String(raw.category || '').trim()
      if (!allowedCategories.has(category)) continue
      const title = truncateModelText(raw.title, 200).trim()
      const description = truncateModelText(raw.description ?? raw.detail, 800).trim()
      if (!title && !description) continue
      const relatedEntityKeys = [...new Set(strings(raw.relatedEntityKeys).filter(key => entityKeys.has(key)))].slice(0, 20)
      const relatedFactIds = [...new Set(strings(raw.relatedFactIds).filter(id => factIds.has(id)))].slice(0, 20)
      const relatedEventIds = [...new Set(strings(raw.relatedEventIds).filter(id => eventIds.has(id)))].slice(0, 20)
      const relatedConditionGroupIds = [...new Set(strings(raw.relatedConditionGroupIds).filter(id => conditionIds.has(id)))].slice(0, 20)
      const dedupe = [category, title, description, relatedEntityKeys.join(','), relatedFactIds.join(','), relatedEventIds.join(','), relatedConditionGroupIds.join(',')].join('|').toLowerCase()
      if (seen.has(dedupe)) continue
      seen.add(dedupe)
      out.push({
        category,
        severity: allowedSeverities.has(raw.severity) ? raw.severity : 'medium',
        title: title || '模型检查问题',
        description,
        evidence: truncateModelText(raw.evidence, 1000),
        relatedEntityKeys,
        relatedFactIds,
        relatedEventIds,
        relatedConditionGroupIds,
        suggestedAction: allowedActions.has(raw.suggestedAction) ? raw.suggestedAction : 'manual_review',
      })
    }
    return out.slice(0, MODEL_CHECK_MAX_FINDINGS)
  }

  async function runWorldbookModelCheck(job, version, quality) {
    const parsed = version.parsed || {}
    const configuredConcurrency = await readWorldbookParseConcurrency()
    const concurrency = Math.max(1, Math.min(configuredConcurrency, MODEL_CHECK_MAX_CONCURRENCY))
    const callCheck = (system, user) => callJsonModelWithRetry({
      llm: getLlm(),
      tavern,
      gameId: job.gameId,
      sessionPrefix: WORLDBOOK_CHECK_MODEL_SESSION_PREFIX,
      system,
      user,
      temperature: 0.1,
    })
    const runPhase = async (phase, batches, worker) => {
      setWorldbookModelProgress(job, phase, 0, batches.length)
      let done = 0
      return mapWithConcurrency(batches, concurrency, async (batch, index) => {
        if (job.invalidated) throw codedError('REVISION_CONFLICT', '世界书数据已变化，检查结果已失效')
        if (job.cancelled) throw codedError('CANCELLED', '检查已取消')
        const result = await worker(batch, index)
        done += 1
        setWorldbookModelProgress(job, phase, done, batches.length)
        return result
      })
    }
    const candidates = buildModelCheckCandidates(quality)
    const candidateLookup = new Map(candidates.map(candidate => [`${candidate.kind}\u0000${lowerText(candidate.ref)}`, candidate]))
    const candidateBatches = chunkModelItems(candidates)
    queueLog(job.gameId, 'info', 'worldbook-model-check', `模型检查「${job.name}」v${job.rev} 候选检查：候选 ${candidates.length} 条，分 ${candidateBatches.length} 批（最多并发 ${concurrency}）`)
    const candidateResults = await runPhase('candidate', candidateBatches, batch => callCheck(
      WORLDBOOK_CHECK_MODEL_SYSTEM_PROMPT,
      buildWorldbookCandidateCheckPrompt(batch),
    ))
    const judgments = new Map()
    const rawFindings = []
    const allowedDecisions = {
      same_name_entity: new Set(['merge', 'keep', 'uncertain']),
      shared_alias: new Set(['merge', 'keep', 'uncertain']),
      profile_fact: new Set(['reclassify', 'keep', 'uncertain']),
      duplicate_record: new Set(['merge', 'keep', 'uncertain']),
      unresolved: new Set(['manual', 'keep', 'uncertain']),
    }
    const entityKeySet = new Set((parsed.entities || []).map(item => item.key).filter(Boolean))
    const recordIdSet = new Set([
      ...(parsed.facts || []).map(item => item.id),
      ...(parsed.events || []).map(item => item.id),
      ...(parsed.presetNodes || []).map(item => item.id),
    ].filter(Boolean))
    for (const raw of candidateResults) {
      if (Array.isArray(raw?.findings)) rawFindings.push(...raw.findings)
      for (const judgment of Array.isArray(raw?.judgments) ? raw.judgments : []) {
        if (!isPlainObject(judgment)) continue
        const kind = String(judgment.kind || '').trim()
        const ref = String(judgment.ref || '').trim()
        if (!kind || !ref) continue
        const candidate = candidateLookup.get(`${kind}\u0000${lowerText(ref)}`)
        if (!candidate) continue
        const allowed = allowedDecisions[kind]
        if (!allowed) continue
        const key = `${kind}\u0000${lowerText(candidate.ref)}`
        if (judgments.has(key)) continue
        const defaults = modelCandidateDefaults(candidate)
        const extraEntityKeys = (Array.isArray(judgment.entityKeys) ? judgment.entityKeys : []).filter(value => entityKeySet.has(String(value)))
        const extraRecordIds = (Array.isArray(judgment.recordIds) ? judgment.recordIds : []).filter(value => recordIdSet.has(String(value)))
        judgments.set(key, {
          kind,
          ref: candidate.ref,
          decision: allowed.has(judgment.decision) ? judgment.decision : 'uncertain',
          reason: truncateModelText(judgment.reason, 600),
          entityKeys: [...new Set([...defaults.entityKeys, ...extraEntityKeys])],
          recordIds: [...new Set([...defaults.recordIds, ...extraRecordIds])],
        })
      }
    }
    queueLog(job.gameId, 'info', 'worldbook-model-check', `模型检查「${job.name}」v${job.rev} 候选检查完成：${candidateBatches.length}/${candidateBatches.length} 批，有判断的候选 ${judgments.size}/${candidates.length} 条，问题线索 ${rawFindings.length} 条`)
    const directory = buildModelCheckDirectory(parsed)
    const directoryBatches = chunkModelLines(directory.lines, MODEL_CHECK_DIRECTORY_CHARS)
    const directoryResults = await runPhase('directory', directoryBatches, batch => callCheck(
      WORLDBOOK_DIRECTORY_MODEL_SYSTEM_PROMPT,
      buildWorldbookDirectoryPrompt(batch),
    ))
    const rawClusters = []
    for (const raw of directoryResults) {
      if (Array.isArray(raw?.clusters)) rawClusters.push(...raw.clusters)
    }
    const clusters = sanitizeModelDirectoryClusters(rawClusters, directory.maps)
    queueLog(job.gameId, 'info', 'worldbook-model-check', `模型检查「${job.name}」v${job.rev} 目录扫描完成：${directoryBatches.length} 批、${directory.lines.length} 条目录记录，跨批聚类 ${clusters.length} 组`)
    const recordMaps = buildModelCheckRecordMaps(parsed)
    const verifyPayloads = clusters.map(cluster => buildModelCheckClusterPayload(cluster, recordMaps))
    const verifyBatches = chunkModelItems(verifyPayloads, MODEL_CHECK_BATCH_CHARS)
    const verifyResults = await runPhase('verify', verifyBatches, batch => callCheck(
      WORLDBOOK_VERIFY_MODEL_SYSTEM_PROMPT,
      buildWorldbookClusterVerifyPrompt({ clusters: batch }),
    ))
    for (const raw of verifyResults) {
      if (Array.isArray(raw?.findings)) rawFindings.push(...raw.findings)
    }
    queueLog(job.gameId, 'info', 'worldbook-model-check', `模型检查「${job.name}」v${job.rev} 聚类核验完成：${verifyBatches.length} 批、${clusters.length} 组`)
    const semanticItems = buildModelCheckSemanticRows(parsed, version.rules || [])
    const semanticBatches = chunkModelItems(semanticItems)
    const semanticResults = await runPhase('scan', semanticBatches, (batch, index) => callCheck(
      WORLDBOOK_CHECK_MODEL_SYSTEM_PROMPT,
      buildWorldbookSemanticCheckPrompt(batch, index + 1, semanticBatches.length),
    ))
    for (const raw of semanticResults) {
      if (Array.isArray(raw?.findings)) rawFindings.push(...raw.findings)
    }
    queueLog(job.gameId, 'info', 'worldbook-model-check', `模型检查「${job.name}」v${job.rev} 语义扫描完成：${semanticBatches.length} 批、${semanticItems.length} 条记录`)
    const findings = sanitizeModelCheckFindings(rawFindings, parsed)
    setWorldbookModelProgress(job, 'done', 1, 1)
    return {
      id: job.baselineId,
      name: job.name,
      rev: job.rev,
      activeRev: job.activeRev,
      checkedAt: new Date().toISOString(),
      candidateJudgments: [...judgments.values()],
      findings,
      counts: { candidateJudgments: judgments.size, findings: findings.length, crossBatchClusters: clusters.length },
    }
  }

  async function worldbookModelCheckStart(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const doc = await readPluginDataDoc()
    const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
    if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新检查当前版本')
    for (const job of worldbookModelJobs.values()) {
      if (job.gameId === gameId && job.baselineId === id && job.rev === version.rev && job.status === 'running') {
        return { taskId: job.taskId, status: 'running', progress: job.progress }
      }
    }
    const taskId = `wbcheck_${randomUUID()}`
    const job = {
      taskId,
      gameId,
      baselineId: id,
      name: baseline.name,
      rev: version.rev,
      activeRev: baseline.activeRev,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: '',
      error: '',
      result: null,
      progress: { phase: 'preparing', percent: 0 },
      invalidated: false,
    }
    rememberWorldbookModelJob(job)
    setWorldbookModelProgress(job, 'preparing', 0, 1)
    const quality = analyzeWorldbookQuality({
      entries: version.book?.entries || [],
      parsed: version.parsed || {},
      rules: version.rules || [],
      report: version.report || {},
    })
    try {
      await recordLog(gameId, 'info', 'worldbook-model-check', `开始模型检查世界书「${baseline.name}」v${version.rev}`)
    } catch { /* 记录失败不影响任务启动 */ }
    const run = (async () => {
      try {
        const result = await runWorldbookModelCheck(job, version, quality)
        if (job.invalidated) throw codedError('REVISION_CONFLICT', '世界书数据已变化，检查结果已失效')
        job.result = result
        job.status = 'succeeded'
        job.finishedAt = new Date().toISOString()
        await updatePluginData(doc => {
          const currentBaseline = doc?.worldbooks?.baselines?.[id]
          if (!currentBaseline || currentBaseline.activeRev !== version.rev) {
            throw codedError('REVISION_CONFLICT', '世界书数据已变化，检查结果已失效')
          }
          writeSessionSlot(doc, gameId, id, version.rev, {
            draft: null,
            check: buildSessionCheck('model', result, { id, name: baseline.name, rev: version.rev }),
          })
          return doc
        })
        const highFindings = result.findings.filter(item => item?.severity === 'high').length
        await recordLog(gameId, 'info', 'worldbook-model-check', `模型检查世界书「${baseline.name}」v${version.rev} 完成：问题 ${result.findings.length} 条（高 ${highFindings}），候选判断 ${result.candidateJudgments.length} 条，跨批聚类 ${result.counts?.crossBatchClusters ?? 0} 组${worldbookLogElapsed(job.startedAt, job.finishedAt)}`)
      } catch (error) {
        if (!job.invalidated) {
          job.status = 'failed'
          job.error = errorMessage(error)
          job.finishedAt = new Date().toISOString()
          const phaseLabels = { preparing: '准备', candidate: '候选检查', directory: '目录扫描', verify: '聚类核验', scan: '语义扫描', done: '整理结果' }
          const progressPhase = job.progress?.phase || 'preparing'
          try { await recordLog(gameId, 'error', 'worldbook-model-check', `模型检查失败「${baseline.name}」v${version.rev}（阶段：${phaseLabels[progressPhase] || progressPhase}，进度 ${job.progress?.percent ?? 0}%）：${job.error}`) } catch { /* 记录失败不影响任务状态 */ }
        } else {
          try { await recordLog(gameId, 'warn', 'worldbook-model-check', `模型检查「${baseline.name}」v${version.rev} 已中止：世界书数据已变化，结果作废（进度 ${job.progress?.percent ?? 0}%）`) } catch { /* 记录失败不影响任务状态 */ }
        }
      }
    })()
    job.run = run
    run.catch(() => {})
    return { taskId, status: 'running', progress: job.progress }
  }

  async function worldbookModelCheckStatus(args) {
    const gameId = requireGameId(args?.gameId)
    const taskId = typeof args?.taskId === 'string' ? args.taskId : ''
    const job = worldbookModelJobs.get(taskId)
    if (!job || job.gameId !== gameId) throw codedError('NOT_FOUND', '模型检查任务不存在或已失效')
    const snapshot = {
      taskId: job.taskId,
      status: job.status,
      error: job.error || '',
      progress: job.progress || null,
    }
    if (job.status === 'succeeded') snapshot.result = job.result
    return pageOrValue(gameId, snapshot)
  }

  async function worldbookModelCheckCurrent(args) {
    const gameId = requireGameId(args?.gameId)
    let latest = null
    for (const job of worldbookModelJobs.values()) {
      if (job.gameId !== gameId || job.status !== 'running' || job.invalidated) continue
      if (!latest || String(job.startedAt || '') >= String(latest.startedAt || '')) latest = job
    }
    if (latest) {
      return {
        job: {
          taskId: latest.taskId,
          id: latest.baselineId,
          name: latest.name,
          rev: latest.rev,
          status: latest.status,
          progress: latest.progress || null,
          startedAt: latest.startedAt || '',
        },
        result: null,
      }
    }
    const doc = await readPluginDataDoc()
    const session = doc?.worldbookAgentSession
    if (!isPlainObject(session) || session.gameId !== gameId || !isPlainObject(session.check)) {
      return { job: null, result: null }
    }
    const result = session.check
    const baseline = doc?.worldbooks?.baselines?.[result.id]
    if (!baseline || baseline.activeRev !== result.rev) return { job: null, result: null }
    return { job: null, result: cloneValue(result) }
  }

  function buildModelRepairPayload(parsed, quality, check) {
    const entityKeys = new Set()
    const recordIds = new Set()
    const conditionGroupIds = new Set()
    for (const group of quality.sameNameEntities || []) {
      for (const item of group.items || []) if (item.key) entityKeys.add(item.key)
    }
    for (const group of quality.sharedAliases || []) {
      for (const item of group.entities || []) if (item.key) entityKeys.add(item.key)
    }
    for (const fact of quality.characterProfileFacts || []) if (fact.id) recordIds.add(fact.id)
    for (const issue of quality.conditionGroupIssues || []) {
      if (issue?.groupId) conditionGroupIds.add(issue.groupId)
    }
    for (const list of Object.values(quality.duplicateGroups || {})) {
      for (const group of list || []) {
        for (const item of group.items || []) if (item.id) recordIds.add(item.id)
      }
    }
    const judgments = Array.isArray(check?.candidateJudgments) ? check.candidateJudgments : []
    const findings = Array.isArray(check?.findings) ? check.findings : []
    for (const judgment of judgments) {
      for (const key of judgment.entityKeys || []) entityKeys.add(key)
      for (const id of judgment.recordIds || []) recordIds.add(id)
    }
    for (const finding of findings) {
      for (const key of finding.relatedEntityKeys || []) entityKeys.add(key)
      for (const id of finding.relatedFactIds || []) recordIds.add(id)
      for (const id of finding.relatedEventIds || []) recordIds.add(id)
      for (const id of finding.relatedConditionGroupIds || []) conditionGroupIds.add(id)
    }
    const compactTypes = entity => {
      const values = []
      for (const value of Array.isArray(entity?.types) ? entity.types : [entity?.entityType]) {
        if (value) values.push(String(value))
      }
      return [...new Set(values)]
    }
    const entities = (parsed.entities || [])
      .filter(entity => entityKeys.has(entity.key))
      .map(entity => ({
        key: entity.key,
        name: entity.name,
        types: compactTypes(entity),
        aliases: (entity.aliases || []).slice(0, 12),
        note: truncateModelText(entity.note, 600),
        sources: (entity.sources || []).slice(0, 12),
        uncertain: Boolean(entity.uncertain),
      }))
    const facts = (parsed.facts || [])
      .filter(fact => recordIds.has(fact.id))
      .map(fact => ({
        id: fact.id,
        category: fact.category,
        title: fact.title,
        text: truncateModelText(fact.text, 800),
        entityRefs: (fact.entityRefs || []).slice(0, 12),
        relationType: fact.relationType || '',
        participants: (fact.participants || []).slice(0, 8),
        validFrom: fact.validFrom || '',
        validTo: fact.validTo || '',
        note: truncateModelText(fact.note, 300),
        sources: (fact.sources || []).slice(0, 12),
        uncertain: Boolean(fact.uncertain),
      }))
    const events = (parsed.events || [])
      .filter(event => recordIds.has(event.id))
      .map(event => ({
        id: event.id,
        title: event.title,
        occurredAt: event.occurredAt || '',
        text: truncateModelText(event.text, 700),
        placeRef: event.placeRef || '',
        participants: (event.participants || []).slice(0, 8),
        result: truncateModelText(event.result, 300),
        note: truncateModelText(event.note, 300),
        sources: (event.sources || []).slice(0, 12),
        uncertain: Boolean(event.uncertain),
      }))
    const presetNodes = (parsed.presetNodes || [])
      .filter(item => recordIds.has(item.id))
      .map(item => ({
        id: item.id,
        title: item.title,
        text: truncateModelText(item.text, 600),
        timeAnchor: item.timeAnchor || '',
        trigger: item.trigger || '',
        entityRefs: (item.entityRefs || []).slice(0, 12),
        branch: item.branch || '',
        sources: (item.sources || []).slice(0, 12),
        uncertain: Boolean(item.uncertain),
      }))
    const conditionGroups = (parsed.conditionGroups || [])
      .filter(group => conditionGroupIds.has(group.id))
      .map(group => ({
        id: group.id,
        title: group.title,
        variables: (group.variables || []).slice(0, 12),
        cases: (group.cases || []).slice(0, 8).map(branch => ({
          conditions: (branch.conditions || []).slice(0, 6),
          text: truncateModelText(branch.text, 400),
          entityRefs: (branch.entityRefs || []).slice(0, 8),
        })),
        tables: (group.tables || []).slice(0, 4).map(table => ({
          name: table.name,
          rows: truncateModelText(JSON.stringify(table.rows ?? []), 400),
        })),
        dynamic: (group.dynamic || []).slice(0, 8),
        sources: (group.sources || []).slice(0, 12),
        uncertain: Boolean(group.uncertain),
      }))
    const qualitySummary = {
      missingEntries: (quality.missingEntries || []).slice(0, 20).map(item => ({ ref: item.ref, title: item.title, chars: item.chars })),
      unresolved: (quality.unresolved || []).slice(0, 20),
      characterProfileFacts: (quality.characterProfileFacts || []).map(fact => ({
        id: fact.id, title: fact.title, text: truncateModelText(fact.text, 400), entityRefs: fact.entityRefs, currentCategory: fact.currentCategory,
      })),
      sameNameEntities: (quality.sameNameEntities || []).map(group => ({
        name: group.name,
        count: group.count,
        items: (group.items || []).map(item => ({ key: item.key, types: item.types, note: truncateModelText(item.note, 400) })),
      })),
      sharedAliases: (quality.sharedAliases || []).map(group => ({
        alias: group.alias,
        entities: (group.entities || []).map(item => ({ key: item.key, name: item.name, types: item.types })),
      })),
      duplicateGroups: Object.fromEntries(Object.entries(quality.duplicateGroups || {}).map(([kind, list]) => [
        kind,
        (list || []).map(group => ({
          title: group.title,
          count: group.count,
          items: (group.items || []).map(item => ({ id: item.id, title: item.title, category: item.category, sources: item.sources })),
        })),
      ])),
      conditionGroupIssues: (quality.conditionGroupIssues || []).slice(0, 40),
    }
    return {
      mode: (judgments.length || findings.length) ? 'model_check_and_program' : 'program_check_only',
      instructions: (judgments.length || findings.length)
        ? '已有模型检查结果：优先依据 modelCheck.findings 和 modelCheck.candidateJudgments 提出修复，可用 quality 中的程序检查候选补充。'
        : '当前没有模型检查结果：请直接依据 quality 中的程序检查候选和 context 提出修复，不要因为 modelCheck 为空就返回空 items。同名跨类型实体只有在上下文表明指向同一对象时才合并。',
      programCandidateCounts: {
        sameNameEntityGroups: (quality.sameNameEntities || []).length,
        sharedAliasGroups: (quality.sharedAliases || []).length,
        profileFacts: (quality.characterProfileFacts || []).length,
        duplicateRecordGroups: Object.values(quality.duplicateGroups || {}).reduce((sum, list) => sum + (Array.isArray(list) ? list.length : 0), 0),
        conditionGroupIssues: (quality.conditionGroupIssues || []).length,
      },
      quality: qualitySummary,
      modelCheck: {
        candidateJudgments: judgments,
        findings,
      },
      context: { entities, facts, events, presetNodes, conditionGroups },
    }
  }

  function sanitizeModelRepairPlan(parsed, rawItems) {
    const items = []
    const fieldsAllowed = new Set(['title', 'text', 'note', 'validFrom', 'validTo', 'relationType', 'uncertain'])
    for (const raw of Array.isArray(rawItems) ? rawItems : []) {
      if (!isPlainObject(raw)) continue
      const type = normalizeModelRepairType(raw.type || raw.action || raw.operation || raw.repairType || raw.actionType)
      const title = truncateModelText(raw.title, 160).trim()
      const reason = truncateModelText(raw.reason, 600).trim()
      try {
        if (type === 'merge_entities') {
          const rawKeys = Array.isArray(raw.keys) ? raw.keys
            : Array.isArray(raw.entityKeys) ? raw.entityKeys
              : Array.isArray(raw.entities) ? raw.entities : []
          const keys = [...new Set(rawKeys.map(value => String(isPlainObject(value) ? (value.key ?? value.id ?? '') : (value ?? '')).trim()).filter(Boolean))]
          if (keys.length < 2) continue
          const rawPrimaryKey = raw.primaryKey ?? raw.primary ?? raw.keepKey
          const primaryKey = typeof rawPrimaryKey === 'string' && keys.includes(rawPrimaryKey) ? rawPrimaryKey : keys[0]
          const probe = mergeEntitiesByKeys(parsed, keys, primaryKey)
          const names = keys.map(key => (parsed.entities || []).find(entity => entity.key === key)?.name || key)
          items.push({
            id: `item_${items.length + 1}`,
            type,
            title: title || `合并实体：${names.join('、')}`,
            reason,
            keys,
            primaryKey: probe.merged.primaryKey,
          })
        } else if (type === 'set_fact_categories') {
          const changes = []
          let rawChanges = Array.isArray(raw.changes) ? raw.changes
            : Array.isArray(raw.updates) ? raw.updates
              : Array.isArray(raw.facts) ? raw.facts : []
          if (!rawChanges.length && (raw.id || raw.factId)) {
            rawChanges = [{ id: raw.id ?? raw.factId, category: raw.category ?? raw.to }]
          }
          for (const change of rawChanges) {
            const id = String(change?.id ?? change?.factId ?? change?.fact_id ?? '').trim()
            const category = normalizeFactCategory(change?.category ?? change?.to ?? change?.newCategory ?? change?.new_category)
            if (!id || !category) continue
            changes.push({ id, category })
          }
          if (!changes.length) continue
          const probe = setFactCategories(parsed, changes)
          if (!probe.changed.length) continue
          const effective = new Map(probe.changed.map(change => [change.id, change.to]))
          items.push({
            id: `item_${items.length + 1}`,
            type,
            title: title || `调整事实类别（${probe.changed.length} 条）`,
            reason,
            changes: changes.filter(change => effective.has(change.id)).map(change => ({ id: change.id, category: effective.get(change.id) })),
          })
        } else if (type === 'update_fact') {
          const changes = []
          let topLevel = false
          let rawChanges = Array.isArray(raw.changes) ? raw.changes
            : Array.isArray(raw.updates) ? raw.updates
              : Array.isArray(raw.facts) ? raw.facts : []
          if (!rawChanges.length && (raw.id || raw.factId)) {
            topLevel = true
            rawChanges = [raw]
          }
          for (const change of rawChanges) {
            const id = String(change?.id ?? change?.factId ?? change?.fact_id ?? '').trim()
            let fields = isPlainObject(change?.fields) ? change.fields
              : isPlainObject(change?.updates) ? change.updates : null
            if (!fields) {
              const picked = {}
              for (const key of fieldsAllowed) {
                // 顶层 title 是修复项标题，不能误当成事实标题。
                if (topLevel && key === 'title') continue
                if (Object.prototype.hasOwnProperty.call(change || {}, key)) picked[key] = change[key]
              }
              if (Object.keys(picked).length) fields = picked
            }
            if (!id || !fields) continue
            const filtered = {}
            for (const key of Object.keys(fields)) if (fieldsAllowed.has(key)) filtered[key] = fields[key]
            if (!Object.keys(filtered).length) continue
            changes.push({ id, fields: filtered })
          }
          if (!changes.length) continue
          const probe = updateFactFields(parsed, changes)
          if (!probe.changed.length) continue
          items.push({
            id: `item_${items.length + 1}`,
            type,
            title: title || `订正事实（${probe.changed.length} 条）`,
            reason,
            changes,
          })
        } else if (type === 'merge_duplicate_records') {
          const rawKind = String(raw.kind ?? raw.recordKind ?? raw.recordType ?? raw.record_type ?? '').trim()
          const kind = ({
            fact: 'fact', facts: 'fact',
            event: 'event', events: 'event',
            presetnode: 'presetNode', preset: 'presetNode', presets: 'presetNode',
          })[rawKind.toLowerCase()] || rawKind
          const rawIds = Array.isArray(raw.ids) ? raw.ids
            : Array.isArray(raw.recordIds) ? raw.recordIds
              : Array.isArray(raw.record_ids) ? raw.record_ids
                : Array.isArray(raw.records) ? raw.records : []
          const ids = [...new Set(rawIds.map(value => String(isPlainObject(value) ? (value.id ?? value.key ?? '') : (value ?? '')).trim()).filter(Boolean))]
          if (!['fact', 'event', 'presetNode'].includes(kind) || ids.length < 2) continue
          const rawPrimaryId = raw.primaryId ?? raw.primary ?? raw.keepId
          const primaryId = typeof rawPrimaryId === 'string' && ids.includes(rawPrimaryId) ? rawPrimaryId : ids[0]
          const probe = mergeDuplicateRecordGroup(parsed, kind, ids, primaryId)
          items.push({
            id: `item_${items.length + 1}`,
            type,
            title: title || `合并重复记录：${probe.merged.title}`,
            reason,
            kind,
            ids,
            primaryId: probe.merged.keeperId,
          })
        } else if (type === 'update_condition_group') {
          const changes = []
          let topLevel = false
          let rawChanges = Array.isArray(raw.changes) ? raw.changes
            : Array.isArray(raw.updates) ? raw.updates : []
          if (!rawChanges.length && (raw.id || raw.conditionGroupId)) {
            topLevel = true
            rawChanges = [raw]
          }
          for (const change of rawChanges) {
            const id = String(change?.id ?? change?.conditionGroupId ?? change?.group_id ?? '').trim()
            let fields = isPlainObject(change?.fields) ? change.fields
              : isPlainObject(change?.updates) ? change.updates : null
            if (!fields) {
              const picked = {}
              for (const key of ['title', 'uncertain']) {
                // 顶层 title 是修复项标题，不能误当成条件组标题。
                if (topLevel && key === 'title') continue
                if (Object.prototype.hasOwnProperty.call(change || {}, key)) picked[key] = change[key]
              }
              if (Object.keys(picked).length) fields = picked
            }
            if (!id || !fields) continue
            const filtered = {}
            for (const key of ['title', 'uncertain']) {
              if (Object.prototype.hasOwnProperty.call(fields, key)) filtered[key] = fields[key]
            }
            if (!Object.keys(filtered).length) continue
            changes.push({ id, fields: filtered })
          }
          if (!changes.length) continue
          const probe = updateConditionGroupFields(parsed, changes)
          if (!probe.changed.length) continue
          items.push({
            id: `item_${items.length + 1}`,
            type,
            title: title || `订正条件变体组（${probe.changed.length} 条）`,
            reason,
            changes: probe.changed,
          })
        }
      } catch {
        // 模型给出的无效修复项不进入预览。
      }
    }
    return items
  }

  async function worldbookModelRepairPlan(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const doc = await readPluginDataDoc()
    const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
    if (version.rev !== baseline.activeRev) throw codedError('INVALID_ARGUMENT', '只能对当前版本生成模型修复预览')
    const cached = sessionOf(doc, gameId, id, version.rev)?.check || null
    const quality = analyzeWorldbookQuality({
      entries: version.book?.entries || [],
      parsed: version.parsed || {},
      rules: version.rules || [],
      report: version.report || {},
    })
    const payload = buildModelRepairPayload(version.parsed || {}, quality, cached)
    const programCandidates = payload.programCandidateCounts
    queueLog(
      gameId,
      'info',
      'worldbook-model-repair',
      `开始生成世界书「${baseline.name}」v${version.rev} 模型修复预览：${cached ? `参考已有模型检查（判断 ${cached.candidateJudgments?.length ?? 0} 条、问题 ${cached.findings?.length ?? 0} 条）` : '无模型检查结果，按程序检查候选生成'}；程序候选：同名实体 ${programCandidates.sameNameEntityGroups} 组、共享别名 ${programCandidates.sharedAliasGroups} 组、人物档案事实 ${programCandidates.profileFacts} 条、重复记录 ${programCandidates.duplicateRecordGroups} 组、条件组 ${programCandidates.conditionGroupIssues} 个`,
    )
    const raw = await callJsonModelWithRetry({
      llm: getLlm(),
      tavern,
      gameId,
      sessionPrefix: WORLDBOOK_REPAIR_MODEL_SESSION_PREFIX,
      system: WORLDBOOK_REPAIR_MODEL_SYSTEM_PROMPT,
      user: buildWorldbookRepairPrompt(payload),
      temperature: 0.2,
    })
    const rawItems = extractModelRepairItems(raw)
    const items = sanitizeModelRepairPlan(version.parsed || {}, rawItems)
    if (!items.length) {
      const shape = {
        topKeys: isPlainObject(raw) ? Object.keys(raw).slice(0, 10) : [],
        rawItems: rawItems.length,
        sample: rawItems.slice(0, 3).map(item => (isPlainObject(item)
          ? { type: item.type || item.action || '', keys: Object.keys(item).slice(0, 8) }
          : typeof item)),
      }
      await recordLog(gameId, 'error', 'worldbook-model-repair', `模型修复预览未生成「${baseline.name}」v${version.rev}：模型返回 ${rawItems.length} 项，均未通过校验；返回概览 ${JSON.stringify(shape)}`)
      throw codedError('MODEL_OUTPUT_INVALID', rawItems.length ? '模型返回了修复项，但均未通过校验' : '模型没有给出可用的修复项')
    }
    const planId = `wbrepair_${randomUUID()}`
    const plan = {
      planId,
      gameId,
      baselineId: id,
      name: baseline.name,
      rev: version.rev,
      createdAt: new Date().toISOString(),
      items,
    }
    rememberWorldbookModelPlan(plan)
    await recordLog(gameId, 'info', 'worldbook-model-repair', `生成世界书「${baseline.name}」v${version.rev} 模型修复预览：${items.length} 项（模型返回 ${rawItems.length} 项，校验通过 ${items.length} 项），待确认`)
    return { planId, id: baseline.id, name: baseline.name, rev: version.rev, items }
  }

  async function worldbookModelRepairApply(args) {
    const gameId = requireGameId(args?.gameId)
    const planId = typeof args?.planId === 'string' ? args.planId : ''
    const plan = worldbookModelPlans.get(planId)
    if (!plan || plan.gameId !== gameId) throw codedError('NOT_FOUND', '模型修复预览不存在或已失效')
    const selectedIds = [...new Set((Array.isArray(args?.itemIds) ? args.itemIds : []).map(String))]
    const editedItems = Array.isArray(args?.items) ? args.items : null
    if (editedItems) {
      if (!editedItems.length) throw codedError('INVALID_ARGUMENT', '请至少选择一项修复')
    } else {
      if (!selectedIds.length) throw codedError('INVALID_ARGUMENT', '请至少选择一项修复')
      if (plan.items.filter(item => selectedIds.includes(item.id)).length !== selectedIds.length) {
        throw codedError('INVALID_ARGUMENT', '修复项不存在或已失效')
      }
    }
    let applied = 0
    let saved = null
    let selected = []
    await updatePluginData(doc => {
      const { version } = findWorldbookBaselineVersion(doc, plan.baselineId, plan.rev)
      if (version.rev !== plan.rev || !doc.worldbooks.baselines?.[plan.baselineId]) {
        throw codedError('NOT_FOUND', '要修复的世界书版本不存在')
      }
      const baseline = doc.worldbooks.baselines[plan.baselineId]
      if (baseline.activeRev !== plan.rev) throw codedError('REVISION_CONFLICT', '当前版本已变化，请重新生成修复预览')
      if (editedItems) {
        const sanitized = sanitizeModelRepairPlan(version.parsed || {}, editedItems)
        if (sanitized.length !== editedItems.length) {
          throw codedError('INVALID_ARGUMENT', '部分修复项未通过校验，请检查修复内容')
        }
        selected = sanitized
      } else {
        selected = plan.items.filter(item => selectedIds.includes(item.id))
      }
      let parsed = cloneValue(version.parsed || {})
      let count = 0
      for (const item of selected) {
        try {
          if (item.type === 'merge_entities') {
            parsed = mergeEntitiesByKeys(parsed, item.keys, item.primaryKey).parsed
          } else if (item.type === 'set_fact_categories') {
            const result = setFactCategories(parsed, item.changes)
            if (!result.changed.length) throw new Error('没有产生变化')
            parsed = result.parsed
          } else if (item.type === 'update_fact') {
            const result = updateFactFields(parsed, item.changes)
            if (!result.changed.length) throw new Error('没有产生变化')
            parsed = result.parsed
          } else if (item.type === 'merge_duplicate_records') {
            parsed = mergeDuplicateRecordGroup(parsed, item.kind, item.ids, item.primaryId).parsed
          } else if (item.type === 'update_condition_group') {
            const result = updateConditionGroupFields(parsed, item.changes)
            if (!result.changed.length) throw new Error('没有产生变化')
            parsed = result.parsed
          } else {
            throw new Error('不支持的修复类型')
          }
          count += 1
        } catch (error) {
          throw codedError('INVALID_ARGUMENT', `修复项「${item.title}」无法应用：${errorMessage(error)}`)
        }
      }
      const report = buildReportFromParsed(parsed, version.report?.unresolved || [])
      invalidateBaselineSession(doc)
      saved = addWorldbookVersion(doc.worldbooks, {
        source: cloneValue(version.book.source),
        name: baseline.name,
        book: cloneValue(version.book),
        parsed,
        report,
        rules: cloneValue(version.rules || []),
        at: new Date().toISOString(),
      })
      applied = count
      return doc
    })
    worldbookModelPlans.delete(planId)
    await recordLog(gameId, 'info', 'worldbook-model-repair', `应用世界书「${saved.baseline.name}」模型修复：所选 ${selected.length} 项，应用 ${applied} 项，版本 v${saved.version.rev}（实体 ${saved.version.report?.counts?.entities ?? 0}，事实 ${saved.version.report?.counts?.facts ?? 0}，事件 ${saved.version.report?.counts?.events ?? 0}，未解析 ${saved.version.report?.unresolved?.length ?? 0}）`)
    return { id: plan.baselineId, name: saved.baseline.name, rev: saved.version.rev, applied, counts: saved.version.report?.counts }
  }

  const WORLDBOOK_AGENT_DECISION_STATUSES = new Set(['fixed', 'ignored', 'resolved', 'falsePositive', 'deferred', 'open'])
  const WORLDBOOK_AGENT_ACTION_TYPES = new Set(['edit', 'merge_entities', 'reclassify_profiles', 'merge_duplicate_records', 'link_role_views'])

  function rememberWorldbookAgentJob(job) {
    while (worldbookAgentJobs.size >= MAX_WORLDBOOK_AGENT_JOBS) {
      const oldestFinished = [...worldbookAgentJobs.entries()].find(([, item]) => item.status !== 'running')
      if (!oldestFinished) break
      worldbookAgentJobs.delete(oldestFinished[0])
    }
    worldbookAgentJobs.set(job.taskId, job)
  }

  function setWorldbookAgentProgress(job, phase, percent, message, details = {}) {
    const next = {
      ...details,
      phase,
      percent: Math.max(0, Math.min(100, Math.round(Number(percent) || 0))),
      message: truncateModelText(String(message ?? ''), 240),
    }
    job.progress = next
    if (typeof job.onProgress === 'function') {
      try { job.onProgress(next) } catch { /* 进度回调失败不影响任务 */ }
    }
  }

  function worldbookAgentDraftView(draft) {
    return {
      draftId: draft.draftId,
      baselineId: draft.baselineId,
      name: draft.name,
      rev: draft.rev,
      createdAt: draft.createdAt,
      counts: draft.counts,
      conclusions: draft.conclusions,
      actions: draft.actions,
      diff: draft.diff,
      changed: draft.changed,
      check: draft.check || null,
    }
  }

  function worldbookAgentFindingKey(finding) {
    if (!isPlainObject(finding)) return ''
    const parts = [
      String(finding.category || ''),
      [...(Array.isArray(finding.relatedEntityKeys) ? finding.relatedEntityKeys : [])].map(String).sort().join(','),
      [...(Array.isArray(finding.relatedFactIds) ? finding.relatedFactIds : [])].map(String).sort().join(','),
      [...(Array.isArray(finding.relatedEventIds) ? finding.relatedEventIds : [])].map(String).sort().join(','),
      [...(Array.isArray(finding.relatedConditionGroupIds) ? finding.relatedConditionGroupIds : [])].map(String).sort().join(','),
    ]
    return parts.join('|')
  }

  function applyWorldbookAgentAction(draft, action, entries) {
    const type = String(action?.type || '').trim()
    if (!WORLDBOOK_AGENT_ACTION_TYPES.has(type)) throw codedError('INVALID_ARGUMENT', `不支持的修复动作：${type || '（空）'}`)
    if (type === 'edit') {
      const operations = Array.isArray(action.operations) ? action.operations.slice(0, 40) : []
      if (!operations.length) throw codedError('INVALID_ARGUMENT', '编辑动作缺少 operations')
      const result = applyWorldbookEditOperations({ parsed: draft.parsed, rules: draft.rules, entries, operations })
      if (!result.changed.length) throw codedError('INVALID_ARGUMENT', '编辑动作没有产生变化')
      draft.parsed = result.parsed
      draft.rules = result.rules
      return { changed: result.changed.length, summary: `编辑记录 ${result.changed.length} 项` }
    }
    if (type === 'merge_entities') {
      const keys = Array.isArray(action.keys) ? action.keys.map(String).slice(0, 12) : []
      if (keys.length < 2) throw codedError('INVALID_ARGUMENT', '合并实体至少需要两个实体键')
      const result = mergeEntitiesByKeys(draft.parsed, keys, String(action.primaryKey || ''))
      if (!result.changed?.length) throw codedError('INVALID_ARGUMENT', '合并实体没有产生变化')
      draft.parsed = result.parsed
      return { changed: result.changed.length, summary: `合并实体 ${result.changed.length} 组` }
    }
    if (type === 'reclassify_profiles') {
      const factIds = Array.isArray(action.factIds) ? action.factIds.map(String).slice(0, 120) : []
      if (!factIds.length) throw codedError('INVALID_ARGUMENT', '归入人物档案需要事实 id')
      const result = reclassifyCharacterProfileFacts(draft.parsed, factIds)
      if (!result.changed.length) throw codedError('INVALID_ARGUMENT', '没有可归入人物档案的信息')
      draft.parsed = result.parsed
      return { changed: result.changed.length, summary: `归入人物档案 ${result.changed.length} 条` }
    }
    if (type === 'merge_duplicate_records') {
      const kind = String(action.kind || '').trim()
      const ids = Array.isArray(action.ids) ? action.ids.map(String).slice(0, 20) : []
      if (!['fact', 'event', 'presetNode'].includes(kind) || ids.length < 2) {
        throw codedError('INVALID_ARGUMENT', '合并重复记录的参数无效')
      }
      const result = mergeDuplicateRecordGroup(draft.parsed, kind, ids, String(action.primaryId || ''))
      draft.parsed = result.parsed
      return { changed: 1, summary: `合并重复${kind === 'fact' ? '事实' : kind === 'event' ? '事件' : '预设节点'} 1 组` }
    }
    const links = Array.isArray(action.links) ? action.links.slice(0, 120) : []
    if (!links.length) throw codedError('INVALID_ARGUMENT', '链接角色视角需要 links')
    const result = relinkRoleViews(draft.parsed, links)
    if (!result.changed.length) throw codedError('INVALID_ARGUMENT', '角色视角链接没有变化')
    draft.parsed = result.parsed
    return { changed: result.changed.length, summary: `调整角色视角 ${result.changed.length} 条` }
  }

  async function runWorldbookAgentRepair(job, version, initialQuality, check) {
    const entries = Array.isArray(version.book?.entries) ? version.book.entries : []
    const baseParsed = cloneValue(version.parsed || {})
    const baseRules = cloneValue(version.rules || [])
    const baseReviews = isPlainObject(version.reviews) ? cloneValue(version.reviews) : {}
    const baseUnresolved = Array.isArray(version.report?.unresolved) ? cloneValue(version.report.unresolved) : []
    const draft = {
      parsed: cloneValue(baseParsed),
      rules: cloneValue(baseRules),
      findings: Array.isArray(check?.findings) ? cloneValue(check.findings) : [],
    }
    const qualityFor = parsed => analyzeWorldbookQuality({
      entries, parsed, rules: draft.rules, report: buildReportFromParsed(parsed, baseUnresolved),
    })
    const issuesFor = (quality, reviews) => buildWorldbookIssues({
      parsed: draft.parsed, quality, modelCheck: { findings: draft.findings }, reviews,
    })
    const initialIssues = issuesFor(qualityFor(draft.parsed), baseReviews)
    const initialOpen = initialIssues.filter(issue => (issue.disposition?.status || 'open') === 'open')
    const initialOpenIds = new Set(initialOpen.map(issue => issue.id))
    const decisions = new Map()
    const attempted = new Map()
    const actionLogs = []
    let lastModelError = null
    let batchCount = 0
    let successfulBatches = 0
    let processed = 0
    const processedIds = new Set()
    const estimatedBatches = Math.max(1, Math.ceil(initialOpen.length / 8))
    const repairPercent = done => 50 + Math.min(45, Math.round(45 * done / Math.max(initialOpen.length, 1)))
    const repairDetails = extra => ({
      stage: 'repair',
      issuesTotal: initialOpen.length,
      issuesProcessed: processed,
      batchesEstimated: Math.max(estimatedBatches, batchCount),
      actions: actionLogs.length,
      failedActions: actionLogs.filter(log => !log.ok).length,
      ...extra,
    })
    setWorldbookAgentProgress(
      job, 'repair', 50,
      `修复：准备处理 ${initialOpen.length} 条问题（预计约 ${estimatedBatches} 批）`,
      repairDetails({ batch: 0, issuesRemaining: initialOpen.length }),
    )

    while (batchCount < MAX_WORLDBOOK_AGENT_BATCHES) {
      if (job.cancelled) throw codedError('CANCELLED', '检查并修复已取消')
      if (job.invalidated) throw codedError('REVISION_CONFLICT', '世界书数据已变化，草稿已失效')
      const currentQuality = qualityFor(draft.parsed)
      const currentIssues = issuesFor(currentQuality, baseReviews)
      const candidates = currentIssues.filter(issue => {
        if ((issue.disposition?.status || 'open') !== 'open') return false
        const decision = decisions.get(issue.id)
        if (decision && decision.status !== 'fixed' && decision.status !== 'open') return false
        return (attempted.get(issue.id) || 0) < 2
      })
      if (!candidates.length) break
      const batch = chunkWorldbookAgentIssues(candidates, draft.parsed, entries)[0]
      if (!batch?.length) break
      batchCount += 1
      for (const issue of batch) attempted.set(issue.id, (attempted.get(issue.id) || 0) + 1)
      setWorldbookAgentProgress(
        job, 'repair', repairPercent(processed),
        `修复：第 ${batchCount} 批正在处理 ${batch.length} 条问题 · 已完成 ${processed}/${initialOpen.length} 条 · 待处理约 ${Math.max(0, candidates.length - batch.length)} 条`,
        repairDetails({ batch: batchCount, issuesRemaining: Math.max(0, candidates.length - batch.length) }),
      )
      try {
        const raw = await callJsonModelWithRetry({
          llm: getLlm(),
          tavern,
          gameId: job.gameId,
          sessionPrefix: WORLDBOOK_AGENT_MODEL_SESSION_PREFIX,
          system: WORLDBOOK_AGENT_REPAIR_SYSTEM_PROMPT,
          user: buildWorldbookAgentRepairPrompt(buildWorldbookAgentBatchPayload({
            parsed: draft.parsed,
            rules: draft.rules,
            issues: batch,
            entries,
            batchIndex: batchCount - 1,
            batchCount: Math.max(estimatedBatches, batchCount),
          })),
          temperature: 0.2,
        })
        if (job.cancelled) throw codedError('CANCELLED', '检查并修复已取消')
        if (job.invalidated) throw codedError('REVISION_CONFLICT', '世界书数据已变化，草稿已失效')
        if (!isPlainObject(raw)) throw codedError('MODEL_OUTPUT_INVALID', 'Agent 没有返回 JSON 对象')
        const allowedIds = new Set(batch.map(issue => issue.id))
        const rawDecisions = Array.isArray(raw.decisions) ? raw.decisions.slice(0, 100) : []
        for (const rawDecision of rawDecisions) {
          if (!isPlainObject(rawDecision)) continue
          const issueId = String(rawDecision.issueId || '').trim()
          const status = String(rawDecision.status || '').trim()
          if (!allowedIds.has(issueId) || !WORLDBOOK_AGENT_DECISION_STATUSES.has(status)) continue
          decisions.set(issueId, { status, note: truncateModelText(String(rawDecision.note || ''), 800) })
        }
        const rawActions = Array.isArray(raw.actions) ? raw.actions.slice(0, 30) : []
        const actionLogStart = actionLogs.length
        for (const rawAction of rawActions) {
          if (!isPlainObject(rawAction)) continue
          const type = String(rawAction.type || '').trim()
          const reason = truncateModelText(String(rawAction.reason || ''), 500)
          const issueIds = (Array.isArray(rawAction.issueIds) ? rawAction.issueIds : []).map(String).filter(Boolean).slice(0, 30)
          try {
            const result = applyWorldbookAgentAction(draft, rawAction, entries)
            actionLogs.push({ type, reason, issueIds, ok: true, changed: result.changed, summary: result.summary })
          } catch (failure) {
            const entry = { type, reason, issueIds, ok: false, error: errorMessage(failure) }
            actionLogs.push(entry)
            queueLog(job.gameId, 'warn', 'worldbook-agent', `Agent 动作未应用（${type || '未知'}）：${entry.error}`)
          }
        }
        const rawFindings = Array.isArray(raw.findings) ? raw.findings.slice(0, 20) : []
        if (rawFindings.length) {
          const sanitized = sanitizeModelCheckFindings(rawFindings, draft.parsed)
          for (const finding of sanitized) {
            const key = worldbookAgentFindingKey(finding)
            if (draft.findings.some(item => worldbookAgentFindingKey(item) === key)) continue
            draft.findings.push(finding)
          }
        }
        const successfulIssueIds = new Set()
        for (const log of actionLogs.slice(actionLogStart)) {
          if (!log.ok) continue
          for (const id of log.issueIds || []) successfulIssueIds.add(id)
        }
        const fixedModelIssueIds = new Set(batch
          .filter(issue => issue.source === 'model'
            && decisions.get(issue.id)?.status === 'fixed'
            && successfulIssueIds.has(issue.id))
          .map(issue => issue.id))
        if (fixedModelIssueIds.size) {
          const validFindings = []
          draft.findings.forEach((finding, index) => {
            if (isPlainObject(finding)) validFindings.push({ finding, index })
          })
          const modelIssues = buildWorldbookIssues({
            parsed: draft.parsed, quality: {}, modelCheck: { findings: draft.findings }, reviews: {},
          }).filter(issue => issue.source === 'model')
          const dropIndexes = new Set()
          modelIssues.forEach((issue, index) => {
            if (fixedModelIssueIds.has(issue.id) && validFindings[index]) dropIndexes.add(validFindings[index].index)
          })
          if (dropIndexes.size) {
            draft.findings = draft.findings.filter((_, index) => !dropIndexes.has(index))
          }
        }
        successfulBatches += 1
        lastModelError = null
        for (const issue of batch) processedIds.add(issue.id)
        processed = Math.min(initialOpen.length, processedIds.size)
        setWorldbookAgentProgress(
          job, 'repair', repairPercent(processed),
          `修复：第 ${batchCount} 批完成 · 已处理 ${processed}/${initialOpen.length} 条 · 动作 ${actionLogs.length}（失败 ${actionLogs.filter(log => !log.ok).length}）`,
          repairDetails({
            batch: batchCount,
            issuesRemaining: Math.max(0, candidates.length - batch.length),
          }),
        )
        queueLog(job.gameId, 'debug', 'worldbook-agent', `Agent 批次 ${batchCount} 处理 ${batch.length} 条问题：动作 ${rawActions.length} 个，结论 ${rawDecisions.length} 条`)
      } catch (failure) {
        if (failure?.code === 'CANCELLED' || job.cancelled) throw codedError('CANCELLED', '检查并修复已取消')
        if (job.invalidated || failure?.code === 'REVISION_CONFLICT') throw codedError('REVISION_CONFLICT', '世界书数据已变化，草稿已失效')
        lastModelError = failure
        setWorldbookAgentProgress(
          job, 'repair', repairPercent(processed),
          `修复：第 ${batchCount} 批调用失败 · 已处理 ${processed}/${initialOpen.length} 条 · 将按剩余问题继续`,
          repairDetails({
            batch: batchCount,
            issuesRemaining: Math.max(0, candidates.length - batch.length),
            lastBatchFailed: true,
          }),
        )
        queueLog(job.gameId, 'error', 'worldbook-agent', `Agent 批次 ${batchCount} 调用失败：${errorMessage(failure)}`)
      }
    }
    if (successfulBatches === 0 && batchCount > 0) throw lastModelError || codedError('MODEL_OUTPUT_INVALID', 'Agent 没有成功处理任何问题批次')
    if (batchCount >= MAX_WORLDBOOK_AGENT_BATCHES) {
      queueLog(job.gameId, 'warn', 'worldbook-agent', `Agent 达到批次上限 ${MAX_WORLDBOOK_AGENT_BATCHES}，未处理完的问题保留为待人工`)
    }
    setWorldbookAgentProgress(job, 'verify', 96, '复核：重新检查草稿并整理结论', {
      stage: 'verify',
      batches: batchCount,
      issuesTotal: initialOpen.length,
      issuesProcessed: processed,
      actions: actionLogs.length,
      failedActions: actionLogs.filter(log => !log.ok).length,
    })
    const finalQuality = qualityFor(draft.parsed)
    const finalIssues = issuesFor(finalQuality, {})
    const finalById = new Map(finalIssues.map(issue => [issue.id, issue]))
    const softIssueKey = issue => [issue?.source || '', issue?.category || '', issue?.title || ''].join('|')
    const finalBySoftKey = new Map()
    for (const issue of finalIssues) {
      const key = softIssueKey(issue)
      if (!finalBySoftKey.has(key)) finalBySoftKey.set(key, [])
      finalBySoftKey.get(key).push(issue)
    }
    const usedFinalIds = new Set()
    const actionNotesByIssue = new Map()
    const failedNotesByIssue = new Map()
    for (const log of actionLogs) {
      for (const id of log.issueIds || []) {
        if (log.ok) {
          if (!actionNotesByIssue.has(id)) actionNotesByIssue.set(id, [])
          actionNotesByIssue.get(id).push(log.reason || log.summary || '已修改数据')
        } else {
          if (!failedNotesByIssue.has(id)) failedNotesByIssue.set(id, [])
          failedNotesByIssue.get(id).push(log.error || '动作未应用')
        }
      }
    }
    const conclusionById = new Map()
    const addConclusion = (issue, status, note) => {
      conclusionById.set(issue.id, {
        issueId: issue.id,
        source: issue.source,
        category: issue.category,
        kind: issue.kind,
        title: issue.title,
        description: issue.description,
        evidence: issue.evidence,
        targets: cloneValue(issue.targets || []),
        status,
        note: truncateModelText(String(note || ''), 1000),
      })
    }
    const noteWithFailures = (note, issueId) => {
      const failures = failedNotesByIssue.get(issueId)
      if (!failures?.length) return note
      return `${note || ''}${note ? '；' : ''}部分修复动作失败：${failures.join('；')}`
    }
    for (const issue of initialOpen) {
      let finalIssue = finalById.get(issue.id)
      if (!finalIssue) {
        finalIssue = (finalBySoftKey.get(softIssueKey(issue)) || []).find(item => !usedFinalIds.has(item.id)) || null
      }
      if (finalIssue) usedFinalIds.add(finalIssue.id)
      const decision = decisions.get(issue.id)
      if (!finalIssue) {
        const note = decision?.note || actionNotesByIssue.get(issue.id)?.join('；') || '已在草稿中修复，复核后问题不再出现。'
        addConclusion(issue, 'fixed', note)
        continue
      }
      let status = 'pending'
      let note = ''
      if (decision) {
        if (decision.status === 'fixed') {
          if (finalIssue.kind === 'unresolved' && actionNotesByIssue.has(issue.id)) {
            status = 'resolved'
            note = `${decision.note || 'Agent 已依据数据动作核对'}；原始未解析报告仍保留为来源记录`
          } else {
            note = `Agent 标记已修复，但复核后问题仍存在：${decision.note || '请人工核对'}`
          }
        } else if (decision.status === 'open') {
          note = decision.note || 'Agent 未确定处理方式，待人工确认。'
        } else {
          status = decision.status
          note = decision.note
        }
      } else {
        note = 'Agent 未给出明确结论，待人工确认。'
      }
      addConclusion(finalIssue, status, noteWithFailures(note, issue.id))
    }
    for (const issue of finalIssues) {
      if (conclusionById.has(issue.id)) continue
      if (usedFinalIds.has(issue.id)) continue
      if (baseReviews[issue.id] && !initialOpenIds.has(issue.id)) continue
      const decision = decisions.get(issue.id)
      let status = 'pending'
      let note = '复核中新出现的问题，待人工确认。'
      if (decision) {
        if (['ignored', 'resolved', 'falsePositive', 'deferred'].includes(decision.status)) {
          status = decision.status
          note = decision.note
        } else if (decision.status === 'fixed') {
          if (issue.kind === 'unresolved' && actionNotesByIssue.has(issue.id)) {
            status = 'resolved'
            note = `${decision.note || 'Agent 已依据数据动作核对'}；原始未解析报告仍保留为来源记录`
          } else {
            note = `Agent 标记已修复，但复核后问题仍存在：${decision.note || '请人工核对'}`
          }
        } else {
          note = decision.note || 'Agent 未确定处理方式，待人工确认。'
        }
      }
      addConclusion(issue, status, noteWithFailures(note, issue.id))
    }
    const conclusions = [...conclusionById.values()]
    const countBy = status => conclusions.filter(item => item.status === status).length
    const counts = {
      total: conclusions.length,
      fixed: countBy('fixed'),
      ignored: countBy('ignored'),
      resolved: countBy('resolved'),
      falsePositive: countBy('falsePositive'),
      deferred: countBy('deferred'),
      pending: countBy('pending'),
      actions: actionLogs.length,
      failedActions: actionLogs.filter(item => !item.ok).length,
      batches: batchCount,
    }
    const finalIssueIds = new Set(finalIssues.map(issue => issue.id))
    const reviewUpdates = {}
    for (const [issueId, review] of Object.entries(baseReviews)) {
      if (!finalIssueIds.has(issueId) || !isPlainObject(review)) continue
      if (ISSUE_STATUSES.includes(review.status)) reviewUpdates[issueId] = cloneValue(review)
    }
    for (const conclusion of conclusions) {
      if (['ignored', 'resolved', 'falsePositive', 'deferred'].includes(conclusion.status)) {
        reviewUpdates[conclusion.issueId] = {
          status: conclusion.status,
          note: conclusion.note,
          updatedAt: new Date().toISOString(),
        }
      }
    }
    const diff = diffWorldbookVersions(
      { parsed: baseParsed, rules: baseRules },
      { parsed: draft.parsed, rules: draft.rules },
    )
    const changed = Object.values(diff.counts || {}).reduce((sum, item) => (
      sum + (item?.added || 0) + (item?.modified || 0) + (item?.removed || 0)
    ), 0)
    return {
      parsed: draft.parsed,
      rules: draft.rules,
      findings: draft.findings,
      conclusions,
      counts,
      actions: actionLogs,
      reviewUpdates,
      diff,
      changed,
      check: {
        findings: Array.isArray(check?.findings) ? check.findings.length : 0,
        candidateJudgments: Array.isArray(check?.candidateJudgments) ? check.candidateJudgments.length : 0,
        crossBatchClusters: check?.counts?.crossBatchClusters ?? 0,
      },
    }
  }

  async function runWorldbookAgentJob(job, version, quality) {
    const checkRanges = {
      preparing: [0, 2], candidate: [2, 20], directory: [20, 30], verify: [30, 40], scan: [40, 48], done: [50, 50],
    }
    const checkLabels = {
      preparing: '准备数据', candidate: '候选检查', directory: '目录扫描', verify: '聚类核验', scan: '语义扫描', done: '检查完成',
    }
    const checkJob = { gameId: job.gameId, baselineId: job.baselineId, name: job.name, rev: job.rev }
    Object.defineProperty(checkJob, 'invalidated', { get: () => job.invalidated })
    Object.defineProperty(checkJob, 'cancelled', { get: () => job.cancelled })
    checkJob.onProgress = (phase, done = 0, total = 0) => {
      if (job.cancelled || job.invalidated) return
      const [start, end] = checkRanges[phase] || [0, 50]
      const fraction = total > 0 ? Math.max(0, Math.min(1, done / total)) : 1
      setWorldbookAgentProgress(job, 'check', start + (end - start) * fraction,
        `检查：${checkLabels[phase] || phase}${total ? `（${done}/${Math.max(total, 1)}）` : ''}`,
        { stage: 'check', checkPhase: phase, done: Math.max(0, Number(done) || 0), total: Math.max(0, Number(total) || 0) })
    }
    setWorldbookAgentProgress(job, 'check', 0, '检查：准备数据', { stage: 'check', checkPhase: 'preparing', done: 0, total: 0 })
    const check = await runWorldbookModelCheck(checkJob, version, quality)
    if (job.cancelled) throw codedError('CANCELLED', '检查并修复已取消')
    if (job.invalidated) throw codedError('REVISION_CONFLICT', '世界书数据已变化，检查结果已失效')
    queueLog(job.gameId, 'info', 'worldbook-agent', `Agent 检查阶段完成：模型问题 ${check.findings?.length || 0} 条，候选判断 ${check.candidateJudgments?.length || 0} 条，跨批聚类 ${check.counts?.crossBatchClusters ?? 0} 组`)
    setWorldbookAgentProgress(job, 'repair', 50, '修复：准备处理检查问题', { stage: 'repair' })
    const repair = await runWorldbookAgentRepair(job, version, quality, check)
    setWorldbookAgentProgress(job, 'done', 100, '完成：草稿与结论已生成，等待确认', { stage: 'done' })
    return repair
  }

  async function worldbookAgentStart(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const doc = await readPluginDataDoc()
    const { baseline, version } = findWorldbookBaselineVersion(doc, id, args?.rev)
    if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新运行检查并修复')
    for (const job of worldbookAgentJobs.values()) {
      if (job.gameId === gameId && job.baselineId === id && job.rev === version.rev && job.status === 'running') {
        return { taskId: job.taskId, status: 'running', progress: job.progress }
      }
    }
    const taskId = `wbagent_${randomUUID()}`
    const job = {
      taskId,
      gameId,
      baselineId: id,
      name: baseline.name,
      rev: version.rev,
      activeRev: baseline.activeRev,
      status: 'running',
      startedAt: new Date().toISOString(),
      finishedAt: '',
      error: '',
      result: null,
      draftId: '',
      progress: { phase: 'check', percent: 0, message: '检查：准备数据', stage: 'check', checkPhase: 'preparing', done: 0, total: 0 },
      invalidated: false,
      cancelled: false,
    }
    rememberWorldbookAgentJob(job)
    try {
      await recordLog(gameId, 'info', 'worldbook-agent', `开始检查并修复 Agent：世界书「${baseline.name}」v${version.rev}`)
    } catch { /* 记录失败不影响任务启动 */ }
    const quality = analyzeWorldbookQuality({
      entries: version.book?.entries || [],
      parsed: version.parsed || {},
      rules: version.rules || [],
      report: version.report || {},
    })
    const run = (async () => {
      try {
        const result = await runWorldbookAgentJob(job, version, quality)
        if (job.cancelled) throw codedError('CANCELLED', '检查并修复已取消')
        if (job.invalidated) throw codedError('REVISION_CONFLICT', '世界书数据已变化，草稿已失效')
        const draftId = `wbagentdraft_${randomUUID()}`
        const createdAt = new Date().toISOString()
        const delta = buildParsedDelta(version.parsed, result.parsed)
        const useDelta = delta && JSON.stringify(delta).length < JSON.stringify(result.parsed).length
        const draft = {
          draftId,
          gameId,
          baselineId: id,
          name: baseline.name,
          rev: version.rev,
          createdAt,
          ...result,
          ...(useDelta ? { parsedDelta: delta } : {}),
        }
        if (useDelta) delete draft.parsed
        const agentCheck = buildSessionCheck('agent', {
          id,
          name: baseline.name,
          rev: version.rev,
          checkedAt: createdAt,
          findings: result.findings,
          conclusions: result.conclusions,
          actions: result.actions,
          counts: {
            candidateJudgments: result.check?.candidateJudgments ?? 0,
            findings: (result.findings || []).length,
            crossBatchClusters: result.check?.crossBatchClusters ?? 0,
            agentConclusions: result.counts || {},
          },
        }, { id, name: baseline.name, rev: version.rev })
        await updatePluginData(doc => {
          const currentBaseline = doc?.worldbooks?.baselines?.[id]
          if (!currentBaseline || currentBaseline.activeRev !== version.rev) {
            throw codedError('REVISION_CONFLICT', '世界书数据已变化，草稿已失效')
          }
          writeSessionSlot(doc, gameId, id, version.rev, { draft, check: agentCheck })
          return doc
        })
        job.draftId = draftId
        job.status = 'succeeded'
        job.finishedAt = new Date().toISOString()
        job.result = {
          taskId,
          draftId,
          id,
          name: baseline.name,
          rev: version.rev,
          counts: result.counts,
          changed: result.changed,
          check: result.check,
        }
        await recordLog(gameId, 'info', 'worldbook-agent', `检查并修复 Agent 完成「${baseline.name}」v${version.rev}：草稿 ${draftId}，结论 ${result.counts.total} 条（已修复 ${result.counts.fixed}，忽略 ${result.counts.ignored}，解决 ${result.counts.resolved}，误报 ${result.counts.falsePositive}，稍后 ${result.counts.deferred}，待人工 ${result.counts.pending}），数据改动 ${result.changed} 项；等待用户确认`)
      } catch (error) {
        if (job.cancelled || error?.code === 'CANCELLED') {
          job.status = 'cancelled'
          job.error = '检查并修复已取消'
          job.finishedAt = new Date().toISOString()
          try { await recordLog(gameId, 'warn', 'worldbook-agent', `检查并修复 Agent 已取消「${baseline.name}」v${version.rev}`) } catch { /* 忽略 */ }
        } else if (job.invalidated || error?.code === 'REVISION_CONFLICT') {
          job.status = 'failed'
          job.error = errorMessage(error)
          job.finishedAt = new Date().toISOString()
        } else {
          job.status = 'failed'
          job.error = errorMessage(error)
          job.finishedAt = new Date().toISOString()
          try { await recordLog(gameId, 'error', 'worldbook-agent', `检查并修复 Agent 失败「${baseline.name}」v${version.rev}：${job.error}`) } catch { /* 忽略 */ }
        }
      }
    })()
    job.run = run
    run.catch(() => {})
    return { taskId, status: 'running', progress: job.progress, startedAt: job.startedAt }
  }

  async function worldbookAgentStatus(args) {
    const gameId = requireGameId(args?.gameId)
    const taskId = typeof args?.taskId === 'string' ? args.taskId : ''
    const job = worldbookAgentJobs.get(taskId)
    if (!job || job.gameId !== gameId) throw codedError('NOT_FOUND', '检查并修复任务不存在或已失效')
    const snapshot = {
      taskId: job.taskId,
      status: job.status,
      startedAt: job.startedAt || '',
      finishedAt: job.finishedAt || '',
      error: job.error || '',
      progress: job.progress || null,
    }
    if (job.status === 'succeeded') snapshot.result = job.result
    return pageOrValue(gameId, snapshot)
  }

  async function worldbookAgentCurrent(args) {
    const gameId = requireGameId(args?.gameId)
    let running = null
    for (const job of worldbookAgentJobs.values()) {
      if (job.gameId !== gameId || job.status !== 'running' || job.invalidated) continue
      if (!running || String(job.startedAt || '') >= String(running.startedAt || '')) running = job
    }
    if (running) {
      return {
        job: {
          taskId: running.taskId,
          id: running.baselineId,
          name: running.name,
          rev: running.rev,
          status: running.status,
          progress: running.progress || null,
          startedAt: running.startedAt || '',
          finishedAt: running.finishedAt || '',
        },
        draft: null,
      }
    }
    const doc = await readPluginDataDoc()
    const session = isPlainObject(doc?.worldbookAgentSession) ? doc.worldbookAgentSession : null
    const belongs = Boolean(session && session.gameId === gameId)
    const baseline = belongs ? doc?.worldbooks?.baselines?.[session.baselineId] : null
    const valid = Boolean(baseline && baseline.activeRev === session.rev)
    return {
      job: null,
      draft: valid ? sessionDraftSummary(session) : null,
      check: valid ? sessionCheckSummary(session.check) : null,
      stale: Boolean(belongs && !valid),
    }
  }

  async function worldbookAgentDraft(args) {
    const gameId = requireGameId(args?.gameId)
    const draftId = typeof args?.draftId === 'string' ? args.draftId : ''
    const doc = await readPluginDataDoc()
    const session = isPlainObject(doc?.worldbookAgentSession) ? doc.worldbookAgentSession : null
    if (!session || session.gameId !== gameId || session.draft?.draftId !== draftId) {
      throw codedError('NOT_FOUND', '检查并修复草稿不存在或已失效')
    }
    const draft = hydrateSessionDraft(doc, session)
    if (!draft) throw codedError('NOT_FOUND', '检查并修复草稿不存在或已失效')
    const baseline = doc?.worldbooks?.baselines?.[session.baselineId]
    const invalid = !baseline || baseline.activeRev !== session.rev
    return pageOrValue(gameId, { ...worldbookAgentDraftView(draft), invalid })
  }

  async function worldbookAgentCancel(args) {
    const gameId = requireGameId(args?.gameId)
    const taskId = typeof args?.taskId === 'string' ? args.taskId : ''
    const job = worldbookAgentJobs.get(taskId)
    if (!job || job.gameId !== gameId) throw codedError('NOT_FOUND', '检查并修复任务不存在或已失效')
    if (job.status === 'running') {
      job.cancelled = true
      job.status = 'cancelled'
      job.error = '检查并修复已取消'
      job.finishedAt = new Date().toISOString()
    }
    return { taskId, status: job.status }
  }

  async function worldbookAgentDiscard(args) {
    const gameId = requireGameId(args?.gameId)
    const draftId = typeof args?.draftId === 'string' ? args.draftId : ''
    const preDoc = await readPluginDataDoc()
    const session = isPlainObject(preDoc?.worldbookAgentSession) ? preDoc.worldbookAgentSession : null
    if (!session || session.gameId !== gameId) throw codedError('NOT_FOUND', '检查并修复草稿不存在或已失效')
    if (args?.clearSession !== true && session.draft?.draftId !== draftId) {
      throw codedError('NOT_FOUND', '检查并修复草稿不存在或已失效')
    }
    await updatePluginData(doc => {
      invalidateBaselineSession(doc)
      return doc
    })
    return { discarded: true, draftId: session.draft?.draftId || draftId }
  }

  async function worldbookAgentApply(args) {
    const gameId = requireGameId(args?.gameId)
    const draftId = typeof args?.draftId === 'string' ? args.draftId : ''
    const preDoc = await readPluginDataDoc()
    const preSession = isPlainObject(preDoc?.worldbookAgentSession) ? preDoc.worldbookAgentSession : null
    if (!preSession || preSession.gameId !== gameId || preSession.draft?.draftId !== draftId) {
      throw codedError('NOT_FOUND', '检查并修复草稿不存在或已失效')
    }
    const draft = hydrateSessionDraft(preDoc, preSession)
    if (!draft) throw codedError('NOT_FOUND', '检查并修复草稿不存在或已失效')
    const appliedCheck = preSession.check || buildSessionCheck('agent', {
      id: draft.baselineId,
      name: draft.name,
      rev: draft.rev,
      findings: draft.findings,
      counts: { findings: (draft.findings || []).length },
    }, { id: draft.baselineId, name: draft.name, rev: draft.rev })
    if (!draft.changed) {
      let appliedRev = draft.rev
      let appliedName = draft.name
      await updatePluginData(doc => {
        const { baseline, version } = findWorldbookBaselineVersion(doc, draft.baselineId, draft.rev)
        if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新运行检查并修复')
        const session = sessionOf(doc, gameId, draft.baselineId, draft.rev)
        if (!session || session.draft?.draftId !== draftId) throw codedError('NOT_FOUND', '检查并修复草稿不存在或已失效')
        const nextReviews = { ...(isPlainObject(version.reviews) ? version.reviews : {}), ...cloneValue(draft.reviewUpdates || {}) }
        if (Object.keys(nextReviews).length) version.reviews = nextReviews
        else if (version.reviews) delete version.reviews
        appliedRev = version.rev
        appliedName = baseline.name
        writeSessionSlot(doc, gameId, draft.baselineId, appliedRev, {
          draft: null,
          check: { ...cloneValue(appliedCheck), id: baseline.id, name: appliedName, rev: appliedRev, checkedAt: new Date().toISOString() },
        })
        return doc
      })
      await recordLog(gameId, 'info', 'worldbook-agent', `确认检查并修复草稿 ${draftId}「${appliedName}」v${appliedRev}：只保存问题处置与备注，未生成新版本`)
      return {
        applied: true, versionCreated: false, id: draft.baselineId, name: appliedName, rev: appliedRev,
        changed: 0, counts: draft.counts, conclusions: draft.conclusions.length,
      }
    }
    let saved = null
    await updatePluginData(doc => {
      const { baseline, version } = findWorldbookBaselineVersion(doc, draft.baselineId, draft.rev)
      if (version.rev !== baseline.activeRev) throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新运行检查并修复')
      const session = sessionOf(doc, gameId, draft.baselineId, draft.rev)
      if (!session || session.draft?.draftId !== draftId) throw codedError('NOT_FOUND', '检查并修复草稿不存在或已失效')
      const report = buildReportFromParsed(draft.parsed, version.report?.unresolved || [])
      invalidateBaselineSession(doc)
      saved = addWorldbookVersion(doc.worldbooks, {
        source: cloneValue(version.book.source),
        name: baseline.name,
        book: cloneValue(version.book),
        parsed: cloneValue(draft.parsed),
        report,
        rules: cloneValue(draft.rules),
        at: new Date().toISOString(),
      })
      if (draft.reviewUpdates && Object.keys(draft.reviewUpdates).length) {
        saved.version.reviews = cloneValue(draft.reviewUpdates)
      }
      writeSessionSlot(doc, gameId, draft.baselineId, saved.version.rev, {
        draft: null,
        check: { ...cloneValue(appliedCheck), id: saved.baseline.id, name: saved.baseline.name, rev: saved.version.rev, checkedAt: new Date().toISOString() },
      })
      return doc
    })
    await recordLog(gameId, 'info', 'worldbook-agent', `确认检查并修复草稿 ${draftId}「${saved.baseline.name}」：生成 v${saved.version.rev}，数据改动 ${draft.changed} 项，处置 ${Object.keys(draft.reviewUpdates || {}).length} 条`)
    return {
      applied: true,
      versionCreated: true,
      id: draft.baselineId,
      name: saved.baseline.name,
      rev: saved.version.rev,
      changed: draft.changed,
      counts: draft.counts,
      conclusions: draft.conclusions.length,
      versionCounts: saved.version.report?.counts,
    }
  }

  function openWorldbookDraft(args) {
    const gameId = requireGameId(args?.gameId)
    const draftId = typeof args?.draftId === 'string' ? args.draftId : ''
    const draft = worldbookDrafts.get(draftId)
    if (!draft || draft.gameId !== gameId) throw codedError('NOT_FOUND', '世界书导入草稿不存在或已失效')
    return { gameId, draftId, draft }
  }

  function discardWorldbookDraft(draftId) {
    const draft = worldbookDrafts.get(draftId)
    if (draft) draft.cancelled = true
    worldbookDrafts.delete(draftId)
  }

  async function runWorldbookParseAgentPhase(draft, state, gameId) {
    const entries = Array.isArray(draft.book?.entries) ? draft.book.entries : []
    const agentJob = {
      gameId,
      baselineId: draft.draftId,
      name: draft.book?.name || draft.name || '世界书',
      rev: 1,
      get cancelled() { return draft.cancelled === true },
      get invalidated() { return false },
      progress: { phase: 'repair', stage: 'repair', percent: 50 },
      onProgress: progress => {
        state.agentStage = progress.stage || progress.phase || 'repair'
        if (Number.isFinite(progress.issuesTotal)) state.agentIssuesTotal = progress.issuesTotal
        if (Number.isFinite(progress.issuesProcessed)) state.agentIssuesProcessed = progress.issuesProcessed
        if (Number.isFinite(progress.issuesRemaining)) state.agentIssuesRemaining = progress.issuesRemaining
        if (Number.isFinite(progress.batch)) state.agentBatches = progress.batch
        if (Number.isFinite(progress.batchesEstimated)) state.agentBatchesEstimated = progress.batchesEstimated
        if (Number.isFinite(progress.actions)) state.agentActions = progress.actions
        if (Number.isFinite(progress.failedActions)) state.agentFailedActions = progress.failedActions
      },
    }
    state.agentStage = 'repair'
    state.agentIssuesTotal = 0
    state.agentIssuesProcessed = 0
    state.agentIssuesRemaining = 0
    state.agentBatches = 0
    state.agentBatchesEstimated = 0
    state.agentActions = 0
    state.agentFailedActions = 0
    const version = {
      book: draft.book,
      parsed: cloneValue(draft.parsed || {}),
      rules: cloneValue(draft.rules || []),
      report: cloneValue(draft.report || {}),
      reviews: {},
    }
    const quality = analyzeWorldbookQuality({
      entries,
      parsed: version.parsed,
      rules: version.rules,
      report: version.report,
    })
    queueLog(gameId, 'info', 'worldbook', `开始 Agent 整理世界书「${draft.book?.name || draft.name}」：按检查问题分批处理草稿`)
    const result = await runWorldbookAgentRepair(agentJob, version, quality, { findings: [] })
    if (draft.cancelled) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
    draft.parsed = result.parsed
    draft.rules = result.rules
    draft.report = buildReportFromParsed(result.parsed, draft.report?.unresolved || [])
    draft.runtimeRules = result.rules
      .filter(rule => rule?.kind === 'runtime')
      .map(rule => cloneValue(rule))
    state.agentStage = 'done'
    if (Number.isFinite(state.agentIssuesTotal) && state.agentIssuesTotal > 0) {
      state.agentIssuesProcessed = state.agentIssuesTotal
    }
    state.agentIssuesRemaining = 0
    state.agentBatches = result.counts.batches
    state.agentActions = result.counts.actions
    state.agentFailedActions = result.counts.failedActions
    draft.agentReview = {
      counts: cloneValue(result.counts),
      changed: result.changed,
      actions: cloneValue(result.actions),
      conclusions: cloneValue(result.conclusions),
      findings: cloneValue(result.findings || []),
      reviewUpdates: cloneValue(result.reviewUpdates || {}),
    }
    queueLog(
      gameId, 'info', 'worldbook',
      `Agent 整理完成「${draft.book?.name || draft.name}」：问题 ${result.counts.total} 条（已修复 ${result.counts.fixed}，已忽略 ${result.counts.ignored}，已解决 ${result.counts.resolved}，误报 ${result.counts.falsePositive}，稍后 ${result.counts.deferred}，待人工 ${result.counts.pending}），动作 ${result.counts.actions} 个（失败 ${result.counts.failedActions}），数据改动 ${result.changed} 项`,
    )
    return result
  }

  function worldbookParseSnapshot(draft) {
    const state = draft.parseState && typeof draft.parseState === 'object' ? draft.parseState : {}
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0
    const phase = ['batches', 'reconcile', 'finalize', 'agent', 'succeeded'].includes(state.phase)
      ? state.phase
      : (['batches', 'reconcile', 'finalize', 'agent', 'succeeded'].includes(draft.parsePhase) ? draft.parsePhase : 'batches')
    const reconcileDone = Number.isSafeInteger(state.reconcileDone)
      ? count(state.reconcileDone)
      : (isPlainObject(draft.reconcileResults) ? Object.keys(draft.reconcileResults).length : 0)
    let elapsedMs = Math.max(0, Number(state.elapsedMs) || 0)
    if (state.status === 'running' && typeof state.startedAt === 'string' && state.startedAt) {
      const startedAt = Date.parse(state.startedAt)
      if (Number.isFinite(startedAt)) elapsedMs += Math.max(0, Date.now() - startedAt)
    }
    return {
      draftId: draft.draftId,
      status: typeof state.status === 'string' ? state.status : 'idle',
      phase,
      batchesDone: count(state.batchesDone),
      batchesTotal: count(state.batchesTotal),
      entriesDone: count(state.entriesDone),
      entriesTotal: count(state.entriesTotal),
      reconcileDone,
      reconcileTotal: count(state.reconcileTotal),
      agentStage: typeof state.agentStage === 'string' ? state.agentStage : '',
      agentIssuesTotal: count(state.agentIssuesTotal),
      agentIssuesProcessed: count(state.agentIssuesProcessed),
      agentIssuesRemaining: count(state.agentIssuesRemaining),
      agentBatches: count(state.agentBatches),
      agentBatchesEstimated: count(state.agentBatchesEstimated),
      agentActions: count(state.agentActions),
      agentFailedActions: count(state.agentFailedActions),
      concurrency: count(state.concurrency),
      startedAt: typeof state.startedAt === 'string' ? state.startedAt : '',
      finishedAt: typeof state.finishedAt === 'string' ? state.finishedAt : '',
      elapsedMs: Math.max(0, Math.round(elapsedMs)),
      error: typeof state.error === 'string' ? state.error : '',
      errorCode: typeof state.errorCode === 'string' ? state.errorCode : '',
      hasResult: Boolean(draft.parsed),
    }
  }

  function worldbookPlanEntryIds(batches) {
    return batches.map(batch => [...new Set((Array.isArray(batch) ? batch : [])
      .map(item => item?.id)
      .filter(id => typeof id === 'string' && id))])
  }

  function combineWorldbookBatchResults(draft) {
    const combined = {
      entities: [], facts: [], events: [], roleViews: [],
      latentSettings: [], presetNodes: [], entryClassifications: [], rules: [], unresolved: [], uncertain: [],
    }
    const batches = Array.isArray(draft.parsePlan?.batches) ? draft.parsePlan.batches : []
    for (let index = 0; index < batches.length; index += 1) {
      const raw = draft.batchResults?.[index] ?? draft.batchResults?.[String(index)]
      mergeWorldbookModelOutput(combined, raw)
    }
    return combined
  }

  function worldbookClassificationOnlyRefs(plan) {
    return [...new Set((Array.isArray(plan?.batches) ? plan.batches : []).flat()
      .filter(item => item?.classificationOnly === true)
      .map(item => item?.id)
      .filter(id => typeof id === 'string' && id))]
  }

  function startWorldbookParseRun(gameId, draft, options = {}) {
    if (draft.parseRun) return draft.parseRun
    const background = options.background !== false
    const concurrency = normalizeWorldbookParseConcurrency(options.concurrency)
    if (!isPlainObject(draft.parsePlan)) {
      draft.parsePlan = buildWorldbookParsePlan(draft.book.entries, { inputBudgetK: options.inputBudgetK })
      draft.parsePlanHash = worldbookPlanFingerprint(draft.parsePlan)
      draft.parsePhase = 'batches'
      draft.batchResults = {}
      draft.reconcileResults = {}
    }
    if (!isPlainObject(draft.batchResults)) draft.batchResults = {}
    if (!isPlainObject(draft.reconcileResults)) draft.reconcileResults = {}
    if (!draft.parsePhase) draft.parsePhase = 'batches'
    const batches = Array.isArray(draft.parsePlan?.batches) ? draft.parsePlan.batches : []
    const directory = Array.isArray(draft.parsePlan?.directory) ? draft.parsePlan.directory : []
    const batchEntryIds = worldbookPlanEntryIds(batches)
    const doneIndexes = new Set()
    const doneIds = new Set()
    for (let index = 0; index < batches.length; index += 1) {
      if (!isPlainObject(draft.batchResults[index] ?? draft.batchResults[String(index)])) continue
      doneIndexes.add(index)
      for (const id of batchEntryIds[index] || []) doneIds.add(id)
    }
    const accumulatedElapsedMs = Math.max(0, Number(draft.parseState?.elapsedMs) || 0)
    const runStartedAt = new Date().toISOString()
    const runStartedMs = Date.parse(runStartedAt)
    const elapsedAt = nowIso => accumulatedElapsedMs + Math.max(0, Date.parse(nowIso) - runStartedMs)
    const initialReconcileDone = Object.keys(draft.reconcileResults).length
    const initialPhase = ['batches', 'reconcile', 'finalize', 'agent'].includes(draft.parsePhase) ? draft.parsePhase : 'batches'
    const state = {
      status: 'running',
      phase: initialPhase,
      batchesDone: doneIndexes.size,
      batchesTotal: batches.length,
      entriesDone: doneIds.size,
      entriesTotal: new Set(batchEntryIds.flat()).size,
      reconcileDone: initialReconcileDone,
      reconcileTotal: Number.isSafeInteger(draft.parseState?.reconcileTotal) && draft.parseState.reconcileTotal >= 0
        ? draft.parseState.reconcileTotal
        : 0,
      concurrency,
      startedAt: runStartedAt,
      finishedAt: '',
      elapsedMs: accumulatedElapsedMs,
      error: '',
      errorCode: '',
    }
    draft.parseState = state
    draft.cancelled = false
    const refreshProgress = () => {
      let batchesDone = 0
      const seenIds = new Set()
      for (let index = 0; index < batches.length; index += 1) {
        if (!isPlainObject(draft.batchResults[index] ?? draft.batchResults[String(index)])) continue
        batchesDone += 1
        for (const id of batchEntryIds[index] || []) seenIds.add(id)
      }
      state.batchesDone = batchesDone
      state.entriesDone = seenIds.size
    }
    if (doneIndexes.size > 0 || draft.parsePhase !== 'batches') {
      queueLog(
        gameId,
        'info',
        'worldbook',
        `继续解析世界书「${draft.book.name}」：阶段 ${worldbookLogPhaseLabel(draft.parsePhase)}，已完成 ${doneIndexes.size}/${batches.length} 批（${doneIds.size}/${state.entriesTotal} 条），继续剩余步骤`,
      )
    } else {
      queueLog(
        gameId,
        'info',
        'worldbook',
        `开始解析世界书「${draft.book.name}」：${draft.book.entries.length} 条，${batches.length} 批，并发 ${concurrency}，输入预算 ${draft.parsePlan?.inputBudgetK ?? '默认'}K token`,
      )
    }
    const run = (async () => {
      // 让后台启动先返回 running 状态，避免空批次在响应前就已完成。
      await Promise.resolve()
      let reconcileChunkTotal = 0
      try {
        if (draft.cancelled) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
        await saveWorldbookParseCheckpoint(draft)
        if (customWorldbookGenerate) {
          const raw = await customWorldbookGenerate({
            gameId,
            entries: draft.book.entries,
            batches,
            directory,
            source: draft.book.source,
            book: draft.book,
          })
          if (draft.cancelled) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
          state.batchesDone = state.batchesTotal
          state.entriesDone = state.entriesTotal
          const normalizedRaw = isPlainObject(raw) ? { ...raw } : raw
          if (isPlainObject(normalizedRaw)) normalizedRaw.conditionGroups = buildWorldbookConditionGroups(draft.book.entries)
          if (isPlainObject(normalizedRaw)) normalizedRaw.classificationOnlyRefs = worldbookClassificationOnlyRefs(draft.parsePlan)
          const { parsed, report, rules: runtimeRules = [] } = normalizeWorldbookProposal(normalizedRaw, draft.book.entries)
          draft.parsed = parsed
          draft.report = report
          draft.runtimeRules = runtimeRules
          draft.rules = buildWorldbookRules(draft.book.entries, runtimeRules, parsed.entryClassifications)
          const finishedAt = new Date().toISOString()
          draft.parsedAt = finishedAt
          draft.parsePhase = 'succeeded'
          state.status = 'succeeded'
          state.finishedAt = finishedAt
          state.elapsedMs = elapsedAt(finishedAt)
          await saveWorldbookParseCheckpoint(draft)
          queueLog(gameId, 'info', 'worldbook', `世界书解析完成「${draft.book.name}」：实体 ${report.counts?.entities ?? 0}，事实 ${report.counts?.facts ?? 0}，事件 ${report.counts?.events ?? 0}，规则/机制 ${draft.rules.length}，未解析 ${report.unresolved?.length ?? 0}${worldbookLogElapsed(state.startedAt, state.finishedAt)}`)
          return { parsed, report, rules: draft.rules }
        }
        if (draft.parsePhase === 'batches') {
          if (batches.length) {
            await callWorldbookModel({
              llm: getLlm(),
              tavern,
              gameId,
              batches,
              directory,
              completedResults: draft.batchResults,
              concurrency,
              onDebug: message => queueLog(gameId, 'debug', 'worldbook-model', message),
              onBatchComplete: async (index, raw) => {
                if (draft.cancelled) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
                draft.batchResults[index] = raw
                refreshProgress()
                const batchEntries = Array.isArray(batches[index]) ? batches[index].length : 0
                const batchCounts = worldbookLogCounts(raw)
                queueLog(
                  gameId,
                  'info',
                  'worldbook',
                  `批次 ${index + 1}/${batches.length} 完成（已 ${state.batchesDone}/${state.batchesTotal} 批，${state.entriesDone}/${state.entriesTotal} 条，本批 ${batchEntries} 条）：实体 ${batchCounts.entities}，事实 ${batchCounts.facts}，事件 ${batchCounts.events}，规则 ${batchCounts.rules}，未解析 ${batchCounts.unresolved}`,
                )
                await saveWorldbookParseCheckpoint(draft)
              },
              isCancelled: () => draft.cancelled === true,
            })
          }
          if (draft.cancelled) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
          refreshProgress()
          draft.parsePhase = batches.length > 1 ? 'reconcile' : 'finalize'
          state.phase = draft.parsePhase
          await saveWorldbookParseCheckpoint(draft)
          queueLog(
            gameId,
            'info',
            'worldbook',
            `阶段切换：世界书「${draft.book.name}」批次解析完成（${state.batchesDone}/${state.batchesTotal} 批，${state.entriesDone}/${state.entriesTotal} 条），进入${worldbookLogPhaseLabel(draft.parsePhase)}`,
          )
        }
        if (draft.parsePhase === 'reconcile') {
          const preliminaryRaw = combineWorldbookBatchResults(draft)
          preliminaryRaw.classificationOnlyRefs = worldbookClassificationOnlyRefs(draft.parsePlan)
          const preliminary = normalizeWorldbookProposal(preliminaryRaw, draft.book.entries)
          const chunks = buildWorldbookReconciliationChunks(preliminary.parsed, {
            ...(Number.isFinite(draft.parsePlan?.budgetTokens) ? { budgetTokens: draft.parsePlan.budgetTokens } : {}),
          })
          reconcileChunkTotal = chunks.length
          const preliminaryCounts = worldbookLogCounts(preliminary.parsed)
          const candidateTotal = preliminaryCounts.entities + preliminaryCounts.facts + preliminaryCounts.events
            + preliminaryCounts.latentSettings + preliminaryCounts.presetNodes + preliminaryCounts.roleViews
          const countDoneChunks = () => chunks.filter(chunk => isPlainObject(
            draft.reconcileResults[chunk.index] ?? draft.reconcileResults[String(chunk.index)],
          )).length
          const alreadyDoneChunks = countDoneChunks()
          state.reconcileTotal = chunks.length
          state.reconcileDone = alreadyDoneChunks
          await saveWorldbookParseCheckpoint(draft)
          queueLog(
            gameId,
            'info',
            'worldbook',
            chunks.length
              ? `开始跨批核对「${draft.book.name}」：候选 ${candidateTotal} 条（实体 ${preliminaryCounts.entities}、事实 ${preliminaryCounts.facts}、事件 ${preliminaryCounts.events}、条件设定 ${preliminaryCounts.latentSettings}、预设节点 ${preliminaryCounts.presetNodes}、角色视角 ${preliminaryCounts.roleViews}），分 ${chunks.length} 块${alreadyDoneChunks ? `，已完成 ${alreadyDoneChunks}/${chunks.length} 块` : ''}`
              : `跨批核对「${draft.book.name}」无需模型调用：没有待核对候选`,
          )
          for (const chunk of chunks) {
            if (draft.cancelled) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
            if (isPlainObject(draft.reconcileResults[chunk.index] ?? draft.reconcileResults[String(chunk.index)])) continue
            const chunkLabel = `${chunk.index + 1}/${chunk.total || chunks.length}`
            queueLog(gameId, 'info', 'worldbook', `跨批核对 ${chunkLabel} 开始：调用模型核对本块候选`)
            const raw = await callWorldbookReconcileModel({
              llm: getLlm(),
              tavern,
              gameId,
              prompt: chunk.prompt,
              onDebug: message => queueLog(gameId, 'debug', 'worldbook-model', message),
              isCancelled: () => draft.cancelled === true,
            })
            if (draft.cancelled) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
            draft.reconcileResults[chunk.index] = raw
            state.reconcileDone = countDoneChunks()
            await saveWorldbookParseCheckpoint(draft)
            const mergeCount = key => (Array.isArray(raw?.[key]) ? raw[key].length : 0)
            queueLog(
              gameId,
              'info',
              'worldbook',
              `跨批核对 ${chunkLabel} 完成（已 ${countDoneChunks()}/${chunks.length} 块）：实体合并建议 ${mergeCount('entityMerges')}，记录合并建议 ${mergeCount('recordMerges')}，冲突 ${mergeCount('conflicts')}`,
            )
          }
          draft.parsePhase = 'finalize'
          state.phase = 'finalize'
          await saveWorldbookParseCheckpoint(draft)
          queueLog(
            gameId,
            'info',
            'worldbook',
            chunks.length
              ? `跨批核对完成「${draft.book.name}」：${chunks.length}/${chunks.length} 块，进入收尾合并`
              : `跨批核对完成「${draft.book.name}」：无需核对，进入收尾合并`,
          )
        }
        if (draft.cancelled) throw codedError('PARSE_CANCELLED', '世界书解析已取消')
        if (draft.parsePhase === 'succeeded' && draft.parsed && draft.report) {
          state.status = 'succeeded'
          return { parsed: draft.parsed, report: draft.report, rules: draft.rules || [] }
        }
        if (draft.parsePhase !== 'agent' || !draft.parsed || !draft.report) {
          const combinedRaw = combineWorldbookBatchResults(draft)
          combinedRaw.conditionGroups = buildWorldbookConditionGroups(draft.book.entries)
          combinedRaw.classificationOnlyRefs = worldbookClassificationOnlyRefs(draft.parsePlan)
          const normalized = normalizeWorldbookProposal(combinedRaw, draft.book.entries)
          let parsed = normalized.parsed
          let report = normalized.report
          const runtimeRules = normalized.rules || []
          const beforeMergeCounts = worldbookLogCounts(parsed)
          const reconcileRaw = Object.keys(draft.reconcileResults || {})
            .sort((a, b) => Number(a) - Number(b))
            .map(key => draft.reconcileResults[key])
            .filter(isPlainObject)
          if (reconcileRaw.length) {
            const applied = applyWorldbookReconciliation(parsed, report, reconcileRaw, draft.book.entries)
            parsed = applied.parsed
            report = applied.report
          }
          const afterMergeCounts = worldbookLogCounts(parsed)
          queueLog(
            gameId,
            'info',
            'worldbook',
            `收尾合并「${draft.book.name}」：${reconcileRaw.length ? `应用 ${reconcileRaw.length} 块跨批核对` : '无跨批核对结果'}；实体 ${beforeMergeCounts.entities}→${afterMergeCounts.entities}，事实 ${beforeMergeCounts.facts}→${afterMergeCounts.facts}，事件 ${beforeMergeCounts.events}→${afterMergeCounts.events}，未解析 ${beforeMergeCounts.unresolved}→${(Array.isArray(report?.unresolved) ? report.unresolved.length : 0)}`,
          )
          draft.parsed = parsed
          draft.report = report
          draft.runtimeRules = runtimeRules
          draft.rules = buildWorldbookRules(draft.book.entries, runtimeRules, parsed.entryClassifications)
          draft.parsePhase = 'agent'
          state.phase = 'agent'
          await saveWorldbookParseCheckpoint(draft)
          queueLog(
            gameId,
            'info',
            'worldbook',
            `阶段切换：世界书「${draft.book.name}」候选整理完成，进入 Agent 整理`,
          )
        }
        if (draft.parsePhase === 'agent' && draft.parsed && draft.report) {
          await runWorldbookParseAgentPhase(draft, state, gameId)
          draft.parsedAt = new Date().toISOString()
          draft.parsePhase = 'succeeded'
          state.status = 'succeeded'
          state.phase = 'succeeded'
          state.finishedAt = draft.parsedAt
          state.elapsedMs = elapsedAt(draft.parsedAt)
          state.agentStage = 'done'
          await saveWorldbookParseCheckpoint(draft)
          const review = draft.agentReview?.counts || {}
          queueLog(
            gameId,
            'info',
            'worldbook',
            `世界书解析完成「${draft.book.name}」：实体 ${draft.report.counts?.entities ?? 0}，事实 ${draft.report.counts?.facts ?? 0}，事件 ${draft.report.counts?.events ?? 0}，规则/机制 ${draft.rules.length}，未解析 ${draft.report.unresolved?.length ?? 0}；批次 ${state.batchesDone}/${state.batchesTotal}，跨批核对 ${Object.keys(draft.reconcileResults || {}).length} 块，Agent 整理 ${review.total ?? 0} 条（待人工 ${review.pending ?? 0}）${worldbookLogElapsed(state.startedAt, state.finishedAt)}`,
          )
          return { parsed: draft.parsed, report: draft.report, rules: draft.rules || [] }
        }
        return { parsed: draft.parsed, report: draft.report, rules: draft.rules || [] }
      } catch (error) {
        const cancelled = draft.cancelled === true || error?.code === 'PARSE_CANCELLED'
        const finishedAt = new Date().toISOString()
        state.status = 'failed'
        state.finishedAt = finishedAt
        state.elapsedMs = elapsedAt(finishedAt)
        state.error = cancelled ? '解析已取消' : errorMessage(error)
        state.errorCode = cancelled ? 'PARSE_CANCELLED' : (error?.code || '')
        if (!cancelled) await saveWorldbookParseCheckpoint(draft)
        if (!cancelled) {
          try {
            await recordLog(gameId, 'error', 'worldbook-parse', `世界书解析失败「${draft.book.name}」（阶段：${worldbookLogPhaseLabel(draft.parsePhase)}，已完成 ${state.batchesDone}/${state.batchesTotal} 批、${state.entriesDone}/${state.entriesTotal} 条，跨批核对 ${Object.keys(draft.reconcileResults || {}).length}/${reconcileChunkTotal || 0} 块）：${state.error}`)
            error.logRecorded = true
          } catch { /* 记录失败不影响任务状态 */ }
        }
        throw error
      }
    })()
    draft.parseRun = run
    const clearRun = () => { if (draft.parseRun === run) draft.parseRun = null }
    run.then(clearRun, clearRun)
    // 后台启动时调用方不等待 run，挂一个空拒绝处理避免未处理拒绝；原始 run 仍可 await 并抛出。
    run.catch(() => {})
    return run
  }

  async function worldbookParse(args) {
    const { gameId, draft } = await openWorldbookDraftForAction(args)
    let run = draft.parseRun
    if (!run && draft.parseState?.status === 'succeeded' && draft.parsed && draft.report) {
      return pageOrValue(gameId, { parsed: draft.parsed, report: draft.report, rules: draft.rules || [] })
    }
    if (!run) {
      const parseOptions = await readWorldbookParseOptions()
      if (worldbookDrafts.get(draft.draftId) !== draft || draft.cancelled) {
        throw codedError('NOT_FOUND', '世界书导入草稿不存在或已失效')
      }
      run = draft.parseRun || startWorldbookParseRun(gameId, draft, {
        background: false,
        concurrency: parseOptions.concurrency,
        inputBudgetK: parseOptions.inputBudgetK,
      })
    }
    const result = await run
    return pageOrValue(gameId, { parsed: result.parsed, report: result.report, rules: result.rules })
  }

  async function worldbookParseStart(args) {
    const { gameId, draft } = await openWorldbookDraftForAction(args)
    const reused = Boolean(draft.parseRun)
    if (!reused) {
      if (draft.parseState?.status === 'succeeded' && draft.parsed && draft.report) {
        return { started: false, reused: true, ...worldbookParseSnapshot(draft) }
      }
      const parseOptions = await readWorldbookParseOptions()
      if (worldbookDrafts.get(draft.draftId) !== draft || draft.cancelled) {
        throw codedError('NOT_FOUND', '世界书导入草稿不存在或已失效')
      }
      if (!draft.parseRun) {
        startWorldbookParseRun(gameId, draft, {
          background: true,
          concurrency: parseOptions.concurrency,
          inputBudgetK: parseOptions.inputBudgetK,
        })
      }
    }
    return { started: true, reused, ...worldbookParseSnapshot(draft) }
  }

  async function readWorldbookParseConcurrency() {
    const doc = await readPluginDataDoc()
    return normalizeWorldbookParseConcurrency(doc.settings?.worldbookParseConcurrency)
  }

  async function readWorldbookParseOptions() {
    const doc = await readPluginDataDoc()
    return {
      concurrency: normalizeWorldbookParseConcurrency(doc.settings?.worldbookParseConcurrency),
      inputBudgetK: normalizeWorldbookParseInputBudgetK(doc.settings?.worldbookParseInputBudgetK),
    }
  }

  async function worldbookSettings(args) {
    requireGameId(args?.gameId)
    const doc = await readPluginDataDoc()
    return {
      parseConcurrency: normalizeWorldbookParseConcurrency(doc.settings?.worldbookParseConcurrency),
      maxParseConcurrency: MAX_WORLDBOOK_PARSE_CONCURRENCY,
      inputBudgetK: normalizeWorldbookParseInputBudgetK(doc.settings?.worldbookParseInputBudgetK),
      minInputBudgetK: MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K,
      maxInputBudgetK: MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K,
    }
  }

  async function worldbookSaveSettings(args) {
    const gameId = requireGameId(args?.gameId)
    const hasConcurrency = Boolean(args && Object.prototype.hasOwnProperty.call(args, 'parseConcurrency'))
    const hasBudget = Boolean(args && Object.prototype.hasOwnProperty.call(args, 'inputBudgetK'))
    if (!hasConcurrency && !hasBudget) throw codedError('INVALID_ARGUMENT', '缺少要保存的世界书解析设置')
    let concurrencyValue = null
    let budgetValue = null
    if (hasConcurrency) {
      const value = args.parseConcurrency
      if (!Number.isSafeInteger(value) || value < 1 || value > MAX_WORLDBOOK_PARSE_CONCURRENCY) {
        throw codedError('INVALID_ARGUMENT', `世界书解析并发数需为 1 到 ${MAX_WORLDBOOK_PARSE_CONCURRENCY} 的整数`)
      }
      concurrencyValue = value
    }
    if (hasBudget) {
      const value = args.inputBudgetK
      if (!Number.isSafeInteger(value) || value < MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K || value > MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K) {
        throw codedError(
          'INVALID_ARGUMENT',
          `世界书单次请求输入预算需为 ${MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K} 到 ${MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K} 的整数（K token）`,
        )
      }
      budgetValue = value
    }
    const savedDoc = await updatePluginData(doc => {
      if (!doc.settings || typeof doc.settings !== 'object') doc.settings = {}
      if (concurrencyValue !== null) doc.settings.worldbookParseConcurrency = concurrencyValue
      if (budgetValue !== null) doc.settings.worldbookParseInputBudgetK = budgetValue
      return doc
    })
    if (concurrencyValue !== null) {
      await recordLog(gameId, 'info', 'worldbook-settings', `世界书解析并发数设为 ${concurrencyValue}（下一次解析生效）`)
    }
    if (budgetValue !== null) {
      await recordLog(gameId, 'info', 'worldbook-settings', `世界书单次请求输入预算设为 ${budgetValue}K token（按保守估算，下一次解析生效）`)
    }
    return {
      parseConcurrency: normalizeWorldbookParseConcurrency(savedDoc.settings?.worldbookParseConcurrency),
      maxParseConcurrency: MAX_WORLDBOOK_PARSE_CONCURRENCY,
      inputBudgetK: normalizeWorldbookParseInputBudgetK(savedDoc.settings?.worldbookParseInputBudgetK),
      minInputBudgetK: MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K,
      maxInputBudgetK: MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K,
    }
  }

  async function worldbookParseStatus(args) {
    const { draft } = await openWorldbookDraftForAction(args)
    return worldbookParseSnapshot(draft)
  }

  async function worldbookDraftCurrent(args) {
    const gameId = requireGameId(args?.gameId)
    let latest = null
    for (const draft of worldbookDrafts.values()) {
      if (!draft || draft.gameId !== gameId) continue
      if (!latest || String(draft.createdAt || '') >= String(latest.createdAt || '')) latest = draft
    }
    const doc = await readPluginDataDoc()
    if (isPlainObject(doc.worldbookParseJobs)) {
      for (const [jobDraftId, job] of Object.entries(doc.worldbookParseJobs)) {
        if (!isPlainObject(job) || job.gameId !== gameId || worldbookDrafts.has(jobDraftId)) continue
        const jobAt = String(job.createdAt || job.updatedAt || '')
        if (latest && jobAt < String(latest.createdAt || '')) continue
        const draft = await hydrateWorldbookParseJob(job, doc)
        if (!draft) continue
        worldbookDrafts.set(draft.draftId, draft)
        latest = draft
      }
    }
    if (!latest) return pageOrValue(gameId, { draft: null, parse: null })
    const book = cloneValue(latest.book)
    return pageOrValue(gameId, {
      draft: {
        draftId: latest.draftId,
        sourceKey: latest.sourceKey,
        name: latest.name,
        source: cloneValue(book.source),
        book,
        origin: latest.origin,
        fromSnapshot: latest.fromSnapshot === true,
        ...(latest.repair ? { repair: cloneValue(latest.repair) } : {}),
      },
      parse: worldbookParseSnapshot(latest),
    })
  }

  async function worldbookParseResult(args) {
    const { gameId, draft } = await openWorldbookDraftForAction(args)
    if (draft.parseRun || draft.parseState?.status === 'running') throw codedError('PARSE_RUNNING', '世界书解析进行中')
    if (draft.parseState?.status !== 'succeeded' || !draft.parsed || !draft.report) {
      throw codedError('NOT_FOUND', '世界书解析尚无可读取的结果')
    }
    const rules = Array.isArray(draft.rules)
      ? draft.rules
      : buildWorldbookRules(draft.book.entries, draft.runtimeRules || [], draft.parsed?.entryClassifications)
    const sourceIndex = buildWorldbookSourceIndex(draft.book.entries, draft.parsed, draft.report, rules)
    return pageOrValue(gameId, { parsed: draft.parsed, report: draft.report, rules, sourceIndex })
  }

  async function worldbookCommit(args) {
    const gameId = requireGameId(args?.gameId)
    const draftId = typeof args?.draftId === 'string' ? args.draftId : ''
    const prior = committedWorldbookDrafts.get(draftId)
    if (prior && prior.gameId === gameId) return cloneValue(prior.result)
    if (draftId) {
      const inflight = worldbookCommits.get(draftId)
      if (inflight && inflight.gameId === gameId) return cloneValue(await inflight.promise)
    }
    const run = (async () => {
      let draft = worldbookDrafts.get(draftId)
      if (!draft) draft = await restoreWorldbookDraftFromStore(gameId, draftId)
      if (!draft || draft.gameId !== gameId) throw codedError('NOT_FOUND', '世界书导入草稿不存在或已失效')
      if (draft.parseRun || draft.parseState?.status === 'running') {
        throw codedError('PARSE_RUNNING', '世界书解析进行中，不能确认导入')
      }
      const previewContainer = isPlainObject(args?.preview) ? args.preview : null
      const preview = previewContainer
        ? (isPlainObject(previewContainer.parsed) ? previewContainer.parsed : previewContainer)
        : null
      if (!preview || (!('entities' in preview) && !('facts' in preview) && !('events' in preview)
        && !('roleViews' in preview) && !('latentSettings' in preview) && !('presetNodes' in preview)
        && !('conditionGroups' in preview) && !('entryClassifications' in preview))) {
        throw codedError('INVALID_ARGUMENT', '缺少可确认的预览解析结果')
      }
      const previewInput = isPlainObject(preview) ? { ...preview } : preview
      if (previewInput && !('entryClassifications' in previewInput) && Array.isArray(draft.parsed?.entryClassifications)) {
        previewInput.entryClassifications = cloneValue(draft.parsed.entryClassifications)
      }
      const normalized = normalizeWorldbookProposal(previewInput, draft.book.entries)
      const normalizedUnresolved = Array.isArray(normalized.report?.unresolved)
        ? normalized.report.unresolved
        : []
      const previewRules = previewContainer && Array.isArray(previewContainer.rules) ? previewContainer.rules : null
      const rules = normalizeWorldbookRules(
        previewRules ?? (Array.isArray(draft.rules)
          ? draft.rules
          : buildWorldbookRules(draft.book.entries, draft.runtimeRules || [], draft.parsed?.entryClassifications)),
        draft.book.entries,
        normalized.parsed.entryClassifications,
      )
      const at = new Date().toISOString()
      const incomingUnresolved = Array.isArray(draft.report?.unresolved)
        ? cloneValue(draft.report.unresolved)
        : normalizedUnresolved
      let saved
      let savedReport
      const siblingDrafts = [...worldbookDrafts.values()].filter(item => item
        && item.draftId !== draftId && item.gameId === gameId && item.sourceKey === draft.sourceKey)
      const agentFindings = Array.isArray(draft.agentReview?.findings)
        ? cloneValue(draft.agentReview.findings)
        : []
      const agentReviewUpdates = isPlainObject(draft.agentReview?.reviewUpdates)
        ? cloneValue(draft.agentReview.reviewUpdates)
        : {}
      const applyAgentReview = (targetVersion, baseReviews = {}) => {
        if (!targetVersion) return
        const reviews = isPlainObject(baseReviews) ? cloneValue(baseReviews) : {}
        if (agentFindings.length || Object.keys(agentReviewUpdates).length) {
          const quality = analyzeWorldbookQuality({
            entries: targetVersion.book?.entries || [],
            parsed: targetVersion.parsed || {},
            rules: targetVersion.rules || [],
            report: targetVersion.report || {},
          })
          const issues = buildWorldbookIssues({
            parsed: targetVersion.parsed || {},
            quality,
            modelCheck: { findings: agentFindings },
            reviews: {},
          })
          const validIds = new Set(issues.map(issue => issue.id))
          for (const [issueId, review] of Object.entries(agentReviewUpdates)) {
            if (validIds.has(issueId) && isPlainObject(review)) reviews[issueId] = cloneValue(review)
          }
        }
        if (Object.keys(reviews).length) targetVersion.reviews = reviews
        else delete targetVersion.reviews
      }
      await updatePluginData(doc => {
        const worldbooks = doc.worldbooks || createEmptyWorldbooks()
        if (draft.repair?.kind === 'missing') {
          const baseline = worldbooks.baselines?.[draft.repair.baselineId]
          const target = baseline?.versions?.find(version => version.rev === draft.repair.baselineRev)
          if (!baseline || !target || !target.parsed || !target.book) {
            throw codedError('NOT_FOUND', '要补解析的世界书基线版本不存在')
          }
          if (baseline.activeRev !== draft.repair.baselineRev) {
            throw codedError('REVISION_CONFLICT', '当前基线版本已变化，请重新补解析')
          }
          const merged = mergeParsedForMissing(target.parsed, normalized.parsed)
          const mergedRules = [...(Array.isArray(target.rules) ? cloneValue(target.rules) : [])]
          const seenIds = new Set(mergedRules.map(rule => rule?.id).filter(Boolean))
          const seenContent = new Set(mergedRules.map(rule => `${rule?.kind}\u0000${rule?.title}\u0000${rule?.text}`))
          let maxRuntime = 0
          for (const id of seenIds) {
            const match = /^rule:runtime:(\d+)$/.exec(String(id))
            if (match) maxRuntime = Math.max(maxRuntime, Number(match[1]))
          }
          for (const rule of rules) {
            if (!isPlainObject(rule)) continue
            const nextRule = cloneValue(rule)
            const contentKey = `${nextRule.kind}\u0000${nextRule.title}\u0000${nextRule.text}`
            if (seenContent.has(contentKey)) continue
            if (seenIds.has(nextRule.id)) {
              if (nextRule.kind !== 'runtime') continue
              let newId
              do {
                maxRuntime += 1
                newId = `rule:runtime:${maxRuntime}`
              } while (seenIds.has(newId))
              nextRule.id = newId
            }
            mergedRules.push(nextRule)
            seenIds.add(nextRule.id)
            seenContent.add(contentKey)
          }
          savedReport = buildReportFromParsed(merged.parsed, mergeUnresolvedItems(
            target.report?.unresolved,
            incomingUnresolved,
            normalizedUnresolved,
          ))
          invalidateBaselineSession(doc)
          saved = addWorldbookVersion(worldbooks, {
            source: target.book.source,
            name: target.book.name,
            book: target.book,
            parsed: merged.parsed,
            report: savedReport,
            rules: mergedRules,
            at,
          })
          applyAgentReview(saved.version, target.reviews)
        } else {
          savedReport = {
            ...normalized.report,
            unresolved: mergeUnresolvedItems(incomingUnresolved, normalizedUnresolved),
          }
          invalidateBaselineSession(doc)
          saved = addWorldbookVersion(worldbooks, {
            source: draft.book.source,
            name: draft.book.name,
            book: draft.book,
            parsed: normalized.parsed,
            report: savedReport,
            rules,
            at,
          })
          applyAgentReview(saved.version)
        }
        doc.worldbooks = worldbooks
        if (agentFindings.length) {
          writeSessionSlot(doc, gameId, saved.baseline.id, saved.version.rev, {
            draft: null,
            check: buildSessionCheck('parseAgent', {
              id: saved.baseline.id,
              name: saved.baseline.name,
              rev: saved.version.rev,
              checkedAt: at,
              findings: agentFindings,
              counts: { findings: agentFindings.length },
            }, { id: saved.baseline.id, name: saved.baseline.name, rev: saved.version.rev }),
          })
        }
        if (isPlainObject(doc.worldbookParseJobs)) {
          for (const [jobDraftId, job] of Object.entries(doc.worldbookParseJobs)) {
            if (jobDraftId === draftId
              || (isPlainObject(job) && job.gameId === gameId && job.sourceKey === draft.sourceKey)) {
              delete doc.worldbookParseJobs[jobDraftId]
            }
          }
        }
        return doc
      })
      worldbookDrafts.delete(draftId)
      for (const sibling of siblingDrafts) discardWorldbookDraft(sibling.draftId)
      for (const sibling of siblingDrafts) await removeWorldbookParseCheckpoint(sibling.draftId)
      const mergedName = draft.repair?.kind === 'missing' ? saved.baseline.name : draft.book.name
      const result = {
        id: draft.sourceKey,
        sourceKey: draft.sourceKey,
        name: mergedName,
        rev: saved.version.rev,
        activeRev: saved.baseline.activeRev,
        counts: savedReport.counts,
        rules: saved.version.rules?.length ?? rules.length,
        unresolved: savedReport.unresolved.length,
        uncertain: savedReport.uncertain.length,
      }
      if (committedWorldbookDrafts.size >= MAX_COMMITTED_WORLDBOOK_DRAFTS) {
        const oldest = committedWorldbookDrafts.keys().next().value
        if (oldest !== undefined) committedWorldbookDrafts.delete(oldest)
      }
      committedWorldbookDrafts.set(draftId, { gameId, result: cloneValue(result), at: Date.now() })
      await recordLog(
        gameId,
        'info',
        'worldbook',
        draft.repair?.kind === 'missing'
          ? `补解析并合并世界书「${mergedName}」：版本 v${saved.version.rev}，本次条目 ${draft.book.entries.length} 条，实体 ${savedReport.counts?.entities ?? 0}，事实 ${savedReport.counts?.facts ?? 0}，事件 ${savedReport.counts?.events ?? 0}，规则/机制 ${saved.version.rules?.length ?? rules.length}，未解析 ${savedReport.unresolved?.length ?? 0}`
          : `确认导入世界书「${draft.book.name}」：版本 v${saved.version.rev}，条目 ${draft.book.entries.length} 条，实体 ${savedReport.counts?.entities ?? 0}，事实 ${savedReport.counts?.facts ?? 0}，事件 ${savedReport.counts?.events ?? 0}，规则/机制 ${saved.version.rules?.length ?? rules.length}，未解析 ${savedReport.unresolved?.length ?? 0}`,
      )
      return result
    })()
    if (draftId) worldbookCommits.set(draftId, { gameId, promise: run })
    try {
      return await run
    } finally {
      if (draftId && worldbookCommits.get(draftId)?.promise === run) worldbookCommits.delete(draftId)
    }
  }

  async function worldbookCancel(args) {
    const gameId = requireGameId(args?.gameId)
    const draftId = typeof args?.draftId === 'string' ? args.draftId : ''
    let draft = worldbookDrafts.get(draftId)
    if (!draft) draft = await restoreWorldbookDraftFromStore(gameId, draftId)
    if (!draft || draft.gameId !== gameId) return { cancelled: false }
    discardWorldbookDraft(draftId)
    await removeWorldbookParseCheckpoint(draftId)
    const state = draft.parseState || {}
    const batchesTotal = Array.isArray(draft.parsePlan?.batches) ? draft.parsePlan.batches.length : 0
    const batchesDone = Number.isSafeInteger(state.batchesDone) ? state.batchesDone : Object.keys(draft.batchResults || {}).length
    if (state.status === 'succeeded') {
      queueLog(gameId, 'info', 'worldbook', `取消并丢弃世界书「${draft.book?.name || draft.name || '世界书'}」的解析草稿：已保存的基线版本未变更`)
    } else {
      queueLog(
        gameId,
        'info',
        'worldbook',
        `取消世界书解析「${draft.book?.name || draft.name || '世界书'}」：停在${worldbookLogPhaseLabel(draft.parsePhase)}阶段，已放弃 ${batchesDone}/${batchesTotal} 批进度${draft.parseRun ? '，正在进行的模型调用将停止' : ''}`,
      )
    }
    return { cancelled: true }
  }

  async function worldbookList(args) {
    requireGameId(args?.gameId)
    const doc = await readPluginDataDoc()
    return { baselines: Object.values(doc.worldbooks.baselines).map(baselineSummary) }
  }

  async function worldbookActive(args) {
    const gameId = requireGameId(args?.gameId)
    const doc = await readPluginDataDoc()
    const baselines = Object.values(doc.worldbooks.baselines || {}).flatMap(baseline => {
      const version = baseline.versions.find(item => item.rev === baseline.activeRev)
      if (!version) return []
      return [{
        id: baseline.id,
        sourceKey: baseline.sourceKey,
        name: baseline.name,
        activeRev: baseline.activeRev,
        at: version.at,
        parsed: version.parsed,
        rules: Array.isArray(version.rules) ? version.rules : [],
      }]
    })
    return pageOrValue(gameId, { baselines })
  }

  async function worldbookRead(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const doc = await readPluginDataDoc()
    const baselines = doc.worldbooks.baselines
    // 只认自有键，避免 id='__proto__' 等取到原型链对象后抛 TypeError。
    const baseline = Object.hasOwn(baselines, id) ? baselines[id] : null
    if (!baseline) throw codedError('NOT_FOUND', '世界书基线不存在')
    const rev = args?.rev === undefined || args?.rev === null ? baseline.activeRev : Number(args.rev)
    if (!Number.isSafeInteger(rev)) throw codedError('INVALID_ARGUMENT', '世界书基线版本号无效')
    const version = baseline.versions.find(item => item.rev === rev)
    if (!version) throw codedError('NOT_FOUND', '世界书基线版本不存在')
    return pageOrValue(gameId, {
      id: baseline.id,
      sourceKey: baseline.sourceKey,
      source: cloneValue(baseline.source),
      name: baseline.name,
      activeRev: baseline.activeRev,
      version,
    })
  }

  async function worldbookDiff(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const doc = await readPluginDataDoc()
    const baselines = doc.worldbooks.baselines
    const baseline = Object.hasOwn(baselines, id) ? baselines[id] : null
    if (!baseline) throw codedError('NOT_FOUND', '世界书基线不存在')
    const toRev = args?.toRev === undefined || args?.toRev === null ? baseline.activeRev : Number(args.toRev)
    if (!Number.isSafeInteger(toRev)) throw codedError('INVALID_ARGUMENT', '世界书基线版本号无效')
    const toVersion = baseline.versions.find(item => item.rev === toRev)
    if (!toVersion) throw codedError('NOT_FOUND', '世界书基线版本不存在')
    const defaultFromRev = toRev > 1 ? toRev - 1 : null
    const fromRev = args?.fromRev === undefined || args?.fromRev === null
      ? defaultFromRev
      : Number(args.fromRev)
    if (fromRev === null || !Number.isSafeInteger(fromRev) || fromRev < 1) {
      throw codedError('INVALID_ARGUMENT', '没有上一版本可比较')
    }
    if (fromRev === toRev) throw codedError('INVALID_ARGUMENT', '比较的两个版本相同')
    const fromVersion = baseline.versions.find(item => item.rev === fromRev)
    if (!fromVersion) throw codedError('NOT_FOUND', '世界书基线比较版本不存在')
    const diff = diffWorldbookVersions(fromVersion, toVersion)
    return pageOrValue(gameId, {
      id: baseline.id,
      name: baseline.name,
      activeRev: baseline.activeRev,
      fromRev,
      toRev,
      ...diff,
    })
  }

  async function worldbookRestore(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    if (!id) throw codedError('INVALID_ARGUMENT', '缺少世界书基线标识')
    const rev = Number(args?.rev)
    if (!Number.isSafeInteger(rev) || rev < 1) throw codedError('INVALID_ARGUMENT', '世界书基线版本号无效')
    const savedDoc = await updatePluginData(doc => {
      invalidateBaselineSession(doc)
      restoreWorldbookVersion(doc.worldbooks, id, rev)
      return doc
    })
    const restoredName = savedDoc?.worldbooks?.baselines?.[id]?.name || id
    await recordLog(gameId, 'info', 'worldbook', `恢复世界书「${restoredName}」：当前基线版本设为 v${rev}（旧版本仍保留）`)
    return { id, activeRev: rev }
  }

  async function worldbookInjectRule(args) {
    const gameId = requireGameId(args?.gameId)
    const id = typeof args?.id === 'string' ? args.id : ''
    const ruleId = typeof args?.ruleId === 'string' ? args.ruleId : ''
    if (!id || !ruleId) throw codedError('INVALID_ARGUMENT', '缺少世界书基线或规则标识')
    const doc = await readPluginDataDoc()
    const baselines = doc.worldbooks?.baselines
    const baseline = baselines && Object.hasOwn(baselines, id) ? baselines[id] : null
    if (!baseline) throw codedError('NOT_FOUND', '世界书基线不存在')
    const rev = args?.rev === undefined || args?.rev === null ? baseline.activeRev : Number(args.rev)
    const version = baseline.versions.find(item => item.rev === rev)
    if (!version) throw codedError('NOT_FOUND', '世界书基线版本不存在')
    const rule = Array.isArray(version.rules) ? version.rules.find(item => item.id === ruleId) : null
    if (!rule) throw codedError('NOT_FOUND', '规则/机制不存在')
    const chunks = splitRuleInjectionChunks(rule)
    if (!chunks.length) throw codedError('INVALID_ARGUMENT', '规则/机制没有可注入正文')
    const pending = pendingRuleChunks.get(gameId) || []
    if (pending.length + chunks.length > RULE_INJECTION_SECTIONS) {
      throw codedError('RULE_INJECTION_FULL', `下一次最多注入 ${RULE_INJECTION_SECTIONS} 段规则/机制，请等下一轮或减少规则`)
    }
    pendingRuleChunks.set(gameId, pending.concat(chunks))
    await recordLog(gameId, 'info', 'worldbook-rule', `按需注入规则「${rule.title || rule.id}」：${chunks.length} 段，来源 ${id} v${rev}`)
    return { queued: true, id, rev, ruleId, title: rule.title || rule.id, chunks: chunks.length }
  }

  function takeRuleInjectionChunk(args = {}) {
    const gameId = typeof args?.gameId === 'string' ? args.gameId.trim() : ''
    if (!gameId) return ''
    const pending = pendingRuleChunks.get(gameId)
    if (!pending?.length) return ''
    const chunk = pending.shift() || ''
    if (!pending.length) pendingRuleChunks.delete(gameId)
    return chunk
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
        ...(result.ids ? { ids: result.ids, applied: result.applied } : {}),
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
    // 读取时刷新顺序，使淘汰按最近最少使用而不是最早创建。
    pages.delete(pageToken)
    pages.set(pageToken, page)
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

  // §59 记忆页待保存修改的统一落盘：只写本局记录；对世界书基线记录做本局覆盖/隐藏，不改基线本身。
  async function localEditApply(args) {
    const gameId = requireGameId(args?.gameId)
    const operations = Array.isArray(args?.operations) ? args.operations : []
    if (!operations.length) throw codedError('INVALID_ARGUMENT', '没有待保存的修改')
    if (operations.length > MAX_LOCAL_EDIT_OPERATIONS) {
      throw codedError('INVALID_ARGUMENT', `一次最多保存 ${MAX_LOCAL_EDIT_OPERATIONS} 项修改，请分批保存`)
    }
    const result = await applyMutation(gameId, state => {
      const ops = []
      const ids = {}
      const now = new Date()
      const resolveId = value => (typeof value === 'string' && Object.hasOwn(ids, value) ? ids[value] : (typeof value === 'string' ? value : ''))
      // 同一批里先新增的实体/记录用临时 id 被后续记录引用时，替换成已分配的真实 id。
      const remapLocalData = (kind, data) => {
        if (!isPlainObject(data)) return data
        const map = value => (typeof value === 'string' && Object.hasOwn(ids, value) ? ids[value] : value)
        const next = { ...data }
        if (kind === 'fact' || kind === 'event') {
          if (Array.isArray(data.entityRefs)) next.entityRefs = data.entityRefs.map(map)
          if (typeof data.placeId === 'string') next.placeId = map(data.placeId)
          if (Array.isArray(data.participants)) {
            next.participants = data.participants.map(item => (isPlainObject(item) && typeof item.entityId === 'string')
              ? { ...item, entityId: map(item.entityId) }
              : item)
          }
        }
        if (['roleView', 'profileVariable', 'placeRule', 'item'].includes(kind) && typeof data.ownerId === 'string') {
          next.ownerId = map(data.ownerId)
        }
        return next
      }
      const overrides = new Map()
      for (const record of collectActiveRecords(state)) {
        if (record.kind !== 'baselineOverride') continue
        overrides.set(`${record.data.baselineId}\u0000${record.data.kind}\u0000${record.data.recordId}`, record)
      }
      const activeOf = id => {
        const record = state.manual.records[id]
        if (!record) throw codedError('NOT_FOUND', '记录不存在')
        const version = Array.isArray(record.versions) ? record.versions.find(item => item && item.rev === record.activeRev) : null
        if (!version) throw codedError('NOT_FOUND', '记录不存在或已删除')
        return { record, version }
      }
      for (const raw of operations) {
        if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', '待保存修改项格式无效')
        const action = typeof raw.op === 'string' ? raw.op : ''
        if (!LOCAL_EDIT_OPS.has(action)) throw codedError('INVALID_ARGUMENT', `不支持的修改动作：${String(action || '无')}`)
        if (action === 'add') {
          const kind = typeof raw.kind === 'string' ? raw.kind : ''
          if (!LOCAL_EDIT_ADD_KINDS.has(kind)) {
            throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind] || '这种记录'}不能在本局新增`)
          }
          const result = addRecord(state, kind, remapLocalData(kind, raw.data), now)
          ops.push(result.op)
          if (typeof raw.tempId === 'string' && raw.tempId) ids[raw.tempId] = result.id
          continue
        }
        if (action === 'update' || action === 'delete') {
          const kind = typeof raw.kind === 'string' ? raw.kind : ''
          if (kind === 'conditionGroup') {
            if (action === 'delete') throw codedError('INVALID_ARGUMENT', '条件变体组不能删除')
          } else if (action === 'delete' ? !LOCAL_EDIT_ADD_KINDS.has(kind) : !LOCAL_EDIT_UPDATE_KINDS.has(kind)) {
            throw codedError('INVALID_ARGUMENT', `不支持的修改类型：${String(kind || '无')}`)
          }
          const id = resolveId(raw.id)
          if (!id) throw codedError('INVALID_ARGUMENT', '缺少修改目标')
          const { record, version } = activeOf(id)
          if (version.kind !== kind) throw codedError('INVALID_ARGUMENT', '记录类型不符')
          if (action === 'delete') {
            const result = retireRecord(state, id, record.activeRev, now, kind)
            ops.push(result.op)
            continue
          }
          const data = kind === 'conditionGroup' ? mergeLocalConditionGroup(version.data, raw.data) : remapLocalData(kind, raw.data)
          const result = editRecord(state, id, data, record.activeRev, now, kind)
          ops.push(result.op)
          continue
        }
        // override / hide / restore-baseline：作用于世界书基线记录的本局覆盖，不修改基线
        const kind = typeof raw.kind === 'string' ? raw.kind : ''
        if (!BASELINE_RECORD_KINDS.includes(kind)) throw codedError('INVALID_ARGUMENT', '覆盖的记录类型无效')
        const baselineId = typeof raw.baselineId === 'string' ? raw.baselineId.trim() : ''
        const recordId = typeof raw.id === 'string' ? raw.id.trim() : ''
        if (!baselineId || !recordId) throw codedError('INVALID_ARGUMENT', '覆盖目标不完整')
        const key = `${baselineId}\u0000${kind}\u0000${recordId}`
        const existing = overrides.get(key)
        if (action === 'restore-baseline') {
          if (!existing) continue
          const result = retireRecord(state, existing.id, existing.revision, now, 'baselineOverride')
          ops.push(result.op)
          overrides.delete(key)
          continue
        }
        const nextData = {
          baselineId,
          kind,
          recordId,
          action: action === 'hide' ? 'delete' : 'update',
          data: action === 'override' ? raw.data : {},
        }
        if (existing) {
          const result = editRecord(state, existing.id, nextData, existing.revision, now, 'baselineOverride')
          ops.push(result.op)
          overrides.set(key, { ...existing, revision: result.revision, data: nextData })
        } else {
          const result = addRecord(state, 'baselineOverride', nextData, now)
          ops.push(result.op)
          overrides.set(key, { id: result.id, kind: 'baselineOverride', revision: result.revision, data: nextData })
        }
      }
      if (!ops.length) throw codedError('INVALID_ARGUMENT', '没有可保存的变更')
      return { ops, ids, applied: operations.length }
    })
    // 确认保存成功后清掉本局待保存修改的临时槽；清槽失败不影响已落盘的修改。
    try {
      await updatePluginData(current => {
        if (isPlainObject(current.localEditPending) && current.localEditPending.gameId === gameId) {
          current.localEditPending = null
          return current
        }
        return SKIP_PLUGIN_WRITE
      })
    } catch (error) {
      warn('清理本局待保存修改临时槽失败:', error?.message || error)
    }
    return result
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

  // §59 召回读取的世界书基线：每本基线取当前生效版本（parsed + rules），与记忆页展示的数据同源。
  function recallBaselinesOf(doc) {
    const baselines = doc?.worldbooks?.baselines
    if (!isPlainObject(baselines)) return []
    const result = []
    for (const baseline of Object.values(baselines)) {
      if (!isPlainObject(baseline)) continue
      const versions = Array.isArray(baseline.versions) ? baseline.versions : []
      const version = versions.find(item => item && item.rev === baseline.activeRev)
      if (!version) continue
      result.push({
        id: baseline.id,
        activeRev: baseline.activeRev,
        at: version.at || '',
        parsed: version.parsed || {},
        rules: Array.isArray(version.rules) ? version.rules : [],
      })
    }
    return result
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
      totalStoryRules: 0,
      totalLatentSettings: 0,
      totalPresetNodes: 0,
      totalConditionGroups: 0,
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
      // §59 召回以记忆页展示的数据为准：世界书基线（叠加本局覆盖/隐藏）与本局记录一起参与召回。
      let baselines = []
      try {
        baselines = recallBaselinesOf(await readPluginDataDoc())
      } catch (error) {
        warn('读取世界书基线失败，召回只使用本局记录:', error?.message || error)
      }
      const result = computeRecall(reading.state, { input: args?.input, history, baselines })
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
    if (action === 'local-edit-apply') return await localEditApply(request)
    if (action === 'import-memory') return await importMemory(request)
    if (action === 'worldbook-commit') return await worldbookCommit(request)
    if (action === 'worldbook-edit-pending-save') return await worldbookEditPendingSave(request)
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
    dispose,
    exportMemory,
    importMemory,
    restoreBackup,
    reportClientError,
    recordFailure,
    recordLog,
    saveEntity,
    saveFact,
    saveEvent,
    saveProfile,
    saveView,
    saveRule,
    saveItem,
    localEditApply,
    promote,
    retire,
    restore,
    recallText,
    recallDebug,
    worldbookCatalog,
    worldbookDirect,
    worldbookPrepare,
    worldbookParse,
    worldbookParseStart,
    worldbookParseStatus,
    worldbookDraftCurrent,
    worldbookParseResult,
    worldbookCommit,
    worldbookCancel,
    worldbookSettings,
    worldbookSaveSettings,
    worldbookList,
    worldbookActive,
    worldbookQuality,
    worldbookPrepareMissing,
    worldbookRepairReclassify,
    worldbookRepairDedupe,
    worldbookRepairMergeEntities,
    worldbookRepairLinkRoleViews,
    worldbookModelCheckStart,
    worldbookModelCheckStatus,
    worldbookModelCheckCurrent,
    worldbookModelRepairPlan,
    worldbookModelRepairApply,
    worldbookAgentStart,
    worldbookAgentStatus,
    worldbookAgentCurrent,
    worldbookAgentDraft,
    worldbookAgentCancel,
    worldbookAgentDiscard,
    worldbookAgentApply,
    worldbookRead,
    worldbookDiff,
    worldbookRestore,
    worldbookEditPreview,
    worldbookEditApply,
    worldbookEditPendingRead,
    worldbookEditPendingSave,
    worldbookEditPendingClear,
    localEditPendingRead,
    localEditPendingSave,
    localEditPendingClear,
    worldbookIssueReview,
    worldbookInjectRule,
    takeRuleInjectionChunk,
    beginWrite,
    appendWrite,
    commitWrite,
    cancelWrite,
  }
}
