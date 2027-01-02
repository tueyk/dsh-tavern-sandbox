// 首版召回：按当前输入／最近楼层里出现的实体名、别名，取关联事实和人物档案。
// 关系事实通过其参与实体命中，不另存一份连接；不调用模型或向量。

import { collectActiveRecords } from './store.mjs'

export const RECALL_BUDGET = 4000
export const RECENT_TURN_COUNT = 2

const GROUPS = [
  { key: 'fact', heading: '【世界事实／设定】' },
  { key: 'profile', heading: '【人物档案】' },
  { key: 'rule', heading: '【规则与机制】' },
  { key: 'latent', heading: '【条件设定】' },
  { key: 'preset', heading: '【预设节点】' },
  { key: 'condition', heading: '【条件变体组】' },
]
// §59 本局新增四类参与召回：按标题／触发词等短文本命中查询，或正文提到被点名的实体。
const STRUCTURED_GROUP = {
  storyRule: 'rule',
  latentSetting: 'latent',
  presetNode: 'preset',
  conditionGroup: 'condition',
}
const STRUCTURED_FIELDS = {
  storyRule: ['title', 'trigger'],
  latentSetting: ['title', 'condition'],
  presetNode: ['title', 'trigger', 'timeAnchor'],
  conditionGroup: ['title'],
}

function lower(value) {
  return String(value ?? '').toLowerCase()
}

function compareText(a, b) {
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}

export function buildQueryText(input, history = []) {
  const parts = [String(input ?? '')]
  for (const row of Array.isArray(history) ? history : []) {
    parts.push(String(row?.input ?? ''))
    parts.push(String(row?.text ?? ''))
  }
  return parts.join('\n')
}

function recordLabel(record, entities) {
  const data = record.data || {}
  if (record.kind === 'fact') {
    if (data.category === 'relation') return `关系·${data.title || data.relationType || '关联'}`
    return data.title || '（无标题）'
  }
  if (record.kind === 'profileVariable') {
    const entity = entities.get(data.ownerId ?? data.entityId)
    return `${entity?.data?.name || '（角色）'}（${data.category || ''}）`
  }
  if (record.kind === 'storyRule') return `规则·${data.title || '（无标题）'}`
  if (record.kind === 'latentSetting') return `条件设定·${data.title || '（无标题）'}`
  if (record.kind === 'presetNode') return `预设节点·${data.title || '（无标题）'}`
  if (record.kind === 'conditionGroup') return `条件变体组·${data.title || '（无标题）'}`
  return ''
}

function recordText(record) {
  const data = record.data || {}
  if (record.kind === 'conditionGroup') {
    return (Array.isArray(data.cases) ? data.cases : [])
      .map(item => String(item?.text ?? '').trim()).filter(Boolean).join('；')
  }
  return data.text
}

function sortRelated(group, a, b) {
  if (a.matchedEntities.length !== b.matchedEntities.length) {
    return b.matchedEntities.length - a.matchedEntities.length
  }
  if (group === 'fact' || group === 'profile') {
    // 同一记录重复命中同一实体不能抬高排序；写入时间按当前版本时间。
    const byTime = compareText(b.record.createdAt || '', a.record.createdAt || '')
    if (byTime) return byTime
  }
  return compareText(a.record.id, b.record.id)
}

// §59 召回以记忆页展示的数据为准：世界书基线（叠加本局覆盖／隐藏）投影成召回记录，与本局记录合并。
// 覆盖记录来自本局记录里的 baselineOverride（action: 'update' 覆盖，'delete' 隐藏）；被隐藏的记录不参与召回。
const BASELINE_STRUCTURED_COLLECTIONS = [
  { kind: 'latentSetting', collection: 'latentSettings' },
  { kind: 'presetNode', collection: 'presetNodes' },
  { kind: 'conditionGroup', collection: 'conditionGroups' },
]

function baselineOverrideMap(records) {
  const map = new Map()
  for (const record of Array.isArray(records) ? records : []) {
    if (record?.kind !== 'baselineOverride') continue
    const data = record.data && typeof record.data === 'object' ? record.data : null
    if (!data?.baselineId || !data.kind || !data.recordId) continue
    map.set(`${data.baselineId}\u0000${data.kind}\u0000${data.recordId}`, data)
  }
  return map
}

export function baselineRecallRecords(baselines, activeRecords = []) {
  const overrides = baselineOverrideMap(activeRecords)
  const result = []
  for (const baseline of Array.isArray(baselines) ? baselines : []) {
    if (!baseline || typeof baseline.id !== 'string' || !baseline.id) continue
    const parsed = baseline.parsed && typeof baseline.parsed === 'object' ? baseline.parsed : {}
    const rules = Array.isArray(baseline.rules) ? baseline.rules : []
    const scope = `wb:${baseline.id}:`
    const revision = Number.isFinite(Number(baseline.activeRev)) ? Number(baseline.activeRev) : 1
    const createdAt = typeof baseline.at === 'string' ? baseline.at : ''
    const applyOverride = (kind, id, item) => {
      const override = overrides.get(`${baseline.id}\u0000${kind}\u0000${id}`)
      if (!override) return { hidden: false, item }
      if (override.action === 'delete') return { hidden: true, item: null }
      const data = override.data && typeof override.data === 'object' ? override.data : {}
      return { hidden: false, item: { ...data, [kind === 'entity' ? 'key' : 'id']: id } }
    }
    const entityIdByKey = new Map()
    for (const entity of Array.isArray(parsed.entities) ? parsed.entities : []) {
      const rawKey = typeof entity?.key === 'string' ? entity.key : ''
      if (!rawKey) continue
      const applied = applyOverride('entity', rawKey, entity)
      if (applied.hidden) continue
      const id = `${scope}entity:${rawKey}`
      entityIdByKey.set(rawKey, id)
      result.push({ id, kind: 'entity', revision, data: applied.item, createdAt, baselineId: baseline.id })
    }
    for (const fact of Array.isArray(parsed.facts) ? parsed.facts : []) {
      const rawId = typeof fact?.id === 'string' ? fact.id : ''
      if (!rawId) continue
      const applied = applyOverride('fact', rawId, fact)
      if (applied.hidden) continue
      const data = applied.item && typeof applied.item === 'object' ? applied.item : {}
      const rawRefs = Array.isArray(data.entityRefs) ? data.entityRefs : []
      const entityRefs = rawRefs.map(key => entityIdByKey.get(key)).filter(Boolean)
      // 关联实体全部被隐藏或不存在时，这条事实不再参与召回（无关联实体的设定仍按原规则不参与）。
      if (rawRefs.length && !entityRefs.length) continue
      result.push({ id: `${scope}fact:${rawId}`, kind: 'fact', revision, data: { ...data, entityRefs }, createdAt, baselineId: baseline.id })
    }
    for (const { kind, collection } of BASELINE_STRUCTURED_COLLECTIONS) {
      for (const raw of Array.isArray(parsed[collection]) ? parsed[collection] : []) {
        const rawId = typeof raw?.id === 'string' ? raw.id : ''
        if (!rawId) continue
        const applied = applyOverride(kind, rawId, raw)
        if (applied.hidden) continue
        result.push({ id: `${scope}${kind}:${rawId}`, kind, revision, data: applied.item, createdAt, baselineId: baseline.id })
      }
    }
    for (const rule of rules) {
      const rawId = typeof rule?.id === 'string' ? rule.id : ''
      if (!rawId) continue
      const applied = applyOverride('rule', rawId, rule)
      if (applied.hidden) continue
      result.push({ id: `${scope}rule:${rawId}`, kind: 'storyRule', revision, data: applied.item, createdAt, baselineId: baseline.id })
    }
  }
  return result
}

/**
 * @param {object} store 当前世界状态（根 + 当前分支增量）
 * @param {{ input?: string, history?: Array<{input?: string, text?: string}>, budget?: number, baselines?: Array<object> }} options
 */
export function computeRecall(store, options = {}) {
  const budget = Number.isFinite(options.budget) && options.budget >= 0 ? options.budget : RECALL_BUDGET
  const corpus = lower(buildQueryText(options.input, options.history))
  const activeAll = collectActiveRecords(store)
  const active = [...activeAll, ...baselineRecallRecords(options.baselines, activeAll)]
  const entities = new Map(
    active.filter(record => record.kind === 'entity' && record.data && typeof record.data === 'object')
      .map(record => [record.id, record]),
  )
  // 关系是事实，但端点被删除后整条连接从使用中隐藏；两端都恢复后才重新可见。
  const hiddenRelations = new Set()
  for (const record of active) {
    if (record.kind !== 'fact' || record.data?.category !== 'relation') continue
    const refs = Array.isArray(record.data.entityRefs) ? record.data.entityRefs : []
    if (refs.some(id => !entities.has(id))) hiddenRelations.add(record.id)
  }

  const mentioned = new Map()
  for (const [id, entity] of entities) {
    const names = [
      entity.data?.name,
      ...(Array.isArray(entity.data?.aliases) ? entity.data.aliases : []),
    ].map(name => String(name ?? '').trim()).filter(Boolean)
    const matchedNames = [...new Set(names.filter(name => corpus.includes(lower(name))))]
    if (matchedNames.length) mentioned.set(id, { id, name: entity.data?.name || '', matchedNames })
  }

  const candidates = []
  let unlinkedFacts = 0
  // 四类结构化记录按正文提到的实体命中时，用该实体的名字与别名（不论本次用的是哪个称呼）。
  const mentionedNames = [...new Set([...mentioned.values()].flatMap(entity => {
    const record = entities.get(entity.id)
    const names = [entity.name, ...(Array.isArray(record?.data?.aliases) ? record.data.aliases : [])]
    return names.map(name => lower(name)).filter(Boolean)
  }))]
  for (const record of active) {
    if (hiddenRelations.has(record.id)) continue
    const data = record.data && typeof record.data === 'object' ? record.data : {}
    const structuredGroup = STRUCTURED_GROUP[record.kind]
    if (structuredGroup) {
      const text = recordText(record)
      if (typeof text !== 'string' || !text.trim()) continue
      const fields = (STRUCTURED_FIELDS[record.kind] || [])
        .map(field => String(data[field] ?? '').trim())
        .filter(field => field.length >= 2)
      const phraseMatched = [...new Set(fields.filter(field => corpus.includes(lower(field))))]
      let reason = ''
      if (phraseMatched.length) reason = 'phrase'
      else if (mentionedNames.some(name => name.length >= 2 && lower(text).includes(name))) reason = 'entity'
      if (!reason) continue
      candidates.push({ group: structuredGroup, record, matchedEntities: [], reason })
      continue
    }
    if (record.kind === 'fact') {
      const refs = Array.isArray(data.entityRefs) ? data.entityRefs : []
      if (!refs.length) {
        unlinkedFacts += 1
        continue
      }
      if (typeof data.text !== 'string' || !data.text.trim()) continue
      const matchedEntities = []
      const seen = new Set()
      for (const id of refs) {
        if (seen.has(id)) continue
        seen.add(id)
        const entity = mentioned.get(id)
        if (entity) matchedEntities.push(entity)
      }
      if (!matchedEntities.length) continue
      candidates.push({ group: 'fact', record, matchedEntities })
    } else if (record.kind === 'profileVariable') {
      if (typeof data.text !== 'string' || !data.text.trim()) continue
      const ownerId = data.ownerId ?? data.entityId
      const entity = mentioned.get(ownerId)
      if (!entity) continue
      candidates.push({ group: 'profile', record, matchedEntities: [entity] })
    }
  }

  const wrapperStart = '<沙盒记忆>'
  const wrapperEnd = '</沙盒记忆>'
  const lines = []
  const included = []
  const omitted = []
  for (const group of GROUPS) {
    const groupCandidates = candidates
      .filter(candidate => candidate.group === group.key)
      .sort((a, b) => sortRelated(group.key, a, b))
    let hasEntries = false
    for (const candidate of groupCandidates) {
      const entryLine = `- ${recordLabel(candidate.record, entities)}：${recordText(candidate.record)}`
      const tentativeLines = hasEntries ? [...lines, entryLine] : [...lines, group.heading, entryLine]
      const tentative = `${wrapperStart}\n${tentativeLines.join('\n')}\n${wrapperEnd}`
      if (tentative.length > budget) {
        omitted.push({
          id: candidate.record.id,
          kind: candidate.record.kind,
          revision: candidate.record.revision,
          reason: 'budget',
        })
        continue
      }
      lines.splice(0, lines.length, ...tentativeLines)
      included.push({
        id: candidate.record.id,
        kind: candidate.record.kind,
        revision: candidate.record.revision,
        group: group.key,
        reason: candidate.reason || 'entity',
        matchedEntities: candidate.matchedEntities.map(entity => ({
          id: entity.id,
          name: entity.name,
          matchedNames: entity.matchedNames.slice().sort(compareText),
        })),
      })
      hasEntries = true
    }
  }

  const text = included.length ? `${wrapperStart}\n${lines.join('\n')}\n${wrapperEnd}` : ''
  const matchedEntities = [...mentioned.values()]
    .map(entity => ({
      id: entity.id,
      name: entity.name,
      matchedNames: entity.matchedNames.slice().sort(compareText),
    }))
    .sort((a, b) => compareText(a.id, b.id))
  const facts = active.filter(record => record.kind === 'fact')
  return {
    text,
    receipt: {
      budget,
      totalEntities: entities.size,
      totalFacts: facts.length,
      totalRelations: facts.filter(record => record.data?.category === 'relation').length,
      totalProfiles: active.filter(record => record.kind === 'profileVariable').length,
      totalEvents: active.filter(record => record.kind === 'event').length,
      totalRoleViews: active.filter(record => record.kind === 'roleView').length,
      totalStoryRules: active.filter(record => record.kind === 'storyRule').length,
      totalLatentSettings: active.filter(record => record.kind === 'latentSetting').length,
      totalPresetNodes: active.filter(record => record.kind === 'presetNode').length,
      totalConditionGroups: active.filter(record => record.kind === 'conditionGroup').length,
      unlinkedFacts,
      hiddenRelations: hiddenRelations.size,
      matchedEntities,
      included,
      omitted,
      outputLength: text.length,
      inputLength: String(options.input ?? '').length,
      historyTurns: Array.isArray(options.history) ? options.history.length : 0,
      queryLength: corpus.length,
      queryPreview: corpus.slice(0, 200),
    },
  }
}
