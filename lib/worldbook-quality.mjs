// 世界书基线的质量检查与修复工具：只做纯数据变换，不读写宿主。

import {
  findDuplicateNoteSegments,
  isStructureMarkerEntry,
  isTimeBoundProfileFact,
  isTitleLikeAlias,
  listWorldbookRefs,
  mergeNoteText,
  normalizeFactCategory,
  resolveWorldbookRef,
  sameRecordCore,
  worldbookRefKey,
} from './worldbook.mjs'

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const lower = value => String(value ?? '').trim().toLowerCase()
const uniqueStrings = values => [...new Set((Array.isArray(values) ? values : [])
  .filter(value => value !== undefined && value !== null && value !== '')
  .map(value => String(value)))]
const unionStrings = (...lists) => uniqueStrings(lists.flat())
const uniqueObjects = values => {
  const seen = new Set()
  const out = []
  for (const value of values) {
    if (!value || typeof value !== 'object') continue
    const key = JSON.stringify(value)
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clone(value))
  }
  return out
}
const pickLonger = (a, b) => String(a ?? '').length >= String(b ?? '').length ? String(a ?? '') : String(b ?? '')
const firstText = (...values) => values.find(value => typeof value === 'string' && value.trim()) || ''
function entityTypesOf(entity) {
  const types = []
  for (const value of Array.isArray(entity?.types) ? entity.types : [entity?.entityType]) {
    const type = String(value ?? '').trim()
    if (type && !types.includes(type)) types.push(type)
  }
  return types
}
const unionBy = (items, sideOf) => {
  const out = []
  const maps = new Map()
  for (const item of items) {
    const side = sideOf(item)
    if (!Array.isArray(side)) continue
    for (const entry of side) {
      if (!entry || typeof entry !== 'object') continue
      const key = JSON.stringify(entry)
      if (!maps.has(key)) {
        const copy = clone(entry)
        out.push(copy)
        maps.set(key, copy)
      }
    }
  }
  return out
}

function makeUncertainReport(parsed) {
  const out = []
  for (const entity of parsed.entities || []) if (entity.uncertain) out.push({ kind: 'entity', title: entity.name, sources: clone(entity.sources) || [] })
  for (const fact of parsed.facts || []) if (fact.uncertain) out.push({ kind: 'fact', title: fact.title, sources: clone(fact.sources) || [] })
  for (const event of parsed.events || []) if (event.uncertain) out.push({ kind: 'event', title: event.title, sources: clone(event.sources) || [] })
  for (const view of parsed.roleViews || []) if (view.uncertain) out.push({ kind: 'roleView', title: `${view.ownerRef} → ${view.about}`, sources: clone(view.sources) || [] })
  for (const item of parsed.latentSettings || []) if (item.uncertain) out.push({ kind: 'latentSetting', title: item.title, sources: clone(item.sources) || [] })
  for (const item of parsed.presetNodes || []) if (item.uncertain) out.push({ kind: 'presetNode', title: item.title, sources: clone(item.sources) || [] })
  for (const item of parsed.conditionGroups || []) if (item.uncertain) out.push({ kind: 'conditionGroup', title: item.title, sources: clone(item.sources) || [] })
  for (const view of parsed.roleViews || []) {
    if (!view.targetKind || !view.targetId) {
      out.push({
        kind: 'roleView',
        title: `${view.ownerRef} → ${view.about}`,
        reason: '未找到对应的共享命题，已按角色知晓记录',
        sources: clone(view.sources) || [],
      })
    }
  }
  return out
}

export function buildReportFromParsed(parsed, unresolved = []) {
  const facts = parsed.facts || []
  return {
    counts: {
      entities: (parsed.entities || []).length,
      facts: facts.length,
      relations: facts.filter(fact => fact.category === 'relation').length,
      events: (parsed.events || []).length,
      roleViews: (parsed.roleViews || []).length,
      latentSettings: (parsed.latentSettings || []).length,
      presetNodes: (parsed.presetNodes || []).length,
      conditionGroups: (parsed.conditionGroups || []).length,
    },
    unresolved: Array.isArray(unresolved) ? clone(unresolved) : [],
    uncertain: makeUncertainReport(parsed),
    conditionalUntriggered: [
      ...(parsed.latentSettings || []).map(item => ({ kind: 'latentSetting', id: item.id, title: item.title, condition: item.condition })),
      ...(parsed.presetNodes || []).map(item => ({ kind: 'presetNode', id: item.id, title: item.title, trigger: item.trigger, timeAnchor: item.timeAnchor, state: item.state })),
      ...(parsed.conditionGroups || []).map(item => ({ kind: 'conditionGroup', id: item.id, title: item.title, cases: Array.isArray(item.cases) ? item.cases.length : 0 })),
    ],
  }
}

const PROFILE_HINT = /基础信息|基本信息|基本设定|性格|战斗能力|战斗数据|能力|身份|状态|特征|立场|外貌|职能|职责|功能|当前|核心禁忌|等级|属性|技能|资质|术式|战斗方式|天赋|奥义|死灵术|魔法|灵药|职业|阵营|所属|年龄|性别|种族|称号|名号|原则|威慑/
const EXPERIENCE_HINT = /经历|出身|成名|缘由|背景|故事|过往|往事|际遇|遭遇|历史|战役|战争|死亡|去世|出生|加入|继承|持有|失去|获得|建立|创建|统一|叛变|政变|冒险|旅程|任务|委托|出海|改革|加冕|继位|婚姻|婚|征伐|屠|灭亡|封印|离开|前往|返回|抵达|探索|童年|青年|早年|成长|记忆|执念|心结|秘密|打算|计划|交流|外交|政策|扩张|治国|开蒙|即位|统治|领兵|远征|袭击|被捕|逃亡|相遇|结识|师从|师承|成为|担任|任职|复活|陨落|失踪|叛逃|叛乱|反抗|殖民/

function findCharacterProfileFacts(parsed) {
  const entities = Array.isArray(parsed?.entities) ? parsed.entities : []
  const personNames = new Map()
  for (const entity of entities) {
    if (entityTypesOf(entity).includes('person') && entity.key) personNames.set(entity.key, String(entity.name || '').trim())
  }
  const results = []
  for (const fact of Array.isArray(parsed?.facts) ? parsed.facts : []) {
    if (fact?.category !== 'fact' && fact?.category !== 'base') continue
    const refs = Array.isArray(fact.entityRefs) ? fact.entityRefs : []
    const personRefs = refs.filter(ref => personNames.has(ref))
    if (!personRefs.length) continue
    const title = String(fact.title || '')
    if (!PROFILE_HINT.test(title) || EXPERIENCE_HINT.test(title)) continue
    const onlyPerson = refs.every(ref => personNames.has(ref))
    const titleNamesPerson = personRefs.some(ref => {
      const name = personNames.get(ref)
      return name && title.includes(name)
    })
    if (onlyPerson || titleNamesPerson) results.push(fact)
  }
  return results
}

function duplicateGroups(items, keyOf) {
  const groups = new Map()
  for (const item of Array.isArray(items) ? items : []) {
    const key = keyOf(item)
    if (!key) continue
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return [...groups.values()].filter(group => group.length > 1)
}

function mergeableGroups(items, keyOf, kind) {
  const clusters = []
  for (const group of duplicateGroups(items, keyOf)) {
    const subclusters = []
    for (const item of group) {
      const cluster = subclusters.find(candidate => sameRecordCore(kind, candidate[0], item))
      if (cluster) cluster.push(item)
      else subclusters.push([item])
    }
    for (const cluster of subclusters) if (cluster.length > 1) clusters.push(cluster)
  }
  return clusters
}

function groupSummary(group, kind) {
  const first = group[0] || {}
  return {
    kind,
    title: String(first.title || ''),
    count: group.length,
    items: group.map(item => ({
      id: item.id,
      title: item.title,
      category: item.category,
      occurredAt: item.occurredAt,
      trigger: item.trigger,
      timeAnchor: item.timeAnchor,
      sources: clone(item.sources) || [],
    })),
  }
}

function normalizeConditionVariablePath(value) {
  return String(value ?? '').trim()
    .replace(/^stat_data\.?/, '')
    .replace(/\?\./g, '.')
    .replace(/^\.+/, '')
}

function conditionVariableReferences(expression) {
  const text = String(expression ?? '')
  const refs = new Set()
  for (const match of text.matchAll(/\bget(?:global)?var\s*\(\s*(['"])([^'"]+)\1/g)) {
    const path = normalizeConditionVariablePath(match[2])
    if (path) refs.add(path)
  }
  for (const match of text.matchAll(/\bstat_data((?:\??\.[A-Za-z0-9_$\u4e00-\u9fff]+)+)/g)) {
    const path = normalizeConditionVariablePath(`stat_data${match[1]}`)
    if (path) refs.add(path)
  }
  return [...refs]
}

export function analyzeConditionGroupIssues(parsed, entries = []) {
  const issues = []
  const entityKeys = new Set((parsed?.entities || []).map(entity => entity?.key).filter(Boolean))
  const entryRefs = new Set((Array.isArray(entries) ? entries : []).map(entry => entry?.ref).filter(Boolean))
  const groups = Array.isArray(parsed?.conditionGroups) ? parsed.conditionGroups : []
  const addIssue = (group, issue, extra = {}) => {
    issues.push({
      groupId: String(group?.id || ''),
      groupTitle: String(group?.title || ''),
      ...extra,
      issue,
    })
  }
  for (const group of groups) {
    if (!isPlainObject(group)) {
      issues.push({ groupId: '', groupTitle: '', caseId: '', caseIndex: null, issue: '条件变体组格式无效' })
      continue
    }
    if (!String(group.title || '').trim()) addIssue(group, '条件变体组缺少标题')
    const sources = (Array.isArray(group.sources) ? group.sources : []).filter(ref => typeof ref === 'string' && ref)
    if (!sources.length) addIssue(group, '条件变体组缺少来源条目')
    else if (entryRefs.size && sources.some(ref => !entryRefs.has(ref))) addIssue(group, '条件变体组的来源条目不存在')
    const cases = Array.isArray(group.cases) ? group.cases : []
    if (!cases.length) addIssue(group, '条件变体组没有分支')
    const caseIds = new Set()
    const declaredPaths = new Set((Array.isArray(group.variables) ? group.variables : [])
      .map(variable => normalizeConditionVariablePath(variable?.path))
      .filter(Boolean))
    cases.forEach((item, caseIndex) => {
      const extra = { caseId: isPlainObject(item) ? String(item.id || `#${caseIndex + 1}`) : `#${caseIndex + 1}`, caseIndex }
      if (!isPlainObject(item)) {
        addIssue(group, '条件分支格式无效', extra)
        return
      }
      if (item.id) {
        if (caseIds.has(item.id)) addIssue(group, '条件分支标识重复', extra)
        caseIds.add(item.id)
      }
      if (!String(item.text || '').trim()) addIssue(group, '条件分支正文为空', extra)
      const conditions = Array.isArray(item.conditions) ? item.conditions : []
      if (!conditions.length) addIssue(group, '条件分支没有任何条件', extra)
      for (const condition of conditions) {
        if (!isPlainObject(condition)) {
          addIssue(group, '条件格式无效', extra)
          continue
        }
        const op = String(condition.op || 'if')
        if (op === 'loop') {
          if (!String(condition.header || '').trim()) addIssue(group, '循环条件缺少循环头', extra)
        } else if (op === 'if' || op === 'not') {
          if (!String(condition.condition || '').trim()) addIssue(group, op === 'not' ? '否定条件缺少条件表达式' : '条件缺少条件表达式', extra)
        } else {
          addIssue(group, `未知条件操作符：${op}`, extra)
        }
        const expressionText = op === 'loop' ? condition.header : condition.condition
        for (const ref of conditionVariableReferences(expressionText)) {
          if (!declaredPaths.has(ref)) addIssue(group, `条件引用了未登记的变量：${ref}`, { ...extra, detail: ref })
        }
      }
      for (const ref of Array.isArray(item.entityRefs) ? item.entityRefs : []) {
        if (typeof ref === 'string' && !entityKeys.has(ref)) addIssue(group, `条件分支引用了不存在的实体：${ref}`, { ...extra, detail: ref })
      }
    })
    for (const variable of Array.isArray(group.variables) ? group.variables : []) {
      if (!isPlainObject(variable) || !String(variable.kind || '').trim() || !String(variable.path || '').trim()) {
        addIssue(group, '变量依赖缺少 kind 或 path')
      }
    }
    for (const table of Array.isArray(group.tables) ? group.tables : []) {
      if (!isPlainObject(table) || !String(table.name || '').trim()) {
        addIssue(group, '数据表缺少名称')
        continue
      }
      const rows = table.rows
      const empty = Array.isArray(rows) ? rows.length === 0 : (isPlainObject(rows) && Object.keys(rows).length === 0)
      if (empty) addIssue(group, `数据表「${table.name}」没有行`)
    }
  }
  return issues
}

export function summarizeConditionVariableDependencies(parsed) {
  const byKey = new Map()
  for (const group of Array.isArray(parsed?.conditionGroups) ? parsed.conditionGroups : []) {
    if (!isPlainObject(group)) continue
    for (const variable of Array.isArray(group.variables) ? group.variables : []) {
      if (!isPlainObject(variable)) continue
      const path = String(variable.path ?? '').trim()
      if (!path) continue
      const kind = String(variable.kind ?? '').trim()
      const key = `${kind}\u0000${path}`
      if (!byKey.has(key)) {
        byKey.set(key, {
          kind, path,
          via: [],
          dynamic: variable.dynamic === true,
          fallback: variable.fallback === true,
          groups: [],
        })
      }
      const item = byKey.get(key)
      if (typeof variable.via === 'string' && variable.via && !item.via.includes(variable.via)) item.via.push(variable.via)
      item.dynamic = item.dynamic || variable.dynamic === true
      item.fallback = item.fallback || variable.fallback === true
      const groupId = String(group.id ?? '')
      if (!item.groups.some(entry => entry.id === groupId)) {
        item.groups.push({ id: groupId, title: String(group.title || groupId) })
      }
    }
  }
  return [...byKey.values()]
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path))
    .map(item => ({ ...item, via: [...item.via].sort(), groupCount: item.groups.length }))
}

export function updateConditionGroupFields(parsed, changes) {
  const next = clone(parsed || {})
  const groups = Array.isArray(next.conditionGroups) ? next.conditionGroups : []
  const changed = []
  for (const change of Array.isArray(changes) ? changes : []) {
    if (!isPlainObject(change)) continue
    const id = String(change.id ?? '').trim()
    const fields = isPlainObject(change.fields) ? change.fields : null
    if (!id || !fields) continue
    const group = groups.find(item => item?.id === id)
    if (!group) throw new Error(`条件变体组不存在：${id}`)
    for (const key of Object.keys(fields)) {
      if (!['title', 'uncertain'].includes(key)) throw new Error(`不允许修改条件变体组字段：${key}`)
    }
    const applied = {}
    if (Object.prototype.hasOwnProperty.call(fields, 'title')) {
      const title = String(fields.title ?? '').trim()
      if (!title) throw new Error('条件变体组标题不能为空')
      if (group.title !== title) {
        group.title = title
        applied.title = title
      }
    }
    if (Object.prototype.hasOwnProperty.call(fields, 'uncertain')) {
      if (typeof fields.uncertain !== 'boolean') throw new Error('条件变体组 uncertain 必须是布尔值')
      if (group.uncertain !== fields.uncertain) {
        group.uncertain = fields.uncertain
        applied.uncertain = fields.uncertain
      }
    }
    if (Object.keys(applied).length) changed.push({ id, fields: applied })
  }
  return { parsed: next, changed }
}

const ROLE_VIEW_TARGET_FIELDS = {
  fact: 'facts',
  event: 'events',
  latentSetting: 'latentSettings',
  presetNode: 'presetNodes',
}

export function analyzeRoleViewLinks(parsed) {
  const targetsByTitle = new Map()
  const targetsByKey = new Map()
  for (const [kind, field] of Object.entries(ROLE_VIEW_TARGET_FIELDS)) {
    for (const item of Array.isArray(parsed?.[field]) ? parsed[field] : []) {
      if (!isPlainObject(item) || !item.id) continue
      const candidate = { kind, id: item.id, title: String(item.title || '') }
      targetsByKey.set(`${kind}\u0000${item.id}`, candidate)
      const key = lower(item.title)
      if (!key) continue
      if (!targetsByTitle.has(key)) targetsByTitle.set(key, [])
      targetsByTitle.get(key).push(candidate)
    }
  }
  const ownerNames = new Map((Array.isArray(parsed?.entities) ? parsed.entities : [])
    .filter(entity => entity?.key)
    .map(entity => [entity.key, String(entity.name || '')]))
  return (Array.isArray(parsed?.roleViews) ? parsed.roleViews : [])
    .filter(isPlainObject)
    .map(view => {
      const candidates = targetsByTitle.get(lower(view.about)) || []
      const current = view.targetKind && view.targetId
        ? targetsByKey.get(`${view.targetKind}\u0000${view.targetId}`) || null
        : null
      const issue = !current
        ? (candidates.length > 1 ? 'ambiguous' : 'unlinked')
        : (candidates.length > 1 ? 'ambiguous' : '')
      return {
        viewId: view.id || '',
        ownerRef: view.ownerRef || '',
        ownerName: ownerNames.get(view.ownerRef) || '',
        about: view.about || '',
        awareness: view.awareness || '知道',
        targetKind: view.targetKind || '',
        targetId: view.targetId || '',
        targetTitle: current?.title || '',
        sources: clone(view.sources) || [],
        candidates: clone(candidates),
        issue,
      }
    })
}

export function relinkRoleViews(parsed, links) {
  const next = clone(parsed || {})
  const views = new Map((Array.isArray(next.roleViews) ? next.roleViews : [])
    .filter(isPlainObject)
    .map(view => [view.id, view]))
  const changed = []
  for (const raw of Array.isArray(links) ? links : []) {
    if (!isPlainObject(raw)) continue
    const view = views.get(String(raw.viewId ?? raw.id ?? ''))
    if (!view) throw new Error(`角色视角不存在：${raw.viewId ?? raw.id ?? ''}`)
    const targetKind = String(raw.targetKind ?? '').trim()
    const targetId = String(raw.targetId ?? '').trim()
    let nextKind = ''
    let nextId = ''
    if (targetKind || targetId) {
      const field = ROLE_VIEW_TARGET_FIELDS[targetKind]
      if (!field) throw new Error(`不支持的角色视角目标类型：${targetKind || '（空）'}`)
      if (!targetId || !(Array.isArray(next[field]) ? next[field] : []).some(item => item?.id === targetId)) {
        throw new Error(`角色视角目标不存在：${targetKind} ${targetId}`)
      }
      nextKind = targetKind
      nextId = targetId
    }
    if (view.targetKind === nextKind && view.targetId === nextId) continue
    view.targetKind = nextKind
    view.targetId = nextId
    changed.push({ id: view.id, targetKind: nextKind, targetId: nextId })
  }
  return { parsed: next, changed }
}

export function analyzeWorldbookQuality({ entries, parsed, rules, report }) {
  const used = new Set()
  for (const name of ['entities', 'facts', 'events', 'roleViews', 'latentSettings', 'presetNodes', 'conditionGroups']) {
    for (const item of parsed?.[name] || []) for (const source of item.sources || []) used.add(String(source))
  }
  for (const rule of rules || []) for (const source of rule.sources || []) used.add(String(source))
  // 模板静态解析失败或没有可静态提取内容的条目不算“漏解析”，否则补解析会反复空转。
  const unresolvedRefs = new Set()
  for (const item of Array.isArray(report?.unresolved) ? report.unresolved : []) {
    if (!/^模板(静态解析失败|无静态可解析内容)/.test(String(item?.reason ?? ''))) continue
    for (const source of item?.sources || []) unresolvedRefs.add(String(source))
  }
  const classifications = Array.isArray(parsed?.entryClassifications) ? parsed.entryClassifications : []
  const classifiedRefs = new Set(classifications.map(item => String(item?.ref || item?.id)))
  const classifiedNonMemory = new Set(classifications
    .filter(item => item?.kind === 'rule' || item?.kind === 'structure')
    .map(item => String(item.ref || item.id)))
  const missingEntries = (entries || [])
    .filter(entry => entry.enabled !== false && !used.has(String(entry.ref)) && !unresolvedRefs.has(String(entry.ref))
      && !classifiedNonMemory.has(String(entry.ref))
      && !(!classifiedRefs.has(String(entry.ref)) && isStructureMarkerEntry(entry)))
    .map(entry => ({
      ref: entry.ref,
      title: entry.title || entry.comment || '（无标题）',
      chars: String(entry.content || '').length,
    }))
  const factGroups = mergeableGroups(parsed?.facts, fact => fact?.title ? `${normalizeFactCategory(fact.category) || 'fact'}\u0000${lower(fact.title)}` : '', 'fact')
  const eventGroups = mergeableGroups(parsed?.events, event => lower(event?.title), 'event')
  const presetGroups = mergeableGroups(parsed?.presetNodes, item => lower(item?.title), 'presetNode')
  const sameNameEntities = duplicateGroups(parsed?.entities, entity => lower(entity?.name)).map(group => ({
    name: group[0]?.name || '',
    count: group.length,
    items: group.map(entity => ({
      key: entity.key,
      entityType: entity.entityType,
      types: entityTypesOf(entity),
      note: entity.note || '',
      sources: clone(entity.sources) || [],
    })),
  }))
  const aliasIndex = new Map()
  for (const entity of Array.isArray(parsed?.entities) ? parsed.entities : []) {
    for (const alias of Array.isArray(entity.aliases) ? entity.aliases : []) {
      const key = lower(alias)
      if (!key) continue
      if (!aliasIndex.has(key)) aliasIndex.set(key, { alias, entities: new Map() })
      aliasIndex.get(key).entities.set(entity.key, entity)
    }
  }
  const sharedAliases = [...aliasIndex.values()]
    .filter(entry => !isTitleLikeAlias(entry.alias))
    .filter(entry => entry.entities.size > 1)
    .map(entry => ({
      alias: entry.alias,
      entities: [...entry.entities.values()].map(entity => ({
        key: entity.key,
        name: entity.name || '',
        types: entityTypesOf(entity),
      })),
    }))
  return {
    missingEntries,
    unresolved: clone(report?.unresolved || []),
    characterProfileFacts: findCharacterProfileFacts(parsed).map(fact => ({
      id: fact.id,
      title: fact.title,
      text: fact.text,
      entityRefs: clone(fact.entityRefs) || [],
      sources: clone(fact.sources) || [],
      currentCategory: fact.category,
    })),
    duplicateGroups: {
      facts: factGroups.map(group => groupSummary(group, 'fact')),
      events: eventGroups.map(group => groupSummary(group, 'event')),
      presets: presetGroups.map(group => groupSummary(group, 'presetNode')),
    },
    sameNameEntities,
    sharedAliases,
    conditionGroupIssues: analyzeConditionGroupIssues(parsed, entries),
    variableDependencies: summarizeConditionVariableDependencies(parsed),
    roleViewLinks: analyzeRoleViewLinks(parsed),
    duplicateEntityNotes: findDuplicateEntityNotes(parsed),
    timeBoundProfiles: findTimeBoundProfiles(parsed),
    titleAliases: findTitleAliases(parsed),
    entityNoteProfiles: findEntityNoteProfiles(parsed),
    refIssues: {
      brokenRefs: findBrokenRefs(parsed),
      refCycles: findConditionGroupRefCycles(parsed),
    },
  }
}

// ----- 解析质量收口（§52）与引用检查（§51）程序规则 -----

function findDuplicateEntityNotes(parsed) {
  const out = []
  for (const entity of Array.isArray(parsed?.entities) ? parsed.entities : []) {
    if (!entity || typeof entity.note !== 'string' || !entity.note.trim()) continue
    const duplicates = findDuplicateNoteSegments(entity.note)
    if (!duplicates.length) continue
    out.push({
      key: entity.key,
      name: entity.name || '',
      note: entity.note,
      duplicates,
      sources: clone(entity.sources) || [],
    })
  }
  return out
}

function findTimeBoundProfiles(parsed) {
  const out = []
  for (const fact of Array.isArray(parsed?.facts) ? parsed.facts : []) {
    if (!isTimeBoundProfileFact(fact)) continue
    out.push({
      id: fact.id,
      title: fact.title || '',
      text: fact.text || '',
      sources: clone(fact.sources) || [],
    })
  }
  return out
}

function findTitleAliases(parsed) {
  const out = []
  for (const entity of Array.isArray(parsed?.entities) ? parsed.entities : []) {
    if (!entity || !entityTypesOf(entity).includes('person')) continue
    const aliases = (Array.isArray(entity.aliases) ? entity.aliases : [])
      .filter(alias => alias && alias !== entity.name && isTitleLikeAlias(alias))
    if (!aliases.length) continue
    out.push({
      key: entity.key,
      name: entity.name || '',
      aliases: uniqueStrings(aliases),
      sources: clone(entity.sources) || [],
    })
  }
  return out
}

const ENTITY_NOTE_PROFILE_HINT = /种族|性别|年龄|出生年|身份|所属|势力|等阶|等级|特殊标记|职业|阵营|称号|头衔/

function findEntityNoteProfiles(parsed) {
  const profileFactsByPerson = new Map()
  for (const fact of Array.isArray(parsed?.facts) ? parsed.facts : []) {
    if (String(fact?.category || '').toLowerCase() !== 'profile') continue
    for (const ref of Array.isArray(fact.entityRefs) ? fact.entityRefs : []) {
      if (!profileFactsByPerson.has(ref)) profileFactsByPerson.set(ref, [])
      profileFactsByPerson.get(ref).push(fact)
    }
  }
  const out = []
  for (const entity of Array.isArray(parsed?.entities) ? parsed.entities : []) {
    if (!entity || !entityTypesOf(entity).includes('person')) continue
    const note = typeof entity.note === 'string' ? entity.note.trim() : ''
    if (!note) continue
    const compactNote = note.replace(/\s+/g, '')
    const matchedFactIds = []
    for (const fact of profileFactsByPerson.get(entity.key) || []) {
      const compactText = String(fact.text || '').replace(/\s+/g, '')
      if (compactText.length >= 4 && (compactNote.includes(compactText) || compactText.includes(compactNote))) {
        if (fact.id && !matchedFactIds.includes(fact.id)) matchedFactIds.push(fact.id)
      }
    }
    const hinted = ENTITY_NOTE_PROFILE_HINT.test(note)
    if (!hinted && !matchedFactIds.length) continue
    out.push({
      key: entity.key,
      name: entity.name || '',
      note,
      reason: matchedFactIds.length ? 'overlap' : 'content',
      factIds: matchedFactIds,
      sources: clone(entity.sources) || [],
    })
  }
  return out
}

function findBrokenRefs(parsed) {
  const out = []
  for (const item of listWorldbookRefs(parsed)) {
    if (resolveWorldbookRef(parsed, item.ref).exists) continue
    out.push({
      ownerKind: item.ownerKind,
      ownerId: item.ownerId,
      ownerTitle: item.ownerTitle,
      ref: clone(item.ref),
      refKey: worldbookRefKey(item.ref),
    })
  }
  return out
}

function findConditionGroupRefCycles(parsed) {
  const groups = Array.isArray(parsed?.conditionGroups) ? parsed.conditionGroups : []
  const ids = new Set(groups.map(group => group?.id).filter(Boolean))
  const graph = new Map()
  for (const group of groups) {
    const targets = []
    for (const ref of Array.isArray(group?.refs) ? group.refs : []) {
      const kind = String(ref?.kind || '')
      const targetId = kind === 'conditionGroup' ? String(ref.id || '')
        : kind === 'conditionCase' ? String(ref.groupId || '')
        : ''
      if (targetId && ids.has(targetId) && !targets.includes(targetId)) targets.push(targetId)
    }
    graph.set(group.id, targets)
  }
  const cycles = []
  const seenCycles = new Set()
  const state = new Map()
  const stack = []
  const visit = id => {
    state.set(id, 1)
    stack.push(id)
    for (const next of graph.get(id) || []) {
      if (state.get(next) === 1) {
        const start = stack.indexOf(next)
        const cycle = stack.slice(start)
        // 同一环从不同起点遍历时归一化，避免重复报告。
        const rotations = cycle.map((_, index) => [...cycle.slice(index), ...cycle.slice(0, index)].join('→'))
        const key = rotations.sort()[0]
        if (!seenCycles.has(key)) {
          seenCycles.add(key)
          cycles.push(cycle)
        }
      } else if (!state.get(next)) {
        visit(next)
      }
    }
    stack.pop()
    state.set(id, 2)
  }
  for (const id of ids) if (!state.get(id)) visit(id)
  return cycles
}

export function reclassifyCharacterProfileFacts(parsed, ids = null) {
  const selected = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null
  const flagged = new Set(findCharacterProfileFacts(parsed).map(fact => fact.id))
  const next = clone(parsed || {})
  const changed = []
  for (const fact of next.facts || []) {
    if (fact.category === 'profile' || !flagged.has(fact.id)) continue
    if (selected && !selected.has(fact.id)) continue
    fact.category = 'profile'
    changed.push({ id: fact.id, title: fact.title })
  }
  return { parsed: next, changed }
}

function remapParticipants(participants, remap) {
  const out = []
  const seen = new Set()
  for (const participant of Array.isArray(participants) ? participants : []) {
    if (!participant || typeof participant !== 'object') continue
    const copy = clone(participant)
    copy.entityRef = remap(copy.entityRef)
    const key = `${copy.entityRef}\u0000${copy.role || ''}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(copy)
  }
  return out
}

export function mergeSameNameEntityTypes(parsed, name = '') {
  const next = clone(parsed || {})
  const targetName = String(name ?? '').trim().toLowerCase()
  const groups = duplicateGroups(next.entities, entity => lower(entity?.name))
    .filter(group => !targetName || lower(group[0]?.name) === targetName)
  if (!groups.length) return { parsed: next, merged: [] }
  const refMap = new Map()
  const removed = new Set()
  const replacements = new Map()
  const merged = []
  for (const group of groups) {
    const first = group[0]
    const types = uniqueStrings(group.flatMap(entity => entityTypesOf(entity)))
    const firstAliases = Array.isArray(first.aliases) ? first.aliases : []
    const otherAliases = group.slice(1)
      .flatMap(entity => [entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : [])])
      .filter(alias => alias && !isTitleLikeAlias(alias))
    const mergedEntity = {
      ...clone(first),
      entityType: types[0] || first.entityType,
      types,
      aliases: uniqueStrings([...firstAliases, ...otherAliases]).filter(alias => alias !== first.name),
      note: group.map(entity => String(entity.note || '')).sort((a, b) => b.length - a.length)[0] || '',
      sources: uniqueStrings(group.flatMap(entity => Array.isArray(entity.sources) ? entity.sources : [])),
      uncertain: group.some(entity => entity.uncertain === true),
    }
    replacements.set(first.key, mergedEntity)
    for (const entity of group) {
      if (entity.key === first.key) continue
      removed.add(entity.key)
      refMap.set(entity.key, first.key)
    }
    merged.push({
      name: first.name || '',
      keys: group.map(entity => entity.key),
      types,
    })
  }
  const remap = ref => refMap.get(ref) || ref
  next.entities = (next.entities || [])
    .filter(entity => !removed.has(entity.key))
    .map(entity => replacements.get(entity.key) || entity)
  for (const fact of next.facts || []) {
    fact.entityRefs = [...new Set((fact.entityRefs || []).map(remap))]
    fact.participants = remapParticipants(fact.participants, remap)
  }
  for (const event of next.events || []) {
    if (event.placeRef) event.placeRef = remap(event.placeRef)
    event.participants = remapParticipants(event.participants, remap)
  }
  for (const view of next.roleViews || []) {
    if (view.ownerRef) view.ownerRef = remap(view.ownerRef)
  }
  for (const field of ['latentSettings', 'presetNodes']) {
    for (const item of next[field] || []) {
      item.entityRefs = [...new Set((item.entityRefs || []).map(remap))]
    }
  }
  for (const group of next.conditionGroups || []) {
    for (const item of group.cases || []) {
      item.entityRefs = [...new Set((item.entityRefs || []).map(remap))]
    }
  }
  return { parsed: next, merged }
}

export function mergeEntitiesByKeys(parsed, keys, primaryKey = '') {
  const next = clone(parsed || {})
  const keyList = uniqueStrings(keys)
  if (keyList.length < 2) throw new Error('至少需要两个实体才能合并')
  const entities = Array.isArray(next.entities) ? next.entities : []
  const byKey = new Map(entities.map(entity => [entity.key, entity]))
  for (const key of keyList) {
    if (!byKey.has(key)) throw new Error(`实体不存在：${key}`)
  }
  const chosenPrimary = typeof primaryKey === 'string' && keyList.includes(primaryKey) ? primaryKey : keyList[0]
  const ordered = [chosenPrimary, ...keyList.filter(key => key !== chosenPrimary)]
  const group = ordered.map(key => byKey.get(key))
  const first = group[0]
  const types = uniqueStrings(group.flatMap(entity => entityTypesOf(entity)))
  const aliases = uniqueStrings([
    ...(Array.isArray(first.aliases) ? first.aliases : []),
    ...group.slice(1).flatMap(entity => [entity.name, ...(Array.isArray(entity.aliases) ? entity.aliases : [])])
      .filter(alias => alias && !isTitleLikeAlias(alias)),
  ]).filter(alias => alias && alias !== first.name)
  const mergedEntity = {
    ...clone(first),
    entityType: first.entityType,
    types,
    aliases,
    note: group.map(entity => String(entity.note || '')).sort((a, b) => b.length - a.length)[0] || '',
    sources: uniqueStrings(group.flatMap(entity => Array.isArray(entity.sources) ? entity.sources : [])),
    uncertain: group.some(entity => entity.uncertain === true),
  }
  const refMap = new Map()
  for (const key of ordered.slice(1)) refMap.set(key, chosenPrimary)
  const removed = new Set(ordered.slice(1))
  const remap = ref => refMap.get(ref) || ref
  next.entities = entities
    .filter(entity => !removed.has(entity.key))
    .map(entity => entity.key === chosenPrimary ? mergedEntity : entity)
  for (const fact of next.facts || []) {
    fact.entityRefs = [...new Set((fact.entityRefs || []).map(remap))]
    fact.participants = remapParticipants(fact.participants, remap)
  }
  for (const event of next.events || []) {
    if (event.placeRef) event.placeRef = remap(event.placeRef)
    event.participants = remapParticipants(event.participants, remap)
  }
  for (const view of next.roleViews || []) {
    if (view.ownerRef) view.ownerRef = remap(view.ownerRef)
  }
  for (const field of ['latentSettings', 'presetNodes']) {
    for (const item of next[field] || []) {
      item.entityRefs = [...new Set((item.entityRefs || []).map(remap))]
    }
  }
  for (const group of next.conditionGroups || []) {
    for (const item of group.cases || []) {
      item.entityRefs = [...new Set((item.entityRefs || []).map(remap))]
    }
  }
  return {
    parsed: next,
    merged: {
      keys: ordered,
      primaryKey: chosenPrimary,
      name: first.name || '',
      types,
    },
  }
}

export function setFactCategories(parsed, changes) {
  const next = clone(parsed || {})
  const factsById = new Map((next.facts || []).map(fact => [fact.id, fact]))
  const personKeys = new Set((next.entities || [])
    .filter(entity => entityTypesOf(entity).includes('person'))
    .map(entity => entity.key))
  const changed = []
  const allowed = new Set(['fact', 'relation', 'profile'])
  for (const change of Array.isArray(changes) ? changes : []) {
    const id = String(change?.id || '').trim()
    const category = normalizeFactCategory(change?.category)
    if (!id || !allowed.has(category)) throw new Error('事实归类参数无效')
    const fact = factsById.get(id)
    if (!fact) throw new Error(`事实不存在：${id}`)
    if (category === 'profile') {
      const refs = Array.isArray(fact.entityRefs) ? fact.entityRefs : []
      if (!refs.some(ref => personKeys.has(ref))) throw new Error(`人物档案事实必须关联人物实体：${id}`)
    }
    if (fact.category === category) continue
    changed.push({ id, title: fact.title || '', from: fact.category || '', to: category })
    fact.category = category
  }
  return { parsed: next, changed }
}

export function updateFactFields(parsed, changes) {
  const next = clone(parsed || {})
  const factsById = new Map((next.facts || []).map(fact => [fact.id, fact]))
  const allowed = new Set(['title', 'text', 'note', 'validFrom', 'validTo', 'relationType', 'uncertain'])
  const changed = []
  for (const change of Array.isArray(changes) ? changes : []) {
    const id = String(change?.id || '').trim()
    const fact = factsById.get(id)
    if (!fact) throw new Error(`事实不存在：${id}`)
    const fields = isPlainObject(change?.fields) ? change.fields : null
    if (!fields) throw new Error(`修复内容无效：${id}`)
    const keys = Object.keys(fields)
    if (!keys.length) throw new Error(`修复内容为空：${id}`)
    for (const key of keys) {
      if (!allowed.has(key)) throw new Error(`不允许修改字段：${key}`)
      const value = fields[key]
      if (key === 'uncertain') {
        if (typeof value !== 'boolean') throw new Error(`字段类型无效：${key}`)
      } else if (typeof value !== 'string') {
        throw new Error(`字段类型无效：${key}`)
      }
      if ((key === 'title' || key === 'text') && !value.trim()) {
        throw new Error(`字段不能为空：${key}`)
      }
    }
    for (const key of keys) fact[key] = fields[key]
    changed.push({ id, title: fact.title || '', fields: keys })
  }
  return { parsed: next, changed }
}

function timeScore(value) {
  const text = String(value ?? '').trim()
  if (!text) return 0
  const digits = /\d/.test(text)
  if (digits && /月/.test(text)) return 4
  if (digits && /年/.test(text)) return 3
  if (digits) return 2
  return 1
}

function yearOf(value) {
  const match = String(value ?? '').match(/\d{2,4}/)
  return match ? Number(match[0]) : Infinity
}

function chooseTime(values) {
  const list = values.filter(value => typeof value === 'string' && value.trim())
  if (!list.length) return ''
  return list.slice().sort((a, b) => {
    const scoreDiff = timeScore(b) - timeScore(a)
    if (scoreDiff) return scoreDiff
    const yearDiff = yearOf(a) - yearOf(b)
    if (yearDiff) return yearDiff
    return String(b).length - String(a).length
  })[0]
}

function triggerScore(value) {
  const text = String(value ?? '').trim()
  if (!text) return 0
  if (/条目列为可选未来身份/.test(text)) return 1
  return 2 + Math.min(text.length, 200) / 1000
}

function mergeRecordEvidence(group) {
  const out = []
  const seen = new Set()
  for (const item of group) {
    for (const entry of Array.isArray(item?.evidence) ? item.evidence : []) {
      if (!entry || !entry.source || !entry.quote) continue
      const key = `${entry.source}\u0000${entry.quote}`
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ ...entry, verified: entry.verified === true })
    }
  }
  return out
}

function applyMergedEvidence(merged, group) {
  if (!group.some(item => Array.isArray(item?.evidence) || item?.evidenceStatus)) return
  merged.evidence = mergeRecordEvidence(group)
  merged.evidenceStatus = merged.evidence.some(entry => entry.verified === true)
    ? 'verified'
    : (merged.evidence.length ? 'unverified' : 'missing')
}

// 合并重复记录时把指向被合并 id 的通用引用改写到保留 id，并按引用去重（§51.4）。
function remapRefList(refs, remap) {
  const out = []
  const seen = new Set()
  for (const ref of Array.isArray(refs) ? refs : []) {
    const next = remap(ref)
    const key = worldbookRefKey(next)
    if (key && seen.has(key)) continue
    if (key) seen.add(key)
    out.push(next)
  }
  return out
}

function remapParsedRecordRefs(parsed, kind, idMap) {
  if (!(idMap instanceof Map) || !idMap.size) return
  const remapOne = ref => {
    if (!ref || typeof ref !== 'object') return ref
    if (String(ref.kind) !== kind) return ref
    const mapped = idMap.get(String(ref.id || ''))
    return mapped ? { ...ref, id: mapped } : ref
  }
  for (const fact of Array.isArray(parsed?.facts) ? parsed.facts : []) {
    if (Array.isArray(fact?.refs)) fact.refs = remapRefList(fact.refs, remapOne)
  }
  for (const group of Array.isArray(parsed?.conditionGroups) ? parsed.conditionGroups : []) {
    if (Array.isArray(group?.refs)) group.refs = remapRefList(group.refs, remapOne)
  }
}

function mergeFacts(group, idMap) {
  const survivor = group.slice().sort((a, b) => String(b.text || '').length - String(a.text || '').length)[0]
  const merged = clone(survivor)
  merged.text = group.map(fact => String(fact.text || '')).sort((a, b) => b.length - a.length)[0] || ''
  merged.entityRefs = unionStrings(...group.map(fact => fact.entityRefs || []))
  merged.participants = uniqueObjects(group.flatMap(fact => fact.participants || []))
  merged.sources = unionStrings(...group.map(fact => fact.sources || []))
  merged.relationType = firstText(...group.map(fact => fact.relationType))
  merged.validFrom = firstText(...group.map(fact => fact.validFrom))
  merged.validTo = firstText(...group.map(fact => fact.validTo))
  merged.note = group.map(fact => String(fact.note || '')).sort((a, b) => b.length - a.length)[0] || ''
  merged.uncertain = group.some(fact => fact.uncertain === true)
  const mergedRefs = []
  const mergedRefKeys = new Set()
  for (const ref of group.flatMap(fact => Array.isArray(fact.refs) ? fact.refs : [])) {
    const key = worldbookRefKey(ref)
    if (!key || mergedRefKeys.has(key)) continue
    mergedRefKeys.add(key)
    mergedRefs.push(clone(ref))
  }
  if (mergedRefs.length) merged.refs = mergedRefs
  else delete merged.refs
  applyMergedEvidence(merged, group)
  for (const item of group) if (item.id && item.id !== merged.id) idMap.set(item.id, merged.id)
  return merged
}

function mergeEvents(group, idMap) {
  const merged = clone(group[0])
  const times = uniqueStrings(group.map(event => event.occurredAt))
  merged.occurredAt = chooseTime(times)
  merged.text = group.map(event => String(event.text || '')).sort((a, b) => b.length - a.length)[0] || ''
  merged.result = group.map(event => String(event.result || '')).sort((a, b) => b.length - a.length)[0] || ''
  merged.note = group.map(event => String(event.note || '')).sort((a, b) => b.length - a.length)[0] || ''
  if (times.length > 1) merged.note = [merged.note, `时间记载差异：${times.join('；')}`].filter(Boolean).join('；')
  merged.placeRef = firstText(...group.map(event => event.placeRef))
  merged.participants = uniqueObjects(group.flatMap(event => event.participants || []))
  merged.sources = unionStrings(...group.map(event => event.sources || []))
  merged.uncertain = group.some(event => event.uncertain === true)
  applyMergedEvidence(merged, group)
  for (const item of group) if (item.id && item.id !== merged.id) idMap.set(item.id, merged.id)
  return merged
}

function mergePresets(group, idMap) {
  const survivor = group.slice().sort((a, b) => triggerScore(b.trigger) - triggerScore(a.trigger))[0]
  const merged = clone(survivor)
  merged.trigger = group.map(item => item.trigger).sort((a, b) => triggerScore(b) - triggerScore(a))[0] || ''
  merged.timeAnchor = chooseTime(group.map(item => item.timeAnchor))
  merged.text = group.map(item => String(item.text || '')).sort((a, b) => b.length - a.length)[0] || ''
  merged.dependsOn = unionStrings(...group.map(item => item.dependsOn || []))
  merged.entityRefs = unionStrings(...group.map(item => item.entityRefs || []))
  merged.sources = unionStrings(...group.map(item => item.sources || []))
  merged.branch = firstText(...group.map(item => item.branch))
  merged.uncertain = group.some(item => item.uncertain === true)
  applyMergedEvidence(merged, group)
  for (const item of group) if (item.id && item.id !== merged.id) idMap.set(item.id, merged.id)
  return merged
}

function mergeArray(items, keyOf, mergeGroup, kind) {
  const groups = mergeableGroups(items, keyOf, kind)
  if (!groups.length) return { items: clone(items || []), groups: [], idMap: new Map() }
  const mergedIds = new Set()
  const idMap = new Map()
  const replacements = new Map()
  for (const group of groups) {
    const merged = mergeGroup(group, idMap)
    const groupIds = new Set(group.map(item => item.id))
    replacements.set(group[0].id, merged)
    for (const item of group) {
      if (item.id !== group[0].id) mergedIds.add(item.id)
      if (item.id !== merged.id) mergedIds.add(item.id)
    }
    // 保留合并后的项，删除组内其余项。
    for (const item of group) if (item.id !== group[0].id) idMap.set(item.id, group[0].id)
  }
  const out = []
  for (const item of items || []) {
    if (replacements.has(item.id)) {
      const merged = clone(replacements.get(item.id))
      merged.id = item.id
      out.push(merged)
    } else if (!mergedIds.has(item.id)) {
      out.push(clone(item))
    }
  }
  return { items: out, groups: groups.map(group => groupSummary(group, '')), idMap }
}

export function mergeDuplicateItems(parsed) {
  const next = clone(parsed || {})
  const factKey = fact => fact?.title ? `${normalizeFactCategory(fact.category) || 'fact'}\u0000${lower(fact.title)}` : ''
  const eventKey = event => lower(event?.title)
  const presetKey = item => lower(item?.title)
  const factResult = mergeArray(next.facts || [], factKey, mergeFacts, 'fact')
  const eventResult = mergeArray(next.events || [], eventKey, mergeEvents, 'event')
  const presetResult = mergeArray(next.presetNodes || [], presetKey, mergePresets, 'presetNode')
  next.facts = factResult.items
  next.events = eventResult.items
  next.presetNodes = presetResult.items
  remapParsedRecordRefs(next, 'fact', factResult.idMap)
  remapParsedRecordRefs(next, 'event', eventResult.idMap)
  remapParsedRecordRefs(next, 'presetNode', presetResult.idMap)
  for (const view of next.roleViews || []) {
    if (view.targetKind === 'fact' && factResult.idMap.has(view.targetId)) view.targetId = factResult.idMap.get(view.targetId)
    if (view.targetKind === 'event' && eventResult.idMap.has(view.targetId)) view.targetId = eventResult.idMap.get(view.targetId)
    if (view.targetKind === 'presetNode' && presetResult.idMap.has(view.targetId)) view.targetId = presetResult.idMap.get(view.targetId)
  }
  return {
    parsed: next,
    merged: {
      facts: factResult.groups.map(group => ({ ...group, kind: 'fact' })),
      events: eventResult.groups.map(group => ({ ...group, kind: 'event' })),
      presets: presetResult.groups.map(group => ({ ...group, kind: 'presetNode' })),
    },
  }
}

export function mergeDuplicateRecordGroup(parsed, kind, ids, primaryId = '') {
  const fieldOf = { fact: 'facts', event: 'events', presetNode: 'presetNodes' }
  const mergeOf = { fact: mergeFacts, event: mergeEvents, presetNode: mergePresets }
  const field = fieldOf[kind]
  if (!field || !mergeOf[kind]) throw new Error('不支持的重复项类型')
  const idList = uniqueStrings(ids)
  if (idList.length < 2) throw new Error('至少需要两条同名记录才能合并')
  const next = clone(parsed || {})
  const items = Array.isArray(next[field]) ? next[field] : []
  const byId = new Map(items.map(item => [item.id, item]))
  const chosenKeeper = typeof primaryId === 'string' && idList.includes(primaryId) ? primaryId : idList[0]
  const orderedIds = [chosenKeeper, ...idList.filter(id => id !== chosenKeeper)]
  const group = orderedIds.map(id => byId.get(id))
  if (group.some(item => !item)) throw new Error('找不到要合并的重复项')
  const base = group[0]
  const sameKey = group.every(item => {
    if (lower(item?.title) !== lower(base?.title)) return false
    return kind !== 'fact' || (normalizeFactCategory(item?.category) || 'fact') === (normalizeFactCategory(base?.category) || 'fact')
  })
  if (!sameKey) throw new Error('只能合并同标题同类型的重复项')
  if (!group.every(item => sameRecordCore(kind, base, item))) {
    throw new Error('同名记录核心字段不一致，不能合并，请人工核对')
  }
  const idMap = new Map()
  const merged = mergeOf[kind](group, idMap)
  merged.id = chosenKeeper
  const removed = new Set(orderedIds.filter(id => id !== chosenKeeper))
  next[field] = items
    .filter(item => !removed.has(item.id))
    .map(item => item.id === chosenKeeper ? merged : item)
  remapParsedRecordRefs(next, kind, new Map([...removed].map(id => [id, chosenKeeper])))
  for (const view of next.roleViews || []) {
    if (view.targetKind === kind && removed.has(view.targetId)) view.targetId = chosenKeeper
  }
  return {
    parsed: next,
    merged: {
      kind,
      ids: orderedIds,
      keeperId: chosenKeeper,
      title: merged.title || '',
      count: orderedIds.length,
    },
  }
}

function maxIdNumber(items, prefix) {
  let max = 0
  for (const item of items || []) {
    const match = String(item?.id || '').match(new RegExp(`^${prefix}_(\\d+)$`))
    if (match) max = Math.max(max, Number(match[1]))
  }
  return max
}

function renumberIncoming(parsed, target) {
  const next = clone(parsed || {})
  const maps = {}
  for (const [key, field, prefix] of [['facts', 'facts', 'fact'], ['events', 'events', 'event'], ['latentSettings', 'latentSettings', 'latent'], ['presetNodes', 'presetNodes', 'preset'], ['roleViews', 'roleViews', 'view'], ['conditionGroups', 'conditionGroups', 'condition']]) {
    const targetItems = target?.[field] || []
    let counter = maxIdNumber(targetItems, prefix) + 1
    maps[key] = new Map()
    for (const item of next[field] || []) {
      const oldId = item.id
      item.id = `${prefix}_${counter++}`
      if (oldId) maps[key].set(oldId, item.id)
    }
  }
  const remapIncomingRef = ref => {
    if (!ref || typeof ref !== 'object') return ref
    const kind = String(ref.kind || '')
    if (kind === 'conditionCase') {
      const mapped = maps.conditionGroups?.get(String(ref.groupId || ''))
      return mapped && mapped !== ref.groupId ? { ...ref, groupId: mapped } : ref
    }
    const field = { fact: 'facts', event: 'events', latentSetting: 'latentSettings', presetNode: 'presetNodes', conditionGroup: 'conditionGroups' }[kind]
    const mapped = field ? maps[field]?.get(String(ref.id || '')) : ''
    return mapped && mapped !== ref.id ? { ...ref, id: mapped } : ref
  }
  for (const fact of next.facts || []) {
    if (Array.isArray(fact.refs)) fact.refs = remapRefList(fact.refs, remapIncomingRef)
  }
  for (const group of next.conditionGroups || []) {
    if (Array.isArray(group.refs)) group.refs = remapRefList(group.refs, remapIncomingRef)
  }
  for (const view of next.roleViews || []) {
    const map = view.targetKind === 'fact' ? maps.facts
      : view.targetKind === 'event' ? maps.events
      : view.targetKind === 'latentSetting' ? maps.latentSettings
      : view.targetKind === 'presetNode' ? maps.presetNodes
      : null
    if (map && map.has(view.targetId)) view.targetId = map.get(view.targetId)
  }
  return next
}

export function mergeParsedForMissing(target, incoming) {
  const next = clone(target || {})
  const added = renumberIncoming(incoming, next)
  const entityByKey = new Map((next.entities || []).map(entity => [entity.key, entity]))
  for (const entity of added.entities || []) {
    const current = entityByKey.get(entity.key)
    if (!current) {
      next.entities = [...(next.entities || []), entity]
      entityByKey.set(entity.key, entity)
      continue
    }
    const types = unionStrings(entityTypesOf(current), entityTypesOf(entity))
    current.types = types
    current.entityType = types[0] || current.entityType
    current.aliases = unionStrings(
      current.aliases || [],
      (entity.aliases || []).filter(alias => !isTitleLikeAlias(alias)),
      entity.name && !isTitleLikeAlias(entity.name) ? [entity.name] : [],
    ).filter(alias => alias !== current.name)
    current.note = mergeNoteText(pickLonger(current.note, entity.note))
    current.sources = unionStrings(current.sources || [], entity.sources || [])
    current.uncertain = current.uncertain || entity.uncertain
  }
  const existingClassifications = Array.isArray(next.entryClassifications) ? next.entryClassifications : []
  for (const item of added.entryClassifications || []) {
    const index = existingClassifications.findIndex(existing => existing?.id === item?.id)
    if (index >= 0) existingClassifications[index] = item
    else existingClassifications.push(item)
  }
  next.entryClassifications = existingClassifications
  for (const field of ['facts', 'events', 'roleViews', 'latentSettings', 'presetNodes', 'conditionGroups']) {
    next[field] = [...(next[field] || []), ...(added[field] || [])]
  }
  return {
    parsed: next,
    added: {
      entities: (added.entities || []).length,
      facts: (added.facts || []).length,
      events: (added.events || []).length,
      roleViews: (added.roleViews || []).length,
      latentSettings: (added.latentSettings || []).length,
      presetNodes: (added.presetNodes || []).length,
      conditionGroups: (added.conditionGroups || []).length,
    },
  }
}
