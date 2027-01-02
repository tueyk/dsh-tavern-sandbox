// dsh-tavern-sandbox 的纯数据层：版本记录、操作增量与字段校验。
// 不依赖宿主；状态由初始世界根 + 各轮增量重放得到。

import { randomUUID } from 'node:crypto'

export const SCHEMA = 'dsh-tavern-sandbox/game@4'
export const TURN_SCHEMA = 'dsh-tavern-sandbox/turn@2'
export const LEGACY_STORE_SCHEMAS = Object.freeze(['dsh-tavern-sandbox/game@2', 'dsh-tavern-sandbox/game@3'])
export const LEGACY_TURN_SCHEMAS = Object.freeze(['dsh-tavern-sandbox/turn@1'])
const FORBIDDEN_RECORD_IDS = new Set(['__proto__', 'constructor', 'prototype'])
export const PROFILE_CATEGORIES = Object.freeze(['原动力', '长期目标', '倾向', '底线', '人格'])
export const ENTITY_TYPES = Object.freeze(['person', 'place', 'object', 'organization'])
export const FACT_CATEGORIES = Object.freeze(['base', 'fact', 'relation'])
const entityTypesOfData = data => {
  const types = []
  for (const value of [...(Array.isArray(data?.types) ? data.types : []), data?.entityType]) {
    if (ENTITY_TYPES.includes(value) && !types.includes(value)) types.push(value)
  }
  return types
}
export const RECORD_KINDS = Object.freeze([
  'entity', 'fact', 'event', 'roleView', 'profileVariable', 'placeRule', 'item',
  // §59 本局记录扩展：世界书侧四类 + 本局覆盖记录（覆盖/隐藏世界书基线记录，不改基线本身）。
  'latentSetting', 'presetNode', 'conditionGroup', 'storyRule', 'baselineOverride',
])
export const WRITABLE_KINDS = RECORD_KINDS
export const RECORD_ID_PREFIX = Object.freeze({
  entity: 'ent',
  fact: 'fact',
  event: 'evt',
  roleView: 'view',
  profileVariable: 'pv',
  placeRule: 'rule',
  item: 'item',
  latentSetting: 'latent',
  presetNode: 'preset',
  conditionGroup: 'cgroup',
  storyRule: 'wrule',
  baselineOverride: 'ovr',
})
// 世界书基线记录类型（覆盖记录 baselineOverride.kind 只认这些）。
export const BASELINE_RECORD_KINDS = Object.freeze([
  'entity', 'fact', 'event', 'roleView', 'latentSetting', 'presetNode', 'conditionGroup', 'rule',
])
export const CONDITION_GROUP_UPDATE_FIELDS = Object.freeze(['title', 'uncertain', 'cases', 'refs'])
// 归属实体类型的子记录：ownerId 必须指向对应类型的有效实体。
export const OWNED_KINDS = Object.freeze({
  profileVariable: 'person',
  roleView: 'person',
  item: 'person',
  placeRule: 'place',
})
export const KIND_LABELS = Object.freeze({
  entity: '实体',
  fact: '事实',
  event: '事件',
  roleView: '角色视角',
  profileVariable: '人物档案',
  placeRule: '地点规则',
  item: '普通物品',
  latentSetting: '条件设定',
  presetNode: '预设节点',
  conditionGroup: '条件变体组',
  storyRule: '规则与机制',
  baselineOverride: '本局覆盖',
})
export const RECORD_SHAPES = Object.freeze({
  entity: Object.freeze(['entityType', 'types', 'name', 'aliases', 'note']),
  fact: Object.freeze(['category', 'title', 'text', 'entityRefs', 'relationType', 'participants', 'validFrom', 'validTo', 'note', 'uncertain']),
  event: Object.freeze(['title', 'text', 'occurredAt', 'placeId', 'participants', 'result', 'note']),
  roleView: Object.freeze(['ownerId', 'about', 'awareness', 'attitude', 'sourceRefs', 'note']),
  profileVariable: Object.freeze(['ownerId', 'category', 'text']),
  placeRule: Object.freeze(['ownerId', 'title', 'text', 'note']),
  item: Object.freeze(['ownerId', 'name', 'quantity', 'note']),
  latentSetting: Object.freeze(['title', 'text', 'condition', 'entityRefs', 'note', 'uncertain']),
  presetNode: Object.freeze(['title', 'text', 'timeAnchor', 'trigger', 'entityRefs', 'dependsOn', 'branch', 'note', 'uncertain']),
  conditionGroup: Object.freeze(['title', 'uncertain', 'cases', 'refs']),
  storyRule: Object.freeze(['title', 'kind', 'text', 'trigger', 'note']),
  baselineOverride: Object.freeze(['baselineId', 'kind', 'recordId', 'action', 'data']),
})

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

function normalizeList(value) {
  const source = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(/[,，、\n]/) : [])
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
    epoch: 1,
    manual: {
      records: {},
      operations: [],
      nextSeq: 1,
    },
  }
}

export function normalizeParticipants(value) {
  if (!Array.isArray(value)) return []
  const result = []
  const seen = new Set()
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const entityId = typeof item.entityId === 'string' ? item.entityId.trim() : ''
    if (!entityId || seen.has(entityId)) continue
    seen.add(entityId)
    result.push({ entityId, role: optionalText(item.role) })
  }
  return result
}

// 兼容 v2 数据：把人物档案的 entityId 改名为 ownerId，并给旧事实补齐类别字段。
function migrateV2Store(raw) {
  const store = clone(raw)
  store.schema = SCHEMA
  const records = store.manual?.records
  if (!records || typeof records !== 'object') return store
  const entityNames = []
  for (const [id, record] of Object.entries(records)) {
    if (!record || !Array.isArray(record.versions)) continue
    for (const version of record.versions) {
      if (version?.kind !== 'entity' || !version.data || typeof version.data !== 'object') continue
      const names = [version.data.name, ...(Array.isArray(version.data.aliases) ? version.data.aliases : [])]
        .filter(name => typeof name === 'string' && name.trim()).map(name => name.trim())
      if (names.length) entityNames.push({ id, type: version.data.entityType, names })
    }
  }
  const resolve = (name, type) => {
    const key = typeof name === 'string' ? name.trim().toLowerCase() : ''
    if (!key) return ''
    const matches = entityNames.filter(item => item.names.some(candidate => candidate.toLowerCase() === key))
    if (type) return matches.find(item => item.type === type)?.id || ''
    return matches[0]?.id || ''
  }
  for (const record of Object.values(records)) {
    if (!record || typeof record !== 'object' || !Array.isArray(record.versions)) continue
    for (const version of record.versions) {
      if (!version || typeof version !== 'object' || !version.data || typeof version.data !== 'object') continue
      const data = version.data
      if (version.kind === 'profileVariable' && !data.ownerId && typeof data.entityId === 'string') {
        data.ownerId = data.entityId
      }
      if (version.kind === 'fact') {
        if (!FACT_CATEGORIES.includes(data.category)) data.category = 'fact'
        if (!Array.isArray(data.participants)) data.participants = []
        if (typeof data.relationType !== 'string') data.relationType = ''
      }
      if (version.kind === 'event') {
        if (!data.placeId && typeof data.place === 'string' && data.place.trim()) {
          data.placeId = resolve(data.place, 'place')
          if (!data.placeId) data.note = [data.note, `原地点：${data.place.trim()}`].filter(Boolean).join('；')
        }
        if (!Array.isArray(data.participants)) data.participants = []
        if (data.participants.some(item => typeof item === 'string')) {
          const unresolved = []
          const mapped = []
          for (const item of data.participants) {
            if (typeof item === 'string') {
              const id = resolve(item)
              if (id) mapped.push({ entityId: id, role: '' })
              else if (item.trim()) unresolved.push(item.trim())
            } else if (item && typeof item === 'object' && typeof item.entityId === 'string') {
              mapped.push({ entityId: item.entityId, role: typeof item.role === 'string' ? item.role : '' })
            }
          }
          data.participants = mapped
          if (unresolved.length) data.note = [data.note, `原参与：${unresolved.join('、')}`].filter(Boolean).join('；')
        }
        if (typeof data.source === 'string' && data.source.trim()) {
          data.note = [data.note, `原来源：${data.source.trim()}`].filter(Boolean).join('；')
        }
        delete data.source
        if (typeof data.placeId !== 'string') data.placeId = ''
        if (typeof data.result !== 'string') data.result = ''
        if (typeof data.note !== 'string') data.note = ''
      }
      if (version.kind === 'roleView') {
        if (!data.ownerId) {
          const legacy = data.characterId || data.character
          data.ownerId = resolve(legacy) || ''
          if (!data.ownerId && data.character) data.legacyCharacter = String(data.character)
        }
        if (!Array.isArray(data.sourceRefs)) data.sourceRefs = []
        if (typeof data.note !== 'string') data.note = ''
      }
    }
  }
  return store
}

export function normalizeStore(raw) {
  if (raw == null) return createEmptyStore()
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw codedError('INVALID_STORE', '记忆数据不是对象')
  }
  let store
  if (raw.schema === 'dsh-tavern-sandbox/game@2') store = migrateV2Store(raw)
  else if (raw.schema === 'dsh-tavern-sandbox/game@3' || raw.schema === SCHEMA) store = clone(raw)
  else store = clone(raw)
  if (raw.schema !== 'dsh-tavern-sandbox/game@2' && raw.schema !== 'dsh-tavern-sandbox/game@3' && raw.schema !== SCHEMA) {
    throw codedError('INVALID_STORE', `不支持的记忆数据版本：${String(store.schema ?? '无')}`)
  }
  store.schema = SCHEMA
  if (store.epoch === undefined) {
    if (raw.schema === SCHEMA) throw codedError('INVALID_STORE', '记忆数据缺少代次')
    store.epoch = 1
  }
  if (!Number.isSafeInteger(store.epoch) || store.epoch < 1) {
    throw codedError('INVALID_STORE', '记忆数据代次无效')
  }
  if (!store.manual || typeof store.manual !== 'object' || Array.isArray(store.manual)) {
    store.manual = { records: {}, operations: [], nextSeq: 1 }
  }
  if (!store.manual.records || typeof store.manual.records !== 'object' || Array.isArray(store.manual.records)) {
    store.manual.records = {}
  }
  if (!Array.isArray(store.manual.operations)) store.manual.operations = []
  let maxSeq = 0
  for (const operation of store.manual.operations) {
    if (Number.isInteger(operation?.seq) && operation.seq > maxSeq) maxSeq = operation.seq
  }
  if (!Number.isInteger(store.manual.nextSeq) || store.manual.nextSeq <= maxSeq) store.manual.nextSeq = maxSeq + 1
  return store
}

export function normalizeTurnIncrement(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw codedError('INVALID_STORE', '按轮增量不是对象')
  }
  if (raw.schema !== TURN_SCHEMA && !LEGACY_TURN_SCHEMAS.includes(raw.schema)) {
    throw codedError('INVALID_STORE', `不支持的按轮增量版本：${String(raw.schema ?? '无')}`)
  }
  if (!Array.isArray(raw.ops)) throw codedError('INVALID_STORE', '按轮增量缺少操作列表')
  if (raw.epoch === undefined && raw.schema === TURN_SCHEMA) {
    throw codedError('INVALID_STORE', '按轮增量缺少代次')
  }
  const epoch = raw.epoch === undefined ? 1 : raw.epoch
  if (!Number.isSafeInteger(epoch) || epoch < 1) {
    throw codedError('INVALID_STORE', '按轮增量代次无效')
  }
  return { schema: TURN_SCHEMA, epoch, ops: clone(raw.ops) }
}

function importError(message) {
  return codedError('INVALID_IMPORT', message)
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

// 旧 v2 迁移可能留下没有归属实体的角色视角／人物档案（ownerId 为空字符串）；
// 这类既有数据保留原样以便导出后还能导回，其余正常版本仍走严格字段归一化。
function legacyOrphanData(kind, raw) {
  if (!isPlainObject(raw)) return null
  if (kind !== 'roleView' && kind !== 'profileVariable') return null
  const owner = kind === 'roleView'
    ? (raw.ownerId ?? raw.characterId ?? raw.character)
    : (raw.ownerId ?? raw.entityId)
  if (typeof owner !== 'string' || owner.trim()) return null
  let data
  try {
    data = normalizeKindData(kind, { ...raw, ownerId: 'legacy-orphan', entityId: undefined, characterId: undefined, character: undefined })
  } catch {
    return null
  }
  const result = { ...data, ownerId: '' }
  if (kind === 'roleView') {
    const legacyLabel = raw.legacyCharacter ?? raw.character ?? raw.characterId
    if (typeof legacyLabel === 'string' && legacyLabel.trim()) result.legacyCharacter = legacyLabel
  }
  return result
}

// 导入快照里的当前世界 manual 校验：版本链、字段归一化、当前活动记录的引用。
export function normalizeImportedManual(raw) {
  if (!isPlainObject(raw)) throw importError('导入的记忆数据不是对象')
  if (!isPlainObject(raw.records)) throw importError('导入的记忆缺少记录对象')
  if (!Array.isArray(raw.operations)) throw importError('导入的记忆缺少操作历史')
  if (!Number.isSafeInteger(raw.nextSeq) || raw.nextSeq < 1) throw importError('导入的记忆缺少有效的操作序号')

  const records = {}
  for (const [id, record] of Object.entries(raw.records)) {
    if (!id) throw importError('记录 id 不能为空')
    if (FORBIDDEN_RECORD_IDS.has(id)) throw importError(`记录 id 非法：${id}`)
    if (!isPlainObject(record)) throw importError(`记录 ${id} 不是对象`)
    if (!RECORD_KINDS.includes(record.kind)) throw importError(`记录 ${id} 的类型无效`)
    if (!Array.isArray(record.versions) || record.versions.length === 0) {
      throw importError(`记录 ${id} 缺少版本`)
    }
    const versions = record.versions.map((version, index) => {
      if (!isPlainObject(version)) throw importError(`记录 ${id} 的第 ${index + 1} 个版本无效`)
      if (version.id !== id) throw importError(`记录 ${id} 的版本 id 不一致`)
      if (!RECORD_KINDS.includes(version.kind)) throw importError(`记录 ${id} 的版本类型无效`)
      if (version.rev !== index + 1) throw importError(`记录 ${id} 的版本号必须从 1 开始连续`)
      let data
      try {
        data = normalizeKindData(version.kind, version.data)
      } catch (error) {
        const legacy = legacyOrphanData(version.kind, version.data)
        if (!legacy) throw importError(`记录 ${id} v${version.rev} 的内容无效：${error.message}`)
        data = legacy
      }
      return {
        id,
        rev: version.rev,
        kind: version.kind,
        data,
        source: isPlainObject(version.source) ? clone(version.source) : manualSource(),
        createdAt: typeof version.createdAt === 'string' ? version.createdAt : '',
      }
    })
    const latest = versions[versions.length - 1]
    if (record.kind !== latest.kind) throw importError(`记录 ${id} 的类型与最新版本不符`)
    if (record.activeRev !== null && (!Number.isSafeInteger(record.activeRev) || !versions.some(version => version.rev === record.activeRev))) {
      throw importError(`记录 ${id} 的当前版本号无效`)
    }
    if (record.activeRev !== null) {
      const active = versions.find(version => version.rev === record.activeRev)
      if (active.kind !== record.kind) throw importError(`记录 ${id} 的当前版本类型不符`)
    }
    records[id] = { kind: record.kind, versions, activeRev: record.activeRev }
  }

  const operations = raw.operations.map((op, index) => {
    if (!isPlainObject(op)) throw importError(`操作历史第 ${index + 1} 项无效`)
    if (op.seq !== index + 1) throw importError(`操作历史序号不连续（第 ${index + 1} 项）`)
    if (!['add', 'edit', 'retire', 'restore', 'convert'].includes(op.action)) {
      throw importError(`操作历史第 ${index + 1} 项的动作无效`)
    }
    if (typeof op.targetId !== 'string' || !op.targetId) {
      throw importError(`操作历史第 ${index + 1} 项缺少目标记录`)
    }
    if (!Object.prototype.hasOwnProperty.call(records, op.targetId)) {
      throw importError(`操作历史第 ${index + 1} 项的目标记录不存在：${op.targetId}`)
    }
    const record = records[op.targetId]
    const hasVersion = rev => Number.isSafeInteger(rev) && rev >= 1 && record.versions.some(version => version.rev === rev)
    if (op.action === 'add') {
      if (op.fromRev !== null || op.toRev !== 1 || !hasVersion(1)) throw importError(`操作历史第 ${index + 1} 项的新增结构无效`)
    } else if (op.action === 'edit' || op.action === 'convert') {
      if (!Number.isSafeInteger(op.fromRev) || op.fromRev < 1 || op.toRev !== op.fromRev + 1 || !hasVersion(op.toRev)) {
        throw importError(`操作历史第 ${index + 1} 项的版本号无效`)
      }
      if (op.action === 'convert' && record.versions.find(version => version.rev === op.toRev).kind !== record.kind) {
        throw importError(`操作历史第 ${index + 1} 项的转换版本与记录类型不符`)
      }
    } else if (op.action === 'retire') {
      if (!Number.isSafeInteger(op.fromRev) || op.fromRev < 1 || op.toRev !== null || !hasVersion(op.fromRev)) {
        throw importError(`操作历史第 ${index + 1} 项的删除结构无效`)
      }
    } else if (op.action === 'restore') {
      if (!hasVersion(op.toRev)) throw importError(`操作历史第 ${index + 1} 项的恢复版本不存在`)
      if (op.fromRev !== null && (!Number.isSafeInteger(op.fromRev) || op.fromRev < 1 || !hasVersion(op.fromRev))) {
        throw importError(`操作历史第 ${index + 1} 项的恢复前版本无效`)
      }
      if (record.versions.find(version => version.rev === op.toRev).kind !== record.kind) {
        throw importError(`操作历史第 ${index + 1} 项的恢复版本与记录类型不符`)
      }
    }
    return clone(op)
  })
  const nextSeq = operations.length + 1
  if (raw.nextSeq !== nextSeq) throw importError('导入的操作序号与操作历史不匹配')

  const isEntityRecord = id => records[id]?.kind === 'entity'
  const activeOf = id => activeVersion(records[id])
  for (const [id, record] of Object.entries(records)) {
    const version = activeVersion(record)
    if (!version) continue
    const data = version.data
    if (record.kind === 'fact') {
      for (const ref of data.entityRefs) {
        if (!isEntityRecord(ref)) throw importError(`事实 ${id} 引用的实体不存在：${ref}`)
      }
    } else if (record.kind === 'event') {
      if (data.placeId) {
        if (!isEntityRecord(data.placeId)) throw importError(`事件 ${id} 引用的地点不存在：${data.placeId}`)
        const place = activeOf(data.placeId)
        if (place && !entityTypesOfData(place.data).includes('place')) throw importError(`事件 ${id} 引用的地点类型不符`)
      }
      for (const participant of data.participants) {
        if (!isEntityRecord(participant.entityId)) {
          throw importError(`事件 ${id} 引用的参与实体不存在：${participant.entityId}`)
        }
      }
    } else if (OWNED_KINDS[record.kind]) {
      if (!data.ownerId) {
        if (record.kind === 'roleView' || record.kind === 'profileVariable') continue
        throw importError(`${KIND_LABELS[record.kind]} ${id} 的所属实体不存在：${data.ownerId}`)
      }
      if (!isEntityRecord(data.ownerId)) throw importError(`${KIND_LABELS[record.kind]} ${id} 的所属实体不存在：${data.ownerId}`)
      const owner = activeOf(data.ownerId)
      if (owner && !entityTypesOfData(owner.data).includes(OWNED_KINDS[record.kind])) {
        throw importError(`${KIND_LABELS[record.kind]} ${id} 的所属实体类型不符`)
      }
    }
  }

  return { records, operations, nextSeq }
}

export function byteLength(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

export function normalizeEntityData(input) {
  const data = input && typeof input === 'object' ? input : {}
  const types = entityTypesOfData(data)
  if (!types.length) {
    throw codedError('INVALID_ARGUMENT', '实体类型无效')
  }
  return {
    entityType: types[0],
    types,
    name: requiredText(data.name, '实体名'),
    aliases: normalizeList(data.aliases),
    note: optionalText(data.note),
  }
}

export function normalizeFactData(input) {
  const data = input && typeof input === 'object' ? input : {}
  const category = data.category === 'relation' ? 'relation' : 'fact'
  const base = {
    category,
    title: requiredText(data.title, '标题'),
    text: requiredText(data.text, '内容'),
    entityRefs: [],
    relationType: '',
    participants: [],
    validFrom: optionalText(data.validFrom),
    validTo: optionalText(data.validTo),
    note: optionalText(data.note),
    uncertain: data.uncertain === true,
  }
  const participants = normalizeParticipants(data.participants)
  if (category === 'relation') {
    if (participants.length < 2) {
      throw codedError('INVALID_ARGUMENT', '关系至少需要两个不同实体参与')
    }
    base.relationType = requiredText(data.relationType, '关系类型')
    base.participants = participants
    base.entityRefs = participants.map(item => item.entityId)
  } else {
    const entityRefs = normalizeList(data.entityRefs)
    base.participants = participants
    for (const item of participants) if (!entityRefs.includes(item.entityId)) entityRefs.push(item.entityId)
    base.entityRefs = entityRefs
  }
  return base
}

export function normalizeEventData(input) {
  const data = input && typeof input === 'object' ? input : {}
  return {
    title: requiredText(data.title, '事件标题'),
    text: requiredText(data.text, '事件内容'),
    occurredAt: optionalText(data.occurredAt),
    placeId: optionalText(data.placeId),
    participants: normalizeParticipants(data.participants),
    result: optionalText(data.result),
    note: optionalText(data.note),
  }
}

export function normalizeRoleViewData(input) {
  const data = input && typeof input === 'object' ? input : {}
  return {
    ownerId: requiredText(data.ownerId ?? data.characterId ?? data.character, '角色实体'),
    about: requiredText(data.about, '关于'),
    awareness: optionalText(data.awareness),
    attitude: optionalText(data.attitude),
    sourceRefs: normalizeList(data.sourceRefs),
    note: optionalText(data.note),
  }
}

export function normalizeProfileData(input) {
  const data = input && typeof input === 'object' ? input : {}
  if (!PROFILE_CATEGORIES.includes(data.category)) {
    throw codedError('INVALID_ARGUMENT', '人物档案类别无效')
  }
  return {
    ownerId: requiredText(data.ownerId ?? data.entityId, '角色实体'),
    category: data.category,
    text: requiredText(data.text, '内容'),
  }
}

export function normalizePlaceRuleData(input) {
  const data = input && typeof input === 'object' ? input : {}
  return {
    ownerId: requiredText(data.ownerId, '地点实体'),
    title: requiredText(data.title, '规则标题'),
    text: requiredText(data.text, '规则内容'),
    note: optionalText(data.note),
  }
}

export function normalizeItemData(input) {
  const data = input && typeof input === 'object' ? input : {}
  return {
    ownerId: requiredText(data.ownerId, '角色实体'),
    name: requiredText(data.name, '物品名'),
    quantity: optionalText(data.quantity),
    note: optionalText(data.note),
  }
}

// §59 本局四类：字段对齐世界书侧记录形态，便于记忆页复用同一套编辑表单。
// entityRefs 引用世界书基线里的实体标识，作为文本保存，不做本局实体存在性校验。
export function normalizeLatentSettingData(input) {
  const data = input && typeof input === 'object' ? input : {}
  return {
    title: requiredText(data.title, '条件设定标题'),
    text: requiredText(data.text, '条件设定内容'),
    condition: optionalText(data.condition),
    entityRefs: normalizeList(data.entityRefs),
    note: optionalText(data.note),
    uncertain: data.uncertain === true,
  }
}

export function normalizePresetNodeData(input) {
  const data = input && typeof input === 'object' ? input : {}
  return {
    title: requiredText(data.title, '预设节点标题'),
    text: requiredText(data.text, '预设节点内容'),
    timeAnchor: optionalText(data.timeAnchor),
    trigger: optionalText(data.trigger),
    entityRefs: normalizeList(data.entityRefs),
    dependsOn: normalizeList(data.dependsOn),
    branch: optionalText(data.branch),
    note: optionalText(data.note),
    uncertain: data.uncertain === true,
  }
}

export function normalizeConditionGroupData(input) {
  const data = input && typeof input === 'object' ? input : {}
  const cases = []
  const seen = new Set()
  for (const item of Array.isArray(data.cases) ? data.cases : []) {
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    cases.push({ id, text: optionalText(item.text) })
  }
  const refs = []
  for (const ref of Array.isArray(data.refs) ? data.refs : []) {
    if (!ref || typeof ref !== 'object' || typeof ref.kind !== 'string' || !ref.kind.trim()) continue
    if (ref.kind === 'conditionCase') {
      const groupId = typeof ref.groupId === 'string' ? ref.groupId.trim() : ''
      const caseId = typeof ref.caseId === 'string' ? ref.caseId.trim() : ''
      if (groupId && caseId) refs.push({ kind: 'conditionCase', groupId, caseId })
    } else if (typeof ref.id === 'string' && ref.id.trim()) {
      refs.push({ kind: ref.kind.trim(), id: ref.id.trim() })
    }
  }
  const result = {
    title: requiredText(data.title, '条件变体组标题'),
    uncertain: data.uncertain === true,
    cases,
  }
  if (refs.length) result.refs = refs
  return result
}

export function normalizeStoryRuleData(input) {
  const data = input && typeof input === 'object' ? input : {}
  return {
    title: requiredText(data.title, '规则标题'),
    kind: data.kind === 'runtime' ? 'runtime' : 'entry',
    text: requiredText(data.text, '规则正文'),
    trigger: optionalText(data.trigger),
    note: optionalText(data.note),
  }
}

// 本局对世界书基线记录的覆盖/隐藏：不修改基线本身，只在本局存一份覆盖内容或隐藏标记。
export function normalizeBaselineOverrideData(input) {
  const data = input && typeof input === 'object' ? input : {}
  const baselineId = requiredText(data.baselineId, '基线标识')
  if (FORBIDDEN_RECORD_IDS.has(baselineId)) throw codedError('INVALID_ARGUMENT', '基线标识无效')
  const kind = requiredText(data.kind, '记录类型')
  if (!BASELINE_RECORD_KINDS.includes(kind)) throw codedError('INVALID_ARGUMENT', '覆盖的记录类型无效')
  const recordId = requiredText(data.recordId, '记录标识')
  if (FORBIDDEN_RECORD_IDS.has(recordId)) throw codedError('INVALID_ARGUMENT', '记录标识无效')
  const action = data.action === 'delete' ? 'delete' : 'update'
  if (action === 'update' && (!data.data || typeof data.data !== 'object' || Array.isArray(data.data))) {
    throw codedError('INVALID_ARGUMENT', '覆盖内容格式无效')
  }
  return {
    baselineId,
    kind,
    recordId,
    action,
    data: action === 'update' ? JSON.parse(JSON.stringify(data.data)) : {},
  }
}

function normalizeKindData(kind, data) {
  if (kind === 'entity') return normalizeEntityData(data)
  if (kind === 'fact') return normalizeFactData(data)
  if (kind === 'event') return normalizeEventData(data)
  if (kind === 'roleView') return normalizeRoleViewData(data)
  if (kind === 'profileVariable') return normalizeProfileData(data)
  if (kind === 'placeRule') return normalizePlaceRuleData(data)
  if (kind === 'item') return normalizeItemData(data)
  if (kind === 'latentSetting') return normalizeLatentSettingData(data)
  if (kind === 'presetNode') return normalizePresetNodeData(data)
  if (kind === 'conditionGroup') return normalizeConditionGroupData(data)
  if (kind === 'storyRule') return normalizeStoryRuleData(data)
  if (kind === 'baselineOverride') return normalizeBaselineOverrideData(data)
  throw codedError('INVALID_ARGUMENT', `不支持的记录类型：${String(kind)}`)
}

export function activeVersion(record) {
  if (!record || typeof record !== 'object' || record.activeRev == null) return null
  return (Array.isArray(record.versions) ? record.versions : [])
    .find(version => version && typeof version === 'object' && version.rev === record.activeRev) || null
}

function latestVersion(record) {
  const versions = Array.isArray(record?.versions) ? record.versions.filter(item => item && typeof item === 'object') : []
  return versions.length ? versions[versions.length - 1] : null
}

function activeEntity(store, id) {
  const record = store.manual.records[id]
  const version = activeVersion(record)
  return version && version.kind === 'entity' ? version : null
}

function entityRecordOf(store, id) {
  const record = store.manual.records[id]
  if (!record || typeof record !== 'object') return null
  const version = activeVersion(record) || latestVersion(record)
  return version && version.kind === 'entity' ? record : null
}

function activeChildren(store, ownerId, kinds) {
  const result = []
  for (const record of Object.values(store.manual.records)) {
    if (!record || typeof record !== 'object') continue
    const version = activeVersion(record)
    if (!version || !kinds.includes(version.kind)) continue
    if (version.data?.ownerId === ownerId) result.push(version.kind)
  }
  return result
}

function assertEntityTypeAllowed(store, id, entityType) {
  const types = Array.isArray(entityType) ? entityType : [entityType]
  for (const kind of activeChildren(store, id, Object.keys(OWNED_KINDS))) {
    if (!types.includes(OWNED_KINDS[kind])) {
      throw codedError('INVALID_ARGUMENT', '该实体仍被要求其他实体类型的子记录引用，不能改为该类型')
    }
  }
  if (!types.includes('place')) {
    for (const record of Object.values(store.manual.records)) {
      const version = activeVersion(record)
      if (version && version.kind === 'event' && version.data?.placeId === id) {
        throw codedError('INVALID_ARGUMENT', '该实体仍被事件引用为地点，不能改为非地点类型')
      }
    }
  }
}

function assertActiveEntities(store, ids, label) {
  for (const id of ids) {
    if (!activeEntity(store, id)) {
      throw codedError('INVALID_ARGUMENT', `${label}不存在或已删除：${id}`)
    }
  }
}

function assertOwner(store, kind, ownerId) {
  const required = OWNED_KINDS[kind]
  if (!required) return
  const entity = activeEntity(store, ownerId)
  if (!entity) throw codedError('INVALID_ARGUMENT', `所属实体不存在或已删除：${ownerId}`)
  if (!entityTypesOfData(entity.data).includes(required)) {
    throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}必须归属${required === 'person' ? '人物' : '地点'}实体`)
  }
}

function assertReferences(store, kind, data) {
  if (kind === 'fact') {
    assertActiveEntities(store, Array.isArray(data.entityRefs) ? data.entityRefs : [], '关联实体')
    assertActiveEntities(store, (data.participants || []).map(item => item.entityId), '参与实体')
  } else if (kind === 'event') {
    if (data.placeId) {
      const place = activeEntity(store, data.placeId)
      if (!place) throw codedError('INVALID_ARGUMENT', `地点实体不存在或已删除：${data.placeId}`)
      if (!entityTypesOfData(place.data).includes('place')) throw codedError('INVALID_ARGUMENT', '事件的 placeId 必须指向地点实体')
    }
    assertActiveEntities(store, (data.participants || []).map(item => item.entityId), '参与实体')
  } else if (OWNED_KINDS[kind]) {
    assertOwner(store, kind, data.ownerId)
  }
}

function assertRestoreReferences(store, kind, data) {
  if (kind === 'fact') {
    for (const id of Array.isArray(data?.entityRefs) ? data.entityRefs : []) {
      if (!entityRecordOf(store, id)) throw codedError('INVALID_ARGUMENT', `关联实体不存在：${id}`)
    }
    for (const item of Array.isArray(data?.participants) ? data.participants : []) {
      if (!entityRecordOf(store, item?.entityId)) throw codedError('INVALID_ARGUMENT', `参与实体不存在：${item?.entityId}`)
    }
  } else if (kind === 'event') {
    if (data?.placeId) {
      const record = entityRecordOf(store, data.placeId)
      if (!record) throw codedError('INVALID_ARGUMENT', `地点实体不存在：${data.placeId}`)
      const active = activeVersion(record)
      if (active && !entityTypesOfData(active.data).includes('place')) {
        throw codedError('INVALID_ARGUMENT', '事件的 placeId 必须指向地点实体')
      }
    }
    for (const item of Array.isArray(data?.participants) ? data.participants : []) {
      if (!entityRecordOf(store, item?.entityId)) throw codedError('INVALID_ARGUMENT', `参与实体不存在：${item?.entityId}`)
    }
  } else if (OWNED_KINDS[kind]) {
    const record = entityRecordOf(store, data?.ownerId)
    if (!record) throw codedError('INVALID_ARGUMENT', `所属实体不存在：${data?.ownerId}`)
    const active = activeVersion(record)
    if (active && !entityTypesOfData(active.data).includes(OWNED_KINDS[kind])) {
      throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}必须归属${OWNED_KINDS[kind] === 'person' ? '人物' : '地点'}实体`)
    }
  }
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

function maxRevision(record) {
  let maxRev = 0
  for (const version of Array.isArray(record.versions) ? record.versions : []) {
    if (Number.isInteger(version?.rev) && version.rev > maxRev) maxRev = version.rev
  }
  return maxRev
}

function makeOperation(store, action, targetId, fromRev, toRev, at, extra = {}) {
  return {
    seq: store.manual.nextSeq,
    at,
    action,
    targetId,
    fromRev,
    toRev,
    ...extra,
  }
}

// 把一个操作应用到状态上；根与按轮增量共用这一条重放路径。
export function applyOperation(store, op) {
  if (!op || typeof op !== 'object') throw codedError('INVALID_STORE', '操作不是对象')
  const seq = Number(op.seq)
  if (!Number.isSafeInteger(seq) || seq < 1) throw codedError('INVALID_STORE', '操作序号无效')
  if (seq !== store.manual.nextSeq) {
    throw codedError('INVALID_STORE', `操作序号不连续：期望 ${store.manual.nextSeq}，实际 ${seq}`)
  }
  const records = store.manual.records
  const record = records[op.targetId]
  if (op.action === 'add') {
    if (record) throw codedError('INVALID_STORE', `重复新增记录：${String(op.targetId)}`)
    assertOperationVersion(op.version, op.targetId)
    if (op.version.rev !== 1) throw codedError('INVALID_STORE', '新增操作的版本号必须为 1')
    records[op.targetId] = { kind: op.version.kind, versions: [clone(op.version)], activeRev: op.version.rev }
  } else if (op.action === 'edit') {
    if (!record) throw codedError('INVALID_STORE', `修改的记录不存在：${String(op.targetId)}`)
    assertOperationVersion(op.version, op.targetId)
    if (op.version.kind !== record.kind) throw codedError('INVALID_STORE', '修改版本类型不符')
    if (op.version.rev !== maxRevision(record) + 1) throw codedError('INVALID_STORE', '修改版本号不连续')
    record.versions.push(clone(op.version))
    record.activeRev = op.version.rev
  } else if (op.action === 'retire') {
    if (!record) throw codedError('INVALID_STORE', `删除的记录不存在：${String(op.targetId)}`)
    record.activeRev = null
  } else if (op.action === 'restore') {
    if (!record) throw codedError('INVALID_STORE', `恢复的记录不存在：${String(op.targetId)}`)
    const exists = (Array.isArray(record.versions) ? record.versions : [])
      .some(version => version && typeof version === 'object' && version.rev === op.toRev)
    if (!exists) throw codedError('INVALID_STORE', `恢复的目标版本不存在：${String(op.toRev)}`)
    record.activeRev = op.toRev
  } else if (op.action === 'convert') {
    if (!record) throw codedError('INVALID_STORE', `转换的记录不存在：${String(op.targetId)}`)
    assertOperationVersion(op.version, op.targetId)
    if (op.version.rev !== maxRevision(record) + 1) throw codedError('INVALID_STORE', '转换版本号不连续')
    record.kind = op.version.kind
    record.versions.push(clone(op.version))
    record.activeRev = op.version.rev
  } else {
    throw codedError('INVALID_STORE', `不支持的操作：${String(op.action)}`)
  }
  store.manual.operations.push({
    seq,
    at: op.at,
    action: op.action,
    targetId: op.targetId,
    fromRev: op.fromRev,
    toRev: op.toRev,
    ...(Number.isInteger(op.turn) ? { turn: op.turn } : {}),
  })
  store.manual.nextSeq = seq + 1
  return store
}

function assertOperationVersion(version, targetId) {
  if (!version || typeof version !== 'object') throw codedError('INVALID_STORE', '操作缺少版本')
  if (version.id !== targetId) throw codedError('INVALID_STORE', '版本 id 与操作目标不符')
  if (!RECORD_KINDS.includes(version.kind)) throw codedError('INVALID_STORE', '版本记录类型无效')
  if (!Number.isSafeInteger(version.rev) || version.rev < 1) throw codedError('INVALID_STORE', '版本号无效')
}

export function applyTurnIncrement(store, increment) {
  const normalized = normalizeTurnIncrement(increment)
  const epoch = Number.isSafeInteger(store?.epoch) ? store.epoch : 1
  if (normalized.epoch !== epoch) {
    throw codedError('STALE_EPOCH', `按轮增量代次与当前世界不符：增量代次 ${normalized.epoch}，当前代次 ${epoch}`)
  }
  for (const op of normalized.ops) applyOperation(store, op)
  return store
}

function normKindGuard(kind) {
  if (!RECORD_KINDS.includes(kind)) throw codedError('INVALID_ARGUMENT', `不支持的记录类型：${String(kind)}`)
}

export function addRecord(store, kind, rawData, at, id) {
  normKindGuard(kind)
  const recordId = id || `${RECORD_ID_PREFIX[kind]}_${randomUUID()}`
  if (store.manual.records[recordId]) throw codedError('ALREADY_EXISTS', '记录 id 已存在')
  const timestamp = nowIso(at)
  const data = normalizeKindData(kind, rawData)
  assertReferences(store, kind, data)
  if (kind === 'entity') assertEntityTypeAllowed(store, recordId, data.types)
  const version = { id: recordId, rev: 1, kind, data, source: manualSource(), createdAt: timestamp }
  const op = makeOperation(store, 'add', recordId, null, 1, timestamp, { version })
  applyOperation(store, op)
  return { store, id: recordId, revision: 1, op }
}

export function editRecord(store, id, rawData, baseRev, at, expectedKind) {
  const record = getRecord(store, id)
  if (expectedKind !== undefined && record.kind !== expectedKind) {
    throw codedError('INVALID_ARGUMENT', '记录类型不符')
  }
  requireRevision(record, baseRev)
  const timestamp = nowIso(at)
  const revision = maxRevision(record) + 1
  const data = normalizeKindData(record.kind, rawData)
  assertReferences(store, record.kind, data)
  if (record.kind === 'entity') assertEntityTypeAllowed(store, id, data.types)
  const version = { id, rev: revision, kind: record.kind, data, source: manualSource(), createdAt: timestamp }
  const op = makeOperation(store, 'edit', id, baseRev, revision, timestamp, { version })
  applyOperation(store, op)
  return { store, id, revision, op }
}

export function retireRecord(store, id, baseRev, at, expectedKind) {
  const record = getRecord(store, id)
  if (expectedKind !== undefined && record.kind !== expectedKind) {
    throw codedError('INVALID_ARGUMENT', '记录类型不符')
  }
  requireRevision(record, baseRev)
  const timestamp = nowIso(at)
  const op = makeOperation(store, 'retire', id, baseRev, null, timestamp)
  applyOperation(store, op)
  return { store, id, revision: null, op }
}

export function restoreRecord(store, id, rev, at, expectedActiveRev, expectedKind) {
  const record = getRecord(store, id)
  if (expectedKind !== undefined && record.kind !== expectedKind) {
    throw codedError('INVALID_ARGUMENT', '记录类型不符')
  }
  if (expectedActiveRev !== undefined && record.activeRev !== expectedActiveRev) {
    throw codedError('REVISION_CONFLICT', '记录已被修改，请刷新后再试')
  }
  const version = (Array.isArray(record.versions) ? record.versions : [])
    .find(item => item && typeof item === 'object' && item.rev === rev)
  if (!version) throw codedError('NOT_FOUND', '目标版本不存在')
  if (version.kind !== record.kind) throw codedError('INVALID_ARGUMENT', '该历史版本类型与记录当前类型不符，不能直接恢复')
  if (record.activeRev === rev) throw codedError('ALREADY_ACTIVE', '该版本已经是当前版本')
    if (record.kind === 'entity') assertEntityTypeAllowed(store, id, entityTypesOfData(version.data))
  assertRestoreReferences(store, record.kind, version.data)
  const timestamp = nowIso(at)
  const op = makeOperation(store, 'restore', id, record.activeRev, rev, timestamp)
  applyOperation(store, op)
  return { store, id, revision: rev, op }
}

// 普通物品转成关键物品实体：保留原 id 与版本历史，追加一个 entity 版本，
// 同时自动补一条“持有者—物品”关系事实（两者都是事实），并记下转换操作。
export function promoteItem(store, id, baseRev, at) {
  const record = getRecord(store, id)
  if (record.kind !== 'item') throw codedError('INVALID_ARGUMENT', '只有普通物品可以转为关键物品实体')
  requireRevision(record, baseRev)
  const item = activeVersion(record)
  if (!item) throw codedError('INVALID_ARGUMENT', '物品已删除，不能转换')
  const owner = activeEntity(store, item.data.ownerId)
  if (!owner) throw codedError('INVALID_ARGUMENT', '所属人物实体不存在或已删除，请先恢复再升为关键物品')
  const timestamp = nowIso(at)
  const revision = maxRevision(record) + 1
    const data = { entityType: 'object', types: ['object'], name: item.data.name, aliases: [], note: item.data.note || '' }
  assertReferences(store, 'entity', data)
  assertEntityTypeAllowed(store, id, data.entityType)
  const version = { id, rev: revision, kind: 'entity', data, source: manualSource(), createdAt: timestamp }
  const op = makeOperation(store, 'convert', id, baseRev, revision, timestamp, { version })
  applyOperation(store, op)
  const relationData = normalizeFactData({
    category: 'relation',
    title: '持有',
    text: `${owner?.data?.name || '某人'}持有${item.data.name}`,
    relationType: '持有',
    participants: [
      { entityId: item.data.ownerId, role: '持有者' },
      { entityId: id, role: '物品' },
    ],
    note: '由普通物品升为关键物品时自动建立',
  })
  const added = addRecord(store, 'fact', relationData, timestamp)
  return { store, id, revision, op, ops: [op, added.op], relationId: added.id }
}
