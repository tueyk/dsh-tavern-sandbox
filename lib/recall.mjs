// 首版召回：按当前输入／最近楼层里出现的实体名、别名，取关联事实和人物档案。
// 关系事实通过其参与实体命中，不另存一份连接；不调用模型或向量。

import { collectActiveRecords } from './store.mjs'

export const RECALL_BUDGET = 4000
export const RECENT_TURN_COUNT = 2

const GROUPS = [
  { key: 'fact', heading: '【世界事实／设定】' },
  { key: 'profile', heading: '【人物档案】' },
]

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
  return ''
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

/**
 * @param {object} store 当前世界状态（根 + 当前分支增量）
 * @param {{ input?: string, history?: Array<{input?: string, text?: string}>, budget?: number }} options
 */
export function computeRecall(store, options = {}) {
  const budget = Number.isFinite(options.budget) && options.budget >= 0 ? options.budget : RECALL_BUDGET
  const corpus = lower(buildQueryText(options.input, options.history))
  const active = collectActiveRecords(store)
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
  for (const record of active) {
    if (hiddenRelations.has(record.id)) continue
    const data = record.data && typeof record.data === 'object' ? record.data : {}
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
      const entryLine = `- ${recordLabel(candidate.record, entities)}：${candidate.record.data.text}`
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
        reason: 'entity',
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
