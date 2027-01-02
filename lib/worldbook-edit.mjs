// 世界书基线的通用记录编辑：纯数据校验与变换，不读写宿主。

import {
  normalizeEntityType,
  normalizeFactCategory,
  normalizeWorldbookRefs,
  refreshWorldbookParsedEvidence,
  resolveWorldbookRef,
  worldbookRefTargetLabel,
} from './worldbook.mjs'

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const str = value => typeof value === 'string' ? value.trim() : (value === undefined || value === null ? '' : String(value).trim())
const unique = values => [...new Set(values.filter(value => value !== undefined && value !== null && value !== '').map(String))]

const KIND_COLLECTIONS = Object.freeze({
  entity: 'entities',
  fact: 'facts',
  event: 'events',
  roleView: 'roleViews',
  latentSetting: 'latentSettings',
  presetNode: 'presetNodes',
  conditionGroup: 'conditionGroups',
  rule: 'rules',
})
const ID_KEYS = Object.freeze({
  entity: 'key', fact: 'id', event: 'id', roleView: 'id',
  latentSetting: 'id', presetNode: 'id', conditionGroup: 'id', rule: 'id',
})
const KIND_LABELS = Object.freeze({
  entity: '实体', fact: '事实', event: '事件', roleView: '角色视角',
  latentSetting: '条件设定', presetNode: '预设节点', conditionGroup: '条件变体组', rule: '规则',
})
const ID_PREFIX = Object.freeze({
  fact: 'fact_manual', event: 'event_manual', roleView: 'view_manual',
  latentSetting: 'latent_manual', presetNode: 'preset_manual', rule: 'rule:manual',
})
const EDITABLE_KINDS = new Set(Object.keys(KIND_COLLECTIONS))
const NO_ADD_KINDS = new Set(['conditionGroup'])

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function normalizeOperationKind(value) {
  const key = str(value)
  const map = {
    entities: 'entity', entity: 'entity',
    facts: 'fact', fact: 'fact',
    events: 'event', event: 'event',
    roleViews: 'roleView', roleView: 'roleView', view: 'roleView',
    latentSettings: 'latentSetting', latentSetting: 'latentSetting',
    presetNodes: 'presetNode', presetNode: 'presetNode',
    conditionGroups: 'conditionGroup', conditionGroup: 'conditionGroup',
    rules: 'rule', rule: 'rule',
  }
  return map[key] || key
}

function listOfStrings(value, label, { splitText = false } = {}) {
  if (value === undefined || value === null) return []
  const source = Array.isArray(value)
    ? value
    : (splitText && typeof value === 'string' ? value.split(/[,，、\n]/) : [value])
  const out = []
  const seen = new Set()
  for (const item of source) {
    if (item === undefined || item === null) continue
    const text = str(item)
    if (!text || seen.has(text)) continue
    seen.add(text)
    out.push(text)
  }
  if (!Array.isArray(value) && typeof value !== 'string') {
    throw codedError('INVALID_ARGUMENT', `${label}格式无效`)
  }
  return out
}

function normalizeSources(value, entryRefs, label) {
  const sources = listOfStrings(value, `${label}的来源`)
  for (const ref of sources) {
    if (!entryRefs.has(ref)) throw codedError('INVALID_ARGUMENT', `${label}的来源条目不存在：${ref}`)
  }
  return sources
}

function normalizeParticipants(value, label, entityMap) {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw codedError('INVALID_ARGUMENT', `${label}的参与者格式无效`)
  const out = []
  const seen = new Set()
  for (const item of value) {
    const raw = typeof item === 'string' ? { entityRef: item } : item
    if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', `${label}的参与者格式无效`)
    const ref = str(raw.entityRef ?? raw.entityId ?? raw.entity ?? raw.key ?? raw.name)
    if (!ref) continue
    if (!entityMap.has(ref)) throw codedError('INVALID_ARGUMENT', `${label}引用的实体不存在：${ref}`)
    const role = str(raw.role)
    const dedupe = `${ref}\u0000${role}`
    if (seen.has(dedupe)) continue
    seen.add(dedupe)
    out.push({ entityRef: ref, role })
  }
  return out
}

function normalizeEntityRefs(value, entityMap, label) {
  const refs = listOfStrings(value, `${label}的关联实体`)
  for (const ref of refs) {
    if (!entityMap.has(ref)) throw codedError('INVALID_ARGUMENT', `${label}引用的实体不存在：${ref}`)
  }
  return refs
}

function entityTypeList(record) {
  const types = []
  for (const value of [...(Array.isArray(record?.types) ? record.types : []), record?.entityType]) {
    const type = normalizeEntityType(value)
    if (type && !types.includes(type)) types.push(type)
  }
  return types
}

function normalizeRecordRefs(value, label) {
  const result = normalizeWorldbookRefs(value)
  if (result.errors.length) throw codedError('INVALID_ARGUMENT', `${label}的引用无效：${result.errors[0]}`)
  return result.refs
}

function normalizeEntityRecord(raw, existing, ctx) {
  if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', '实体内容格式无效')
  const name = str(raw.name)
  if (!name) throw codedError('INVALID_ARGUMENT', '实体名称不能为空')
  const types = entityTypeList(raw)
  if (!types.length) throw codedError('INVALID_ARGUMENT', '实体至少需要一个有效类型')
  const aliases = listOfStrings(raw.aliases, '实体别名', { splitText: true }).filter(alias => alias !== name)
  const sources = normalizeSources(raw.sources, ctx.entryRefs, '实体')
  let key = existing?.key || `${types[0]}:${name}`
  if (existing && raw.key !== undefined && str(raw.key) !== existing.key) {
    throw codedError('INVALID_ARGUMENT', '实体标识不可修改')
  }
  if (!existing && ctx.entityMap.has(key)) throw codedError('INVALID_ARGUMENT', `实体已存在：${key}`)
  const record = {
    key,
    entityType: types[0],
    types,
    name,
    aliases,
    note: str(raw.note),
    sources,
    uncertain: raw.uncertain === true,
  }
  if (!sources.length) record.manual = true
  return record
}

function normalizeFactRecord(raw, existing, ctx) {
  if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', '事实内容格式无效')
  const category = normalizeFactCategory(raw.category)
  if (!category) throw codedError('INVALID_ARGUMENT', '事实类别无效')
  const title = str(raw.title)
  const text = str(raw.text)
  const refs = normalizeRecordRefs(raw.refs, '事实')
  if (!title) throw codedError('INVALID_ARGUMENT', '事实标题不能为空')
  const referenceOnly = category === 'profile' && refs.length > 0
  if (!text && !referenceOnly) throw codedError('INVALID_ARGUMENT', '事实标题和内容不能为空')
  const participants = normalizeParticipants(raw.participants, '事实', ctx.entityMap)
  const relationType = str(raw.relationType)
  let entityRefs = []
  if (category === 'relation') {
    const distinct = unique(participants.map(item => item.entityRef))
    if (!relationType) throw codedError('INVALID_ARGUMENT', '关系事实需要填写关系类型')
    if (distinct.length < 2) throw codedError('INVALID_ARGUMENT', '关系事实需要至少两个不同的参与实体')
    entityRefs = distinct
  } else {
    entityRefs = normalizeEntityRefs(raw.entityRefs, ctx.entityMap, '事实')
    for (const part of participants) {
      if (!entityRefs.includes(part.entityRef)) entityRefs.push(part.entityRef)
    }
    if (category === 'profile') {
      const hasPerson = entityRefs.some(ref => {
        const entity = ctx.entityMap.get(ref)
        return entity && entity.types.includes('person')
      })
      if (!hasPerson) throw codedError('INVALID_ARGUMENT', '人物档案必须关联人物实体')
    }
  }
  const sources = normalizeSources(raw.sources, ctx.entryRefs, '事实')
  const record = {
    id: existing?.id || str(raw.id),
    category,
    title,
    text,
    entityRefs,
    relationType: category === 'relation' ? relationType : '',
    participants,
    validFrom: str(raw.validFrom),
    validTo: str(raw.validTo),
    note: str(raw.note),
    sources,
    uncertain: raw.uncertain === true,
  }
  if (refs.length) record.refs = refs
  if (!sources.length) record.manual = true
  return record
}

function normalizeEventRecord(raw, existing, ctx) {
  if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', '事件内容格式无效')
  const title = str(raw.title)
  const text = str(raw.text)
  if (!title || !text) throw codedError('INVALID_ARGUMENT', '事件标题和内容不能为空')
  const placeRef = str(raw.placeRef)
  if (placeRef) {
    const entity = ctx.entityMap.get(placeRef)
    if (!entity) throw codedError('INVALID_ARGUMENT', `事件地点实体不存在：${placeRef}`)
    if (!entity.types.includes('place')) throw codedError('INVALID_ARGUMENT', `事件地点不是地点实体：${placeRef}`)
  }
  const participants = normalizeParticipants(raw.participants, '事件', ctx.entityMap)
  const sources = normalizeSources(raw.sources, ctx.entryRefs, '事件')
  const record = {
    id: existing?.id || str(raw.id),
    title,
    text,
    occurredAt: str(raw.occurredAt),
    placeRef,
    participants,
    result: str(raw.result),
    note: str(raw.note),
    sources,
    uncertain: raw.uncertain === true,
  }
  if (!sources.length) record.manual = true
  return record
}

function normalizeRoleViewRecord(raw, existing, ctx) {
  if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', '角色视角内容格式无效')
  const ownerRef = str(raw.ownerRef ?? raw.owner)
  const owner = ctx.entityMap.get(ownerRef)
  if (!owner) throw codedError('INVALID_ARGUMENT', `角色视角所有者不存在：${ownerRef}`)
  if (!owner.types.includes('person')) throw codedError('INVALID_ARGUMENT', '角色视角所有者必须是人物实体')
  const about = str(raw.about)
  if (!about) throw codedError('INVALID_ARGUMENT', '角色视角需要填写命题')
  const targetKind = str(raw.targetKind)
  const targetId = str(raw.targetId)
  if (Boolean(targetKind) !== Boolean(targetId)) throw codedError('INVALID_ARGUMENT', '角色视角链接目标需要同时选择类型与对象')
  const sources = normalizeSources(raw.sources, ctx.entryRefs, '角色视角')
  const record = {
    id: existing?.id || str(raw.id),
    ownerRef,
    about,
    awareness: str(raw.awareness) || '知道',
    targetKind,
    targetId,
    sources,
    uncertain: raw.uncertain === true,
  }
  if (raw.attitude !== undefined || existing?.attitude !== undefined) record.attitude = str(raw.attitude)
  if (raw.note !== undefined || existing?.note !== undefined) record.note = str(raw.note)
  if (!sources.length) record.manual = true
  return record
}

function normalizeLatentRecord(raw, existing, ctx) {
  if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', '条件设定内容格式无效')
  const title = str(raw.title)
  const text = str(raw.text)
  if (!title || !text) throw codedError('INVALID_ARGUMENT', '条件设定标题和内容不能为空')
  const entityRefs = normalizeEntityRefs(raw.entityRefs, ctx.entityMap, '条件设定')
  const sources = normalizeSources(raw.sources, ctx.entryRefs, '条件设定')
  const record = {
    id: existing?.id || str(raw.id),
    title,
    text,
    condition: str(raw.condition),
    entityRefs,
    sources,
    uncertain: raw.uncertain === true,
  }
  if (raw.note !== undefined || existing?.note !== undefined) record.note = str(raw.note)
  if (!sources.length) record.manual = true
  return record
}

function normalizePresetRecord(raw, existing, ctx) {
  if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', '预设节点内容格式无效')
  const title = str(raw.title)
  const text = str(raw.text)
  if (!title || !text) throw codedError('INVALID_ARGUMENT', '预设节点标题和内容不能为空')
  const entityRefs = normalizeEntityRefs(raw.entityRefs, ctx.entityMap, '预设节点')
  const sources = normalizeSources(raw.sources, ctx.entryRefs, '预设节点')
  const record = {
    id: existing?.id || str(raw.id),
    title,
    text,
    timeAnchor: str(raw.timeAnchor),
    trigger: str(raw.trigger),
    entityRefs,
    dependsOn: listOfStrings(raw.dependsOn, '预设节点依赖'),
    branch: str(raw.branch),
    state: str(raw.state) || existing?.state || 'untriggered',
    sources,
    uncertain: raw.uncertain === true,
  }
  if (raw.note !== undefined || existing?.note !== undefined) record.note = str(raw.note)
  if (!sources.length) record.manual = true
  return record
}

function updateConditionGroupRecord(existing, data) {
  if (!isPlainObject(data)) throw codedError('INVALID_ARGUMENT', '条件变体组内容格式无效')
  const allowed = new Set(['title', 'uncertain', 'cases', 'refs'])
  for (const key of Object.keys(data)) {
    if (key === 'id' && str(data.id) === existing.id) continue
    if (!allowed.has(key)) throw codedError('INVALID_ARGUMENT', '条件变体组暂只允许修改标题、存疑标记、分支正文和引用')
    if (key === 'cases') continue
  }
  if (data.id !== undefined && str(data.id) !== existing.id) {
    throw codedError('INVALID_ARGUMENT', '条件变体组标识不可修改')
  }
  const next = clone(existing)
  if (Object.prototype.hasOwnProperty.call(data, 'title')) {
    const title = str(data.title)
    if (!title) throw codedError('INVALID_ARGUMENT', '条件变体组标题不能为空')
    next.title = title
  }
  if (Object.prototype.hasOwnProperty.call(data, 'uncertain')) {
    if (typeof data.uncertain !== 'boolean') throw codedError('INVALID_ARGUMENT', '条件变体组存疑标记必须是布尔值')
    next.uncertain = data.uncertain
  }
  if (Object.prototype.hasOwnProperty.call(data, 'refs')) {
    const refs = normalizeRecordRefs(data.refs, '条件变体组')
    if (refs.length) next.refs = refs
    else delete next.refs
  }
  if (Object.prototype.hasOwnProperty.call(data, 'cases')) {
    if (!Array.isArray(data.cases)) throw codedError('INVALID_ARGUMENT', '条件变体组分支格式无效')
    const byId = new Map((Array.isArray(next.cases) ? next.cases : []).map(item => [item.id, item]))
    for (const change of data.cases) {
      if (!isPlainObject(change)) throw codedError('INVALID_ARGUMENT', '条件变体组分支修改格式无效')
      const id = str(change.id)
      const extra = Object.keys(change).filter(key => !['id', 'text'].includes(key))
      if (extra.length) throw codedError('INVALID_ARGUMENT', '条件变体组分支暂只允许修改正文')
      const target = byId.get(id)
      if (!target) throw codedError('INVALID_ARGUMENT', `条件分支不存在：${id}`)
      const text = str(change.text)
      if (!text) throw codedError('INVALID_ARGUMENT', '条件分支正文不能为空')
      target.text = text
    }
  }
  return next
}

function normalizeRuleRecord(raw, existing, ctx) {
  if (!isPlainObject(raw)) throw codedError('INVALID_ARGUMENT', '规则内容格式无效')
  const title = str(raw.title)
  const text = str(raw.text)
  if (!title || !text) throw codedError('INVALID_ARGUMENT', '规则标题和正文不能为空')
  const kind = raw.kind === 'runtime' ? 'runtime' : 'entry'
  const sources = normalizeSources(raw.sources, ctx.entryRefs, '规则')
  const record = {
    id: existing?.id || str(raw.id),
    title,
    kind,
    text,
    trigger: str(raw.trigger),
    sources,
  }
  if (raw.note !== undefined || existing?.note !== undefined) record.note = str(raw.note)
  if (raw.manual === true || !sources.length) record.manual = true
  return record
}

function allocateId(list, idKey, prefix) {
  const used = new Set(list.map(item => itemFromId(item, idKey)).filter(Boolean))
  for (let index = 1; index < 100000; index += 1) {
    const candidate = `${prefix}_${index}`
    if (!used.has(candidate)) return candidate
  }
  throw codedError('INVALID_ARGUMENT', '无法生成记录标识')
}

function itemFromId(item, idKey) {
  return item && typeof item[idKey] === 'string' ? item[idKey] : ''
}

function buildEntitiesMap(parsed) {
  const map = new Map()
  for (const entity of Array.isArray(parsed?.entities) ? parsed.entities : []) {
    if (!entity || typeof entity.key !== 'string' || !entity.key) continue
    const types = entityTypeList(entity)
    map.set(entity.key, { key: entity.key, types, name: entity.name })
  }
  return map
}

function validateReferences(parsed) {
  const entityMap = buildEntitiesMap(parsed)
  const requireEntity = (ref, label) => {
    if (!entityMap.has(ref)) throw codedError('INVALID_ARGUMENT', `${label}引用的实体不存在：${ref}`)
  }
  for (const fact of parsed.facts || []) {
    for (const ref of fact.entityRefs || []) requireEntity(ref, `事实「${fact.title || fact.id}」`)
    for (const part of fact.participants || []) requireEntity(part.entityRef, `事实「${fact.title || fact.id}」`)
  }
  for (const event of parsed.events || []) {
    if (event.placeRef) {
      if (!entityMap.has(event.placeRef)) throw codedError('INVALID_ARGUMENT', `事件「${event.title || event.id}」的地点不存在：${event.placeRef}`)
      if (!entityMap.get(event.placeRef).types.includes('place')) throw codedError('INVALID_ARGUMENT', `事件「${event.title || event.id}」的地点不是地点实体：${event.placeRef}`)
    }
    for (const part of event.participants || []) requireEntity(part.entityRef, `事件「${event.title || event.id}」`)
  }
  for (const view of parsed.roleViews || []) {
    if (view.ownerRef) requireEntity(view.ownerRef, `角色视角「${view.about || view.id}」`)
    if (view.targetKind || view.targetId) {
      const collection = KIND_COLLECTIONS[view.targetKind === 'latentSetting' ? 'latentSetting' : view.targetKind]
      if (!['fact', 'event', 'latentSetting', 'presetNode'].includes(view.targetKind) || !collection) {
        throw codedError('INVALID_ARGUMENT', `角色视角「${view.about || view.id}」的链接目标类型无效`)
      }
      const list = Array.isArray(parsed[collection]) ? parsed[collection] : []
      if (!list.some(item => item && item.id === view.targetId)) {
        throw codedError('INVALID_ARGUMENT', `角色视角「${view.about || view.id}」的链接目标不存在：${view.targetId}`)
      }
    }
  }
  for (const item of parsed.latentSettings || []) {
    for (const ref of item.entityRefs || []) requireEntity(ref, `条件设定「${item.title || item.id}」`)
  }
  for (const item of parsed.presetNodes || []) {
    for (const ref of item.entityRefs || []) requireEntity(ref, `预设节点「${item.title || item.id}」`)
  }
  for (const group of parsed.conditionGroups || []) {
    for (const branch of group.cases || []) {
      for (const ref of branch.entityRefs || []) requireEntity(ref, `条件组「${group.title || group.id}」`)
    }
  }
  for (const key of ['entities', 'facts', 'events', 'roleViews', 'latentSettings', 'presetNodes', 'conditionGroups']) {
    const idKey = key === 'entities' ? 'key' : 'id'
    const seen = new Set()
    for (const item of parsed[key] || []) {
      const id = item && typeof item[idKey] === 'string' ? item[idKey] : ''
      if (!id) throw codedError('INVALID_ARGUMENT', `${key} 中存在缺少标识的记录`)
      if (seen.has(id)) throw codedError('INVALID_ARGUMENT', `${key} 中存在重复标识：${id}`)
      seen.add(id)
    }
  }
  // 通用引用（§51）：kind/定位结构在归一化阶段校验，这里校验目标存在；删除仍被引用的记录会在此被拒绝。
  for (const fact of parsed.facts || []) {
    for (const ref of fact.refs || []) {
      if (!resolveWorldbookRef(parsed, ref).exists) {
        throw codedError('INVALID_ARGUMENT', `事实「${fact.title || fact.id}」引用的目标不存在：${worldbookRefTargetLabel(ref)}`)
      }
    }
  }
  for (const group of parsed.conditionGroups || []) {
    for (const ref of group.refs || []) {
      if (!resolveWorldbookRef(parsed, ref).exists) {
        throw codedError('INVALID_ARGUMENT', `条件组「${group.title || group.id}」引用的目标不存在：${worldbookRefTargetLabel(ref)}`)
      }
    }
  }
}

function normalizeOperationKindList(operations) {
  if (!Array.isArray(operations)) throw codedError('INVALID_ARGUMENT', '编辑内容格式无效')
  if (!operations.length) throw codedError('INVALID_ARGUMENT', '没有可保存的编辑内容')
  if (operations.length > 500) throw codedError('INVALID_ARGUMENT', '单次编辑最多 500 项')
  return operations
}

export function applyWorldbookEditOperations({ parsed, rules = [], entries = [], operations }) {
  const ops = normalizeOperationKindList(operations)
  const next = clone(parsed || {})
  for (const key of ['entities', 'facts', 'events', 'roleViews', 'latentSettings', 'presetNodes', 'conditionGroups']) {
    if (!Array.isArray(next[key])) next[key] = []
  }
  const nextRules = Array.isArray(rules) ? clone(rules) : []
  const entryRefs = new Set((Array.isArray(entries) ? entries : []).map(entry => entry?.ref).filter(ref => typeof ref === 'string'))
  const changed = []

  for (const rawOp of ops) {
    if (!isPlainObject(rawOp)) throw codedError('INVALID_ARGUMENT', '编辑操作格式无效')
    const action = str(rawOp.op || rawOp.action)
    const kind = normalizeOperationKind(rawOp.kind)
    if (!EDITABLE_KINDS.has(kind)) throw codedError('INVALID_ARGUMENT', `不支持编辑的记录类型：${rawOp.kind}`)
    if (!['add', 'update', 'delete'].includes(action)) throw codedError('INVALID_ARGUMENT', `不支持编辑操作：${action}`)
    if (kind === 'conditionGroup' && (action === 'add' || action === 'delete')) {
      throw codedError('INVALID_ARGUMENT', '条件变体组暂不支持新增或删除，只能编辑标题、存疑标记、分支正文和引用')
    }
    if (action === 'add' && NO_ADD_KINDS.has(kind)) {
      throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}暂不支持新增`)
    }
    const collectionKey = KIND_COLLECTIONS[kind]
    const list = kind === 'rule' ? nextRules : next[collectionKey]
    const idKey = ID_KEYS[kind]
    const id = str(rawOp.id ?? (kind === 'entity' ? rawOp.data?.key : rawOp.data?.id))
    const entityMap = buildEntitiesMap(next)
    const ctx = { entryRefs, entityMap }

    if (action === 'delete') {
      if (!id) throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}缺少标识`)
      const index = list.findIndex(item => item && item[idKey] === id)
      if (index < 0) throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}不存在：${id}`)
      list.splice(index, 1)
      changed.push({ op: action, kind, id })
      continue
    }

    if (action === 'add') {
      if (!isPlainObject(rawOp.data)) throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}内容格式无效`)
      const data = clone(rawOp.data)
      let record
      if (kind === 'entity') record = normalizeEntityRecord(data, null, ctx)
      else if (kind === 'fact') record = normalizeFactRecord(data, null, ctx)
      else if (kind === 'event') record = normalizeEventRecord(data, null, ctx)
      else if (kind === 'roleView') record = normalizeRoleViewRecord(data, null, ctx)
      else if (kind === 'latentSetting') record = normalizeLatentRecord(data, null, ctx)
      else if (kind === 'presetNode') record = normalizePresetRecord(data, null, ctx)
      else if (kind === 'rule') record = normalizeRuleRecord(data, null, ctx)
      else throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}暂不支持新增`)
      if (!record.id && kind !== 'entity') {
        record.id = allocateId(list, idKey, ID_PREFIX[kind] || `${kind}_manual`)
      }
      if (record.id && kind !== 'entity' && list.some(item => item && item[idKey] === record.id)) {
        throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}标识已存在：${record.id}`)
      }
      if (kind === 'entity' && list.some(item => item && item.key === record.key)) {
        throw codedError('INVALID_ARGUMENT', `实体已存在：${record.key}`)
      }
      list.push(record)
      changed.push({ op: action, kind, id: record[idKey] })
      continue
    }

    // update
    if (!id) throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}缺少标识`)
    const index = list.findIndex(item => item && item[idKey] === id)
    if (index < 0) throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}不存在：${id}`)
    const existing = list[index]
    if (!isPlainObject(rawOp.data)) throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}修改内容格式无效`)
    const data = clone(rawOp.data)
    if (data[idKey] !== undefined && str(data[idKey]) !== id) {
      throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}标识不可修改`)
    }
    if (kind === 'conditionGroup') {
      list[index] = updateConditionGroupRecord(existing, data)
      changed.push({ op: action, kind, id })
      continue
    }
    const merged = { ...existing, ...data, [idKey]: existing[idKey] }
    let record
    if (kind === 'entity') record = normalizeEntityRecord(merged, existing, ctx)
    else if (kind === 'fact') record = normalizeFactRecord(merged, existing, ctx)
    else if (kind === 'event') record = normalizeEventRecord(merged, existing, ctx)
    else if (kind === 'roleView') record = normalizeRoleViewRecord(merged, existing, ctx)
    else if (kind === 'latentSetting') record = normalizeLatentRecord(merged, existing, ctx)
    else if (kind === 'presetNode') record = normalizePresetRecord(merged, existing, ctx)
    else if (kind === 'rule') record = normalizeRuleRecord(merged, existing, ctx)
    else throw codedError('INVALID_ARGUMENT', `${KIND_LABELS[kind]}暂不支持修改`)
    if (existing.evidence !== undefined) record.evidence = clone(existing.evidence)
    if (existing.evidenceStatus !== undefined) record.evidenceStatus = existing.evidenceStatus
    if (kind === 'entity' && str(data.key) !== undefined && data.key !== undefined && str(data.key) !== existing.key) {
      throw codedError('INVALID_ARGUMENT', '实体标识不可修改')
    }
    list[index] = record
    changed.push({ op: action, kind, id })
  }

  validateReferences(next)
  refreshWorldbookParsedEvidence(next, entries)

  // 只把实际发生变化的记录列出；更新但值未变的操作不算变更。
  const actual = []
  const before = parsed || {}
  for (const kind of EDITABLE_KINDS) {
    if (kind === 'rule') continue
    const collection = KIND_COLLECTIONS[kind]
    const idKey = ID_KEYS[kind]
    const beforeList = Array.isArray(before[collection]) ? before[collection] : []
    const beforeMap = new Map(beforeList.map(item => [item?.[idKey], item]))
    const afterMap = new Map((next[collection] || []).map(item => [item?.[idKey], item]))
    for (const [id, item] of afterMap) {
      if (!beforeMap.has(id)) actual.push({ op: 'add', kind, id })
      else if (JSON.stringify(beforeMap.get(id)) !== JSON.stringify(item)) actual.push({ op: 'update', kind, id })
    }
    for (const id of beforeMap.keys()) if (!afterMap.has(id)) actual.push({ op: 'delete', kind, id })
  }
  const beforeRules = new Map((Array.isArray(rules) ? rules : []).map(item => [item?.id, item]))
  const afterRules = new Map(nextRules.map(item => [item?.id, item]))
  for (const [id, item] of afterRules) {
    if (!beforeRules.has(id)) actual.push({ op: 'add', kind: 'rule', id })
    else if (JSON.stringify(beforeRules.get(id)) !== JSON.stringify(item)) actual.push({ op: 'update', kind: 'rule', id })
  }
  for (const id of beforeRules.keys()) if (!afterRules.has(id)) actual.push({ op: 'delete', kind: 'rule', id })
  if (!actual.length) throw codedError('INVALID_ARGUMENT', '没有产生实际修改')
  return { parsed: next, rules: nextRules, changed: actual }
}
