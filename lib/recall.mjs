// 首版召回：常驻 + 关键词/角色名命中 + 固定预算；不依赖模型或向量。

import { collectActiveRecords } from './store.mjs'

export const RECALL_BUDGET = 4000
export const RECENT_TURN_COUNT = 2

const GROUPS = [
  { key: 'constantFact', heading: '【常驻事实／设定】', kind: 'fact', constant: true },
  { key: 'constantProfile', heading: '【常驻人物档案】', kind: 'profileVariable', constant: true },
  { key: 'relatedFact', heading: '【相关事实／设定】', kind: 'fact', constant: false },
  { key: 'relatedProfile', heading: '【相关人物档案】', kind: 'profileVariable', constant: false },
]

function lower(value) {
  return String(value ?? '').toLocaleLowerCase()
}

function compareText(a, b) {
  return String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0
}

export function keysForRecord(record) {
  const data = record.data || {}
  const keys = Array.isArray(data.keys) ? data.keys : []
  if (record.kind === 'profileVariable') {
    const character = data.character || {}
    const name = typeof character.name === 'string' ? [character.name] : []
    const aliases = Array.isArray(character.aliases) ? character.aliases : []
    return [...new Set([...name, ...aliases, ...keys].map(value => String(value).trim()).filter(Boolean))]
  }
  return [...new Set(keys.map(value => String(value).trim()).filter(Boolean))]
}

export function buildQueryText(input, history = []) {
  const parts = [String(input ?? '')]
  for (const row of Array.isArray(history) ? history : []) {
    parts.push(String(row?.input ?? ''))
    parts.push(String(row?.text ?? ''))
  }
  return parts.join('\n')
}

function groupOf(record, matchedKeys) {
  const constant = record.data?.constant === true
  if (record.kind === 'fact') return constant ? 'constantFact' : 'relatedFact'
  if (record.kind === 'profileVariable') return constant ? 'constantProfile' : 'relatedProfile'
  return null
}

function lineOf(record) {
  const data = record.data || {}
  if (record.kind === 'fact') return `- ${data.title}：${data.text}`
  if (record.kind === 'profileVariable') return `- ${data.character?.name}（${data.category}）：${data.text}`
  return ''
}

function sortCandidates(group, a, b) {
  const constant = group.constant
  if (constant) {
    const byTime = compareText(a.createdAt || '', b.createdAt || '')
    return byTime || compareText(a.id, b.id)
  }
  if (b.matchedKeys.length !== a.matchedKeys.length) return b.matchedKeys.length - a.matchedKeys.length
  const byTime = compareText(b.createdAt || '', a.createdAt || '')
  return byTime || compareText(a.id, b.id)
}

/**
 * @param {object} store 整局记忆数据
 * @param {{ input?: string, history?: Array<{input?: string, text?: string}>, budget?: number }} options
 */
export function computeRecall(store, options = {}) {
  const budget = Number.isFinite(options.budget) && options.budget >= 0 ? options.budget : RECALL_BUDGET
  const corpus = lower(buildQueryText(options.input, options.history))
  const active = collectActiveRecords(store).filter(record => record.kind === 'fact' || record.kind === 'profileVariable')
  const candidates = []
  for (const record of active) {
    const keys = keysForRecord(record)
    const matchedKeys = keys.filter(key => corpus.includes(lower(key)))
    const constant = record.data?.constant === true
    if (!constant && matchedKeys.length === 0) continue
    const groupKey = groupOf(record, matchedKeys)
    const group = GROUPS.find(item => item.key === groupKey)
    if (!group) continue
    candidates.push({ record, keys, matchedKeys, constant, group })
  }

  const wrapperStart = '<沙盒记忆>'
  const wrapperEnd = '</沙盒记忆>'
  const lines = []
  const included = []
  const omitted = []

  for (const group of GROUPS) {
    const groupCandidates = candidates
      .filter(candidate => candidate.group.key === group.key)
      .sort((a, b) => sortCandidates(group, a, b))
    let hasEntries = false
    for (const candidate of groupCandidates) {
      const entryLine = lineOf(candidate.record)
      if (!entryLine) continue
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
        reason: candidate.constant ? 'constant' : 'keyword',
        matchedKeys: candidate.matchedKeys.slice().sort(compareText),
      })
      hasEntries = true
    }
  }

  const text = included.length
    ? `${wrapperStart}\n${lines.join('\n')}\n${wrapperEnd}`
    : ''
  return {
    text,
    receipt: {
      budget,
      totalActive: active.length,
      included,
      omitted,
      outputLength: text.length,
      inputLength: String(options.input ?? '').length,
      historyTurns: Array.isArray(options.history) ? options.history.length : 0,
    },
  }
}
