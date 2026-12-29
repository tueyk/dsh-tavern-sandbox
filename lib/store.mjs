// dsh-tavern-sandbox 的纯数据层：版本记录、历史操作与字段校验。
// 不依赖宿主，方便单测与后续按轮记忆复用。

import { randomUUID } from 'node:crypto'

export const SCHEMA = 'dsh-tavern-sandbox/game@2'
export const PROFILE_CATEGORIES = Object.freeze(['原动力', '长期目标', '倾向', '底线', '人格'])
export const ENTITY_TYPES = Object.freeze(['person', 'place', 'object', 'organization'])
export const WRITABLE_KINDS = Object.freeze(['entity', 'fact', 'profileVariable'])

function nowIso(at) {
  if (at instanceof Date) return at.toISOString()
  if (typeof at === 'string' && at) return at
  return new Date().toISOString()
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function normalizeKeys(value) {
  const source = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(/[,，\n]/) : [])
  const result = []
  const seen = new Set()
  for (const item of source) {
    if (typeof item !== 'string') continue
    const key = item.trim()
    if (!key || seen.has(key)) continue
    seen.add(key)
    result.push(key)
  }
  return result
}

function requiredText(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw codedError('INVALID_ARGUMENT', `${label}不能为空`)
  }
  return value.trim()
}

function optionalText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function manualSource() {
  return {
    primary: { type: 'manual', label: '人工录入／场外设定' },
    refs: [],
  }
}

export function createEmptyStore() {
  return {
    schema: SCHEMA,
    manual: {
      records: {},
      operations: [],
      nextSeq: 1,
    },
  }
}

export function normalizeStore(raw) {
  if (raw == null) return createEmptyStore()
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw codedError('INVALID_STORE', '记忆数据不是对象')
  }
  const store = clone(raw)
  if (store.schema !== SCHEMA) {
    throw codedError('INVALID_STORE', `不支持的记忆数据版本：${String(store.schema ?? '无')}`)
  }
  if (!store.manual || typeof store.manual !== 'object' || Array.isArray(store.manual)) {
    store.manual = { records: {}, operations: [], nextSeq: 1 }
  }
  if (!store.manual.records || typeof store.manual.records !== 'object' || Array.isArray(store.manual.records)) {
    store.manual.records = {}
  }
  if (!Array.isArray(store.manual.operations)) store.manual.operations = []
  if (!Number.isInteger(store.manual.nextSeq) || store.manual.nextSeq < 1) store.manual.nextSeq = 1
  return store
}

export function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

export function normalizeFactData(input) {
  const data = input && typeof input === 'object' ? input : {}
  return {
    title: requiredText(data.title, '标题'),
    text: requiredText(data.text, '内容'),
    entityRefs: normalizeKeys(data.entityRefs),
    validFrom: optionalText(data.validFrom),
    validTo: optionalText(data.validTo),
    note: optionalText(data.note),
  }
}

export function normalizeProfileData(input) {
  const data = input && typeof input === 'object' ? input : {}
  if (!PROFILE_CATEGORIES.includes(data.category)) {
    throw codedError('INVALID_ARGUMENT', '人物档案类别无效')
  }
  return {
    entityId: requiredText(data.entityId, '角色实体'),
    category: data.category,
    text: requiredText(data.text, '内容'),
  }
}

export function normalizeEntityData(input) {
  const data = input && typeof input === 'object' ? input : {}
  if (!ENTITY_TYPES.includes(data.entityType)) {
    throw codedError('INVALID_ARGUMENT', '实体类型无效')
  }
  return {
    entityType: data.entityType,
    name: requiredText(data.name, '实体名'),
    aliases: normalizeKeys(data.aliases),
    note: optionalText(data.note),
  }
}

function normalizeKindData(kind, data) {
  if (kind === 'entity') return normalizeEntityData(data)
  if (kind === 'fact') return normalizeFactData(data)
  if (kind === 'profileVariable') return normalizeProfileData(data)
  throw codedError('INVALID_ARGUMENT', `不支持的记录类型：${String(kind)}`)
}

function activeEntity(store, id) {
  const record = store.manual.records[id]
  const version = activeVersion(record)
  return version && version.kind === 'entity' ? version : null
}

function assertReferences(store, kind, data) {
  if (kind === 'fact') {
    for (const id of data.entityRefs) {
      if (!activeEntity(store, id)) throw codedError('INVALID_ARGUMENT', `关联实体不存在或已删除：${id}`)
    }
  }
  if (kind === 'profileVariable') {
    const entity = activeEntity(store, data.entityId)
    if (!entity) throw codedError('INVALID_ARGUMENT', `角色实体不存在或已删除：${data.entityId}`)
    if (entity.data.entityType !== 'person') throw codedError('INVALID_ARGUMENT', '人物档案必须关联人物实体')
  }
}

function appendOperation(manual, action, targetId, fromRev, toRev, at) {
  const seq = manual.nextSeq
  manual.operations.push({ seq, at, action, targetId, fromRev, toRev })
  manual.nextSeq = seq + 1
}

export function activeVersion(record) {
  if (!record || record.activeRev == null) return null
  return (Array.isArray(record.versions) ? record.versions : []).find(version => version.rev === record.activeRev) || null
}

export function collectActiveRecords(store) {
  const records = store?.manual?.records
  if (!records || typeof records !== 'object') return []
  const result = []
  for (const [id, record] of Object.entries(records)) {
    const version = activeVersion(record)
    if (!version) continue
    result.push({
      id,
      kind: version.kind,
      revision: version.rev,
      data: version.data,
      source: version.source,
      createdAt: version.createdAt,
    })
  }
  return result
}

function getRecord(store, id) {
  const record = store.manual.records[id]
  if (!record) throw codedError('NOT_FOUND', '记录不存在')
  return record
}

function requireRevision(record, baseRev) {
  if (!Number.isInteger(baseRev) || record.activeRev !== baseRev) {
    throw codedError('REVISION_CONFLICT', '记录已被修改，请刷新后再试')
  }
}

export function addRecord(store, kind, rawData, at, id) {
  normKindGuard(kind)
  const base = normalizeStore(store)
  const prefix = kind === 'fact' ? 'fact' : kind === 'entity' ? 'ent' : 'pv'
  const recordId = id || `${prefix}_${randomUUID()}`
  if (base.manual.records[recordId]) throw codedError('ALREADY_EXISTS', '记录 id 已存在')
  const timestamp = nowIso(at)
  const normalized = normalizeKindData(kind, rawData)
  assertReferences(base, kind, normalized)
  const version = {
    id: recordId,
    rev: 1,
    kind,
    data: normalized,
    source: manualSource(),
    createdAt: timestamp,
  }
  base.manual.records[recordId] = { kind, versions: [version], activeRev: 1 }
  appendOperation(base.manual, 'add', recordId, null, 1, timestamp)
  return { store: base, id: recordId, revision: 1 }
}

export function editRecord(store, id, rawData, baseRev, at) {
  const base = normalizeStore(store)
  const record = getRecord(base, id)
  if (!WRITABLE_KINDS.includes(record.kind)) throw codedError('INVALID_ARGUMENT', '该记录类型不可写')
  requireRevision(record, baseRev)
  const timestamp = nowIso(at)
  const revision = Math.max(0, ...record.versions.map(version => version.rev)) + 1
  const normalized = normalizeKindData(record.kind, rawData)
  assertReferences(base, record.kind, normalized)
  const version = {
    id,
    rev: revision,
    kind: record.kind,
    data: normalized,
    source: manualSource(),
    createdAt: timestamp,
  }
  record.versions.push(version)
  record.activeRev = revision
  appendOperation(base.manual, 'edit', id, baseRev, revision, timestamp)
  return { store: base, id, revision }
}

export function retireRecord(store, id, baseRev, at) {
  const base = normalizeStore(store)
  const record = getRecord(base, id)
  if (!WRITABLE_KINDS.includes(record.kind)) throw codedError('INVALID_ARGUMENT', '该记录类型不可删除')
  requireRevision(record, baseRev)
  const timestamp = nowIso(at)
  record.activeRev = null
  appendOperation(base.manual, 'retire', id, baseRev, null, timestamp)
  return { store: base, id, revision: null }
}

export function restoreRecord(store, id, rev, at) {
  const base = normalizeStore(store)
  const record = getRecord(base, id)
  const version = record.versions.find(item => item.rev === rev)
  if (!version) throw codedError('NOT_FOUND', '目标版本不存在')
  if (record.activeRev === rev) throw codedError('ALREADY_ACTIVE', '该版本已经是当前版本')
  const timestamp = nowIso(at)
  const fromRev = record.activeRev
  record.activeRev = rev
  appendOperation(base.manual, 'restore', id, fromRev, rev, timestamp)
  return { store: base, id, revision: rev }
}

function normKindGuard(kind) {
  if (!WRITABLE_KINDS.includes(kind)) throw codedError('INVALID_ARGUMENT', `不支持的记录类型：${String(kind)}`)
}
