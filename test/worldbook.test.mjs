import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WORLDBOOK_MODEL_SESSION_PREFIX,
  WORLDBOOK_MODEL_SYSTEM_PROMPT,
  WORLDBOOK_RECONCILE_MODEL_SYSTEM_PROMPT,
  DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K,
  MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K,
  MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K,
  addWorldbookVersion,
  applyWorldbookReconciliation,
  batchEnabledEntries,
  buildWorldbookConditionGroups,
  buildWorldbookParsePlan,
  buildWorldbookReconciliationChunks,
  buildWorldbookRules,
  buildWorldbookSourceIndex,
  buildWorldbookUserPrompt,
  compactWorldbooks,
  createEmptyWorldbooks,
  diffWorldbookVersions,
  entriesFromCardBook,
  estimateWorldbookTokens,
  isMixedEjsEntry,
  isRuleEntry,
  isStructureMarkerEntry,
  isTimeBoundProfileFact,
  isTitleLikeAlias,
  listWorldbookRefs,
  mergeNoteText,
  normalizeBookEntries,
  normalizeWorldbookAgentSession,
  normalizeWorldbookEditPending,
  normalizeWorldbookParseInputBudgetK,
  normalizeWorldbookProposal,
  normalizeWorldbookRefs,
  normalizeWorldbooks,
  parseModelJson,
  resolveWorldbookRef,
  restoreWorldbookVersion,
  rulesFromBookEntries,
  sourceKeyOf,
  worldbookDocStats,
  worldbookRefKey,
} from '../lib/worldbook.mjs'
import { RULE_INJECTION_SECTIONS, createMemoryService } from '../lib/service.mjs'
import { createEmptyStore, SCHEMA } from '../lib/store.mjs'
import { buildExportDocument, checksumOf, validateExportDocument } from '../lib/transfer.mjs'
import {
  DEFAULT_WORLDBOOK_PARSE_CONCURRENCY,
  MAX_WORLDBOOK_PARSE_CONCURRENCY,
  createEmptyPluginData,
  fitPluginData,
  normalizePluginData,
} from '../lib/logs.mjs'
import { analyzeWorldbookQuality, buildReportFromParsed, relinkRoleViews } from '../lib/worldbook-quality.mjs'

const AT = '2026-12-30T04:00:00.000Z'
const storedWorldbooksOf = pluginData => normalizeWorldbooks(JSON.parse(pluginData.value).worldbooks, { strict: true })
const clone = value => value == null ? value : JSON.parse(JSON.stringify(value))
const waitFor = async (check, timeout = 5000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('waitFor 超时')
}

function entry(source, ref, content, extra = {}) {
  return {
    uid: extra.uid ?? ref,
    ref,
    title: extra.title || '条目',
    comment: extra.title || '条目',
    enabled: extra.enabled !== false,
    constant: extra.constant === true,
    content,
    primaryKeys: extra.keys || [],
    secondaryKeys: extra.secondaryKeys || [],
    order: 100,
    position: 'before_char',
    depth: 4,
    role: 'system',
    source,
    revision: extra.revision ?? 'r1',
  }
}

const EXTRA_SOURCE = { kind: 'standalone', path: 'worldbooks/extra.json' }
const OTHER_SOURCE = { kind: 'card', cardPath: 'cards/other.png' }
const BOUND_SOURCE = { kind: 'standalone', path: 'worldbooks/bound.json' }
const HERO_SOURCE = { kind: 'card', cardPath: 'cards/hero.png' }

const fakeProposal = {
  entities: [
    { entityType: 'person', name: '张三', aliases: ['老张'], sources: ['entry:0'] },
    { entityType: 'person', name: '老张', sources: ['entry:0'], note: '别名的另一种写法' },
    { entityType: 'place', name: '霜降城', sources: ['entry:0'] },
    { entityType: 'organization', name: '守夜会', sources: ['entry:0'], uncertain: true },
  ],
  facts: [
    { category: 'fact', title: '北门宵禁', text: '戌时后北门关闭', entityRefs: ['place:霜降城'], sources: ['entry:0'] },
    {
      category: 'relation', title: '守夜', text: '守夜会守卫北门', relationType: '守卫',
      participants: [{ entityRef: 'organization:守夜会', role: '守卫' }, { entityRef: '老张', role: '守卫者' }],
      sources: ['entry:0'],
    },
  ],
  events: [{
    title: '北门旧事', text: '北门曾失火后重修', occurredAt: '三年前',
    placeRef: 'place:霜降城', participants: [{ entityRef: 'person:张三', role: '目击者' }], sources: ['entry:0'],
  }],
  roleViews: [
    { ownerRef: 'person:张三', about: '北门宵禁', awareness: '知道', sources: ['entry:0'] },
    { ownerRef: 'person:张三', about: '北门失火', awareness: '知道', sources: ['entry:0'] },
    { ownerRef: 'person:张三', about: '不存在的事', awareness: '知道', sources: ['entry:0'] },
  ],
  latentSettings: [{ title: '血月', text: '血月升起时北门会打开', condition: '血月升起', entityRefs: ['place:霜降城'], sources: ['entry:0'] }],
  presetNodes: [{
    title: '北门失火', text: '三天后北门会失火', timeAnchor: '三天后', trigger: '第三天夜里',
    entityRefs: ['place:霜降城'], dependsOn: ['北门宵禁'], branch: '主分支', sources: ['entry:0'],
  }],
  unresolved: [{ text: '某段无法归类', reason: '测试内容', sources: ['entry:0'] }],
  uncertain: [],
}

// ---------- 纯逻辑 ----------

test('快照条目映射：ST 字段转成宿主条目形状，保留原文与停用标记', () => {
  const source = { kind: 'card', cardPath: 'cards/hero.png' }
  const list = entriesFromCardBook({
    name: '卡内书',
    entries: [
      { keys: ['北门', '城门'], secondary_keys: ['雪'], content: '北门在雪线北侧。', comment: '北门', enabled: true, insertion_order: 7, disable: false },
      { key: '旧事', content: '停用内容', comment: '停用条', enabled: false, disable: true },
    ],
  }, source)
  assert.equal(list.length, 2)
  assert.equal(list[0].ref, 'entry:0')
  assert.equal(list[0].title, '北门')
  assert.equal(list[0].content, '北门在雪线北侧。')
  assert.deepEqual(list[0].primaryKeys, ['北门', '城门'])
  assert.deepEqual(list[0].secondaryKeys, ['雪'])
  assert.equal(list[0].order, 7)
  assert.equal(list[0].enabled, true)
  assert.deepEqual(list[0].source, source)
  assert.equal(list[1].enabled, false)
  assert.equal(list[1].ref, 'entry:1')
})

test('来源键区分独立世界书与人物卡内置世界书；模型输出解析保留围栏内 JSON', () => {
  assert.equal(sourceKeyOf({ kind: 'standalone', path: 'worldbooks/a.json' }), 'standalone:worldbooks/a.json')
  assert.equal(sourceKeyOf({ kind: 'card', cardPath: 'cards/a.png' }), 'card:cards/a.png')
  assert.throws(() => sourceKeyOf({ kind: 'unknown' }), error => error.code === 'INVALID_ARGUMENT')
  const parsed = parseModelJson('说明\n```json\n{"entities":[]}\n```\n结束')
  assert.deepEqual(parsed, { entities: [] })
  assert.throws(() => parseModelJson('不是 JSON'), error => error.code === 'MODEL_OUTPUT_INVALID')
})

test('提案归一化：实体别名合并、引用解析、条件与预设分类、报告', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '北门与守夜会。'),
    entry(EXTRA_SOURCE, 'entry:1', '三天后北门会失火。', { enabled: false }),
  ])
  const { parsed, report } = normalizeWorldbookProposal(fakeProposal, entries)
  assert.equal(parsed.entities.length, 3)
  const person = parsed.entities.find(item => item.key === 'person:张三')
  assert.ok(person)
  assert.deepEqual(person.aliases, ['老张'])
  assert.deepEqual(person.sources, ['entry:0'])
  assert.match(person.note, /别名的另一种写法/)
  const relation = parsed.facts.find(item => item.category === 'relation')
  assert.equal(relation.relationType, '守卫')
  assert.deepEqual(new Set(relation.participants.map(item => item.entityRef)), new Set(['organization:守夜会', 'person:张三']))
  assert.equal(parsed.facts.find(item => item.category === 'fact').entityRefs[0], 'place:霜降城')
  assert.equal(parsed.events[0].placeRef, 'place:霜降城')
  assert.equal(parsed.roleViews.length, 3)
  const knownFact = parsed.roleViews.find(item => item.about === '北门宵禁')
  assert.equal(knownFact.targetKind, 'fact')
  assert.equal(knownFact.targetId, parsed.facts.find(item => item.title === '北门宵禁').id)
  const knownPreset = parsed.roleViews.find(item => item.about === '北门失火')
  assert.equal(knownPreset.targetKind, 'presetNode')
  assert.equal(knownPreset.targetId, parsed.presetNodes[0].id)
  const looseView = parsed.roleViews.find(item => item.about === '不存在的事')
  assert.equal(looseView.targetKind, '')
  assert.equal(parsed.latentSettings[0].condition, '血月升起')
  assert.equal(parsed.presetNodes[0].state, 'untriggered')
  assert.equal(parsed.presetNodes[0].timeAnchor, '三天后')
  assert.equal(report.counts.entities, 3)
  assert.equal(report.counts.facts, 2)
  assert.equal(report.counts.relations, 1)
  assert.equal(report.counts.roleViews, 3)
  assert.equal(report.counts.latentSettings, 1)
  assert.equal(report.counts.presetNodes, 1)
  assert.ok(report.unresolved.some(item => item.reason === '测试内容'))
  assert.ok(report.uncertain.some(item => item.kind === 'roleView' && /未找到对应的共享/.test(item.reason)))
  assert.ok(report.uncertain.some(item => item.kind === 'entity' && item.title === '守夜会'))
  assert.ok(report.conditionalUntriggered.some(item => item.kind === 'presetNode' && item.title === '北门失火'))
})

test('提案校验：无有效来源、无法解析的引用、只有知晓以外的认知都会被隔离', () => {
  const entries = normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '原文')])
  const { parsed, report } = normalizeWorldbookProposal({
    entities: [
      { entityType: 'person', name: '甲', sources: ['entry:99'] },
      { entityType: 'place', name: '丙', sources: ['entry:0'] },
    ],
    facts: [
      { category: 'fact', title: '无来源', text: '内容', sources: [] },
      { category: 'fact', title: '坏引用', text: '内容', entityRefs: ['person:不存在'], sources: ['entry:0'] },
    ],
    events: [{ title: '坏地点', text: '内容', placeRef: 'bogus', sources: ['entry:0'] }],
    roleViews: [{ ownerRef: 'person:甲', about: 'x', awareness: '相信', sources: ['entry:0'] }],
    latentSettings: [{ title: '缺内容', text: '', sources: ['entry:0'] }],
    presetNodes: [{ title: '节点', text: '未来', sources: ['entry:0'] }],
  }, entries)
  assert.equal(parsed.entities.length, 1)
  assert.equal(parsed.entities[0].name, '丙')
  assert.equal(parsed.facts.length, 0)
  assert.equal(parsed.events.length, 0)
  assert.equal(parsed.roleViews.length, 0)
  assert.equal(parsed.presetNodes.length, 1)
  assert.ok(report.unresolved.length >= 6)
})

test('角色视角只按共享命题标题建立连接，正文相同不误连；同实体重复 note 去重', () => {
  const entries = normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '原文')])
  const { parsed, report } = normalizeWorldbookProposal({
    entities: [
      { entityType: 'person', name: '甲', note: '守夜人；北门卫兵', sources: ['entry:0'] },
      { entityType: 'person', name: '甲', note: '守夜人；北门卫兵', sources: ['entry:0'] },
    ],
    facts: [{ category: 'fact', title: '正式标题', text: '正文内容', sources: ['entry:0'] }],
    roleViews: [
      { ownerRef: 'person:甲', about: '正式标题', sources: ['entry:0'] },
      { ownerRef: 'person:甲', about: '正文内容', sources: ['entry:0'] },
    ],
  }, entries)
  assert.equal(parsed.entities.length, 1)
  assert.equal(parsed.entities[0].note, '守夜人；北门卫兵')
  assert.equal(parsed.roleViews.length, 2)
  const byTitle = parsed.roleViews.find(item => item.about === '正式标题')
  assert.equal(byTitle.targetKind, 'fact')
  assert.equal(byTitle.targetId, parsed.facts[0].id)
  // about 等于某条事实的正文、不等于任何标题时，不再误连到那条事实。
  const byBody = parsed.roleViews.find(item => item.about === '正文内容')
  assert.equal(byBody.targetKind, '')
  assert.equal(byBody.targetId, '')
  assert.ok(report.uncertain.some(item => item.kind === 'roleView' && /正文内容/.test(item.title)))
})

test('模型返回的未知顶层字段记入未解析报告，不静默丢弃', () => {
  const entries = normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '原文')])
  const { parsed, report } = normalizeWorldbookProposal({
    entities: [{ entityType: 'person', name: '甲', sources: ['entry:0'] }],
    outline: [
      { title: '第一幕', text: '开头', sources: ['entry:0'] },
      { title: '第二幕', text: '结尾', sources: ['entry:0'] },
    ],
    authorNote: '作者备注',
    emptyExtra: [],
  }, entries)
  assert.equal(parsed.entities.length, 1)
  const outlineItems = report.unresolved.filter(item => /outline/.test(item.reason))
  assert.ok(outlineItems.some(item => item.text === '开头' && item.sources.includes('entry:0')))
  assert.ok(outlineItems.some(item => item.text === '结尾'))
  assert.ok(report.unresolved.some(item => /authorNote/.test(item.reason) && item.text === '作者备注'))
  assert.equal(report.unresolved.some(item => /emptyExtra/.test(item.reason)), false)
  assert.equal(report.unresolved.some(item => /未识别字段：(entities|facts|events|roleViews|latentSettings|presetNodes|unresolved|uncertain)/.test(item.reason)), false)
})

test('分批只送启用条目，并合并为同一批模型输出', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '启用一'),
    entry(EXTRA_SOURCE, 'entry:1', '停用内容', { enabled: false }),
    entry(EXTRA_SOURCE, 'entry:2', '启用二'),
  ])
  const batches = batchEnabledEntries(entries)
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].map(item => item.id), ['entry:0', 'entry:2'])
  const prompt = buildWorldbookUserPrompt(batches[0])
  assert.match(prompt, /entry:0/)
  assert.doesNotMatch(prompt, /停用内容/)
  const split = batchEnabledEntries(entries, { maxEntries: 1 })
  assert.equal(split.length, 2)
  const longText = '山门在雪线北侧，夜里只有守夜人点灯。'.repeat(40)
  const longEntries = normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:9', longText, { title: '长条目' })])
  const chunks = batchEnabledEntries(longEntries, { maxChars: 500 })
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every(batch => batch.every(item => item.id === 'entry:9')))
  assert.equal(chunks.flat().map(item => item.content).join(''), longText)
})

test('条目分类：整条规则、结构标记、混合 EJS 与普通设定分开', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '规则正文', { title: '[战斗回合协议]' }),
    entry(EXTRA_SOURCE, 'entry:1', '控制器正文', { title: '神明/信仰神术控制器' }),
    entry(EXTRA_SOURCE, 'entry:2', '任务管理器正文', { title: '主线任务管理器' }),
    entry(EXTRA_SOURCE, 'entry:3', '推进协议正文', { title: '主线推进协议' }),
    entry(EXTRA_SOURCE, 'entry:4', '变量定义', { title: '变量列表' }),
    entry(EXTRA_SOURCE, 'entry:5', '命名规则', { title: '体系/命名与语素规则' }),
    entry(EXTRA_SOURCE, 'entry:6', '<世界观·种族>', { title: '种族' }),
    entry(EXTRA_SOURCE, 'entry:7', '<% const rows = [1, 2] %>\n远古设定正文', { title: 'NPC速览' }),
    entry(EXTRA_SOURCE, 'entry:8', '<%= era %>\n纪元设定正文', { title: '纪元触发器' }),
    entry(EXTRA_SOURCE, 'entry:9', '<% const bond = 1 %>\n羁绊设定正文', { title: '世界/四传奇·羁绊' }),
    entry(EXTRA_SOURCE, 'entry:10', '<% const maze = 1 %>\n迷宫设定正文', { title: '体系/迷宫' }),
    entry(EXTRA_SOURCE, 'entry:11', '停用的规则', { title: '[停用规则]', enabled: false }),
    entry(EXTRA_SOURCE, 'entry:12', '<指令>\n**以下开始**', { title: '非世界观标签' }),
  ])
  assert.equal(isRuleEntry(entries[0]), true)
  assert.equal(isRuleEntry(entries[1]), true)
  assert.equal(isRuleEntry(entries[2]), true)
  assert.equal(isRuleEntry(entries[3]), true)
  assert.equal(isRuleEntry(entries[4]), true)
  assert.equal(isRuleEntry(entries[5]), false)
  assert.equal(isRuleEntry(entries[10]), false)
  assert.equal(isStructureMarkerEntry(entries[6]), true)
  assert.equal(isMixedEjsEntry(entries[7]), true)
  assert.equal(isMixedEjsEntry(entries[8]), true)
  assert.equal(isMixedEjsEntry(entries[9]), true)
  assert.equal(isMixedEjsEntry(entries[10]), false)
  assert.equal(isMixedEjsEntry(entries[5]), false)
  assert.equal(isStructureMarkerEntry(entries[12]), false)

  const staticRules = rulesFromBookEntries(entries)
  assert.deepEqual(staticRules.map(rule => rule.id), [
    'rule:entry:entry:0',
    'rule:entry:entry:1',
    'rule:entry:entry:2',
    'rule:entry:entry:3',
    'rule:entry:entry:4',
  ])
  assert.ok(staticRules.every(rule => rule.kind === 'entry' && rule.sources.length === 1))

  const batches = batchEnabledEntries(entries)
  const batchedIds = batches.flat().map(item => item.id).sort()
  const enabledRefs = entries.filter(entry => entry.enabled !== false).map(entry => entry.ref).sort()
  assert.deepEqual(batchedIds, enabledRefs)
  const mixed = batches.flat().find(item => item.id === 'entry:8')
  assert.equal(Object.hasOwn(mixed, 'runtime'), false)
  assert.ok(batches.flat().some(item => item.id === 'entry:0' || item.id === 'entry:6'))
})

test('模板条目经静态预处理后进入模型，原始 EJS／宏语法不再送出', () => {
  const ejs = '<% var _ROWS = [{ 名: "甲", 类别: "地点" }, { 名: "乙", 类别: "人物" }]; %><% if (阶段 === "一") { %>阶段一的世界设定正文<% } else { %>阶段二的世界设定正文<% } %>'
  const macro = '前文{{if .阶段 >= 2}}高阶段正文{{else}}低阶段正文{{/if}}{{user}}'
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', ejs, { title: 'EJS设定' }),
    entry(EXTRA_SOURCE, 'entry:1', macro, { title: '宏设定' }),
  ])
  const batches = batchEnabledEntries(entries)
  const items = batches.flat()
  const ejsItem = items.find(item => item.id === 'entry:0')
  const macroItem = items.find(item => item.id === 'entry:1')
  assert.ok(ejsItem && macroItem)
  assert.equal(ejsItem.content.includes('<%'), false)
  assert.equal(ejsItem.content.includes('阶段一的世界设定正文'), false)
  assert.equal(ejsItem.content.includes('阶段二的世界设定正文'), false)
  assert.equal(ejsItem.content.includes('【条件：'), false)
  assert.match(ejsItem.content, /【数据表：_ROWS】/)
  assert.match(ejsItem.content, /"名":"甲"/)
  assert.equal(ejsItem.conditionBranches.length, 2)
  assert.match(ejsItem.conditionBranches[0].text, /阶段一的世界设定正文/)
  assert.match(ejsItem.conditionBranches[1].text, /阶段二的世界设定正文/)
  assert.equal(ejsItem.conditionBranches[1].conditions[0].op, 'not')
  assert.equal(ejsItem.template.syntaxes.ejs, true)
  assert.equal(macroItem.content.includes('{{'), false)
  assert.match(macroItem.content, /前文/)
  assert.equal(macroItem.content.includes('高阶段正文'), false)
  assert.equal(macroItem.content.includes('低阶段正文'), false)
  assert.equal(macroItem.conditionBranches.length, 2)
  assert.match(macroItem.conditionBranches[0].text, /高阶段正文/)
  assert.match(macroItem.conditionBranches[1].text, /低阶段正文/)
  assert.equal(macroItem.template.syntaxes.stMacros, true)
  const prompt = buildWorldbookUserPrompt(batches[0])
  assert.equal(prompt.includes('<%'), false)
  assert.equal(prompt.includes('{{user}}'), false)
  assert.match(prompt, /conditionBranches/)
})

test('模板解析失败或没有静态正文时只送分类预览，并写入未解析报告', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '<% if ( %>坏模板<% } %>', { title: '坏模板' }),
    entry(EXTRA_SOURCE, 'entry:1', '<%= runtimeValue %>', { title: '纯输出模板' }),
  ])
  const items = batchEnabledEntries(entries).flat()
  assert.equal(items.length, 2)
  assert.ok(items.every(item => item.classificationOnly === true))
  assert.ok(items.every(item => item.conditionBranches === undefined))
  const { report } = normalizeWorldbookProposal({}, entries)
  assert.ok(report.unresolved.some(item => item.sources.includes('entry:0') && item.reason === '模板静态解析失败'))
  assert.ok(report.unresolved.some(item => item.sources.includes('entry:1') && item.reason === '模板无静态可解析内容'))
})

test('条件变体组：每个模板条目一组，保留分支、变量、激活、数据表并自动关联实体', () => {
  const ejs = '<% const _ROWS = [{ 名: "甲" }]; %><% if (stat_data.阶段 === "一") { %>阶段一的张三状态<% } else { %>阶段二的李四状态<% } %>'
  const sourceEntry = entry(EXTRA_SOURCE, 'entry:0', ejs, { title: '阶段状态', keys: ['阶段'] })
  sourceEntry.probability = 40
  const entries = normalizeBookEntries([sourceEntry])
  const rawGroups = buildWorldbookConditionGroups(entries)
  assert.equal(rawGroups.length, 1)
  assert.equal(rawGroups[0].cases.length, 2)
  const { parsed, report } = normalizeWorldbookProposal({
    entities: [
      { entityType: 'person', name: '张三', sources: ['entry:0'] },
      { entityType: 'person', name: '李四', sources: ['entry:0'] },
    ],
    conditionGroups: rawGroups,
  }, entries)
  assert.equal(parsed.conditionGroups.length, 1)
  const group = parsed.conditionGroups[0]
  assert.equal(group.id, 'condition_1')
  assert.equal(group.title, '阶段状态')
  assert.deepEqual(group.sources, ['entry:0'])
  assert.equal(group.cases.length, 2)
  assert.equal(group.cases[0].order, 1)
  assert.equal(group.cases[1].order, 2)
  assert.ok(group.variables.some(variable => String(variable.path || variable.raw || '').includes('阶段')))
  assert.equal(group.activation.keys[0], '阶段')
  assert.equal(group.activation.probability, 40)
  assert.equal(group.tables.length, 1)
  assert.equal(group.tables[0].name, '_ROWS')
  assert.deepEqual(group.cases[0].entityRefs, ['person:张三'])
  assert.deepEqual(group.cases[1].entityRefs, ['person:李四'])
  assert.equal(report.counts.conditionGroups, 1)
  assert.equal(report.conditionalUntriggered.some(item => item.kind === 'conditionGroup'), true)
})

test('条件变体组：跨批核对合并实体后分支引用跟随合并结果', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '<% if (夜) { %>老张戒备<% } %>', { title: '戒备状态' }),
  ])
  const normalized = normalizeWorldbookProposal({
    entities: [
      { entityType: 'person', name: '张三', sources: ['entry:0'] },
      { entityType: 'person', name: '老张', sources: ['entry:0'] },
    ],
    conditionGroups: buildWorldbookConditionGroups(entries),
  }, entries)
  assert.deepEqual(normalized.parsed.conditionGroups[0].cases[0].entityRefs, ['person:老张'])
  const applied = applyWorldbookReconciliation(normalized.parsed, normalized.report, [{
    entityMerges: [{ from: 'person:老张', into: 'person:张三', confidence: 'high', reason: '同一个人' }],
    recordMerges: [],
    conflicts: [],
  }], entries)
  assert.deepEqual(applied.parsed.conditionGroups[0].cases[0].entityRefs, ['person:张三'])
})

test('条件变体组：只在模板条件分支出现的内容也算已解析来源', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '<% if (雨) { %>北门关闭<% } %>', { title: '天气状态' }),
  ])
  const normalized = normalizeWorldbookProposal({
    entities: [],
    conditionGroups: buildWorldbookConditionGroups(entries),
  }, entries)
  const quality = analyzeWorldbookQuality({
    entries,
    parsed: normalized.parsed,
    rules: [],
    report: normalized.report,
  })
  assert.deepEqual(quality.missingEntries, [])
})

test('超长模板条目不经拆分而整条单独成批', () => {
  const longStatic = '纪元设定正文'.repeat(4000)
  const longEjs = `<% if (x) { %>${longStatic}<% } %>\n纪元触发器尾部`
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', longEjs, { title: '纪元触发器' }),
    entry(EXTRA_SOURCE, 'entry:1', '普通设定', { title: '普通条目' }),
  ])
  const batches = batchEnabledEntries(entries)
  assert.equal(batches.length, 2)
  assert.deepEqual(batches[0].map(item => item.id), ['entry:0'])
  assert.equal(batches[0][0].content.includes('<%'), false)
  assert.equal(batches[0][0].content.includes('纪元设定正文'), false)
  assert.match(batches[0][0].content, /纪元触发器尾部/)
  assert.match(batches[0][0].conditionBranches[0].text, /纪元设定正文/)
  assert.ok(batches[0][0].template)
  assert.equal(Object.hasOwn(batches[0][0], 'runtime'), false)
  assert.deepEqual(batches[1].map(item => item.id), ['entry:1'])
})

test('分批：共享关键词或标题词的条目相邻成组，提示附全书启用目录', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '张三正文', { title: '张三·人物', keys: ['张三'] }),
    entry(EXTRA_SOURCE, 'entry:1', '天气正文', { title: '天气系统', keys: ['天气'] }),
    entry(EXTRA_SOURCE, 'entry:2', '张三羁绊', { title: '张三·羁绊', keys: ['张三'] }),
    entry(EXTRA_SOURCE, 'entry:3', '停用张三', { title: '张三·停用', keys: ['张三'], enabled: false }),
  ])
  const batches = batchEnabledEntries(entries, { maxEntries: 2 })
  assert.deepEqual(batches.map(batch => batch.map(item => item.id)), [['entry:0', 'entry:2'], ['entry:1']])
  const plan = buildWorldbookParsePlan(entries, { maxEntries: 2 })
  assert.equal(plan.version, 7)
  assert.deepEqual(plan.directory.map(row => row.id), ['entry:0', 'entry:1', 'entry:2'])
  const prompt = buildWorldbookUserPrompt(plan.batches[0], { directory: plan.directory })
  assert.match(prompt, /"directory"/)
  assert.match(prompt, /"title":\s*"天气系统"/)
  assert.doesNotMatch(prompt, /停用张三/)
})

test('解析预算：默认 20K token 含系统提示与目录，批次估算不超过预算', () => {
  assert.equal(DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K, 20)
  assert.equal(normalizeWorldbookParseInputBudgetK(undefined), 20)
  assert.equal(normalizeWorldbookParseInputBudgetK(1), MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K)
  assert.equal(normalizeWorldbookParseInputBudgetK(9999), MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K)
  assert.ok(estimateWorldbookTokens('中文') > 0)
  const entries = normalizeBookEntries(Array.from({ length: 21 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条原文。`.repeat(20), { title: `条目 ${index}` })))
  const normal = buildWorldbookParsePlan(entries)
  const wide = buildWorldbookParsePlan(entries, { inputBudgetK: 4 })
  assert.equal(normal.budgetTokens, 20000)
  assert.equal(wide.budgetTokens, 4000)
  assert.equal(normal.inputBudgetK, 20)
  assert.equal(wide.inputBudgetK, 4)
  assert.ok(wide.batches.length > normal.batches.length)
  for (const plan of [normal, wide]) {
    for (const batch of plan.batches) {
      const total = estimateWorldbookTokens(WORLDBOOK_MODEL_SYSTEM_PROMPT)
        + estimateWorldbookTokens(buildWorldbookUserPrompt(batch, { directory: plan.directory }))
      assert.ok(total <= plan.budgetTokens, `批次估算 ${total} 应不超过预算 ${plan.budgetTokens}`)
    }
  }
  const bigTemplate = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', `<% if (x) { %>${'长文'.repeat(4000)}<% } %>`, { title: '大模板' }),
  ])
  const bigPlan = buildWorldbookParsePlan(bigTemplate, { inputBudgetK: 4 })
  const bigItem = bigPlan.batches.flat()[0]
  assert.equal(bigItem.classificationOnly, true)
  assert.ok(bigItem.contentChars > bigItem.content.length)
  const bigTotal = estimateWorldbookTokens(WORLDBOOK_MODEL_SYSTEM_PROMPT)
    + estimateWorldbookTokens(buildWorldbookUserPrompt(bigPlan.batches[0], { directory: bigPlan.directory }))
  assert.ok(bigTotal <= bigPlan.budgetTokens)
})

test('跨批核对：同类型实体与确定重复记录自动合并，跨类型和矛盾只记未解析', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '张三在甲地。', { title: '甲' }),
    entry(EXTRA_SOURCE, 'entry:1', '老张也在甲地。', { title: '乙' }),
  ])
  const normalized = normalizeWorldbookProposal({
    entities: [
      { entityType: 'person', name: '张三', sources: ['entry:0'] },
      { entityType: 'person', name: '老张', sources: ['entry:1'] },
      { entityType: 'organization', name: '张三', sources: ['entry:0'] },
    ],
    facts: [
      { category: 'fact', title: '地点', text: '张三在甲地。', entityRefs: ['person:张三', 'organization:张三'], sources: ['entry:0'] },
      { category: 'fact', title: '地点', text: '张三在甲地', entityRefs: ['person:张三', 'organization:张三'], sources: ['entry:1'] },
      { category: 'fact', title: '旧称', text: '老张在甲地。', entityRefs: ['person:老张'], sources: ['entry:1'] },
    ],
  }, entries)
  const chunks = buildWorldbookReconciliationChunks(normalized.parsed)
  assert.equal(chunks.length, 1)
  assert.match(chunks[0].prompt, /跨批汇总核对/)
  assert.match(chunks[0].prompt, /"kind":\s*"entity"/)
  const applied = applyWorldbookReconciliation(normalized.parsed, normalized.report, [{
    entityMerges: [
      { from: 'person:老张', into: 'person:张三', confidence: 'high', reason: '同一个人' },
      { from: 'person:张三', into: 'organization:张三', confidence: 'high', reason: '同名' },
    ],
    recordMerges: [
      { kind: 'fact', from: 'fact_2', into: 'fact_1', confidence: 'high', reason: '重复事实' },
    ],
    conflicts: [
      { title: '时间冲突', text: '甲地与乙地时间矛盾', reason: '时间线冲突', sources: ['entry:1'] },
    ],
  }], entries)
  const person = applied.parsed.entities.find(entity => entity.key === 'person:张三')
  assert.ok(person)
  assert.ok(person.aliases.includes('老张'))
  assert.equal(applied.parsed.entities.length, 2)
  assert.equal(applied.parsed.facts.length, 2)
  const mergedFact = applied.parsed.facts.find(fact => fact.id === 'fact_1')
  assert.deepEqual(mergedFact.sources.sort(), ['entry:0', 'entry:1'])
  const oldNameFact = applied.parsed.facts.find(fact => fact.title === '旧称')
  assert.deepEqual(oldNameFact.entityRefs, ['person:张三'])
  assert.ok(applied.report.unresolved.some(item => item.reason.includes('跨批核对') && item.text.includes('时间冲突')))
  assert.ok(applied.report.unresolved.some(item => item.reason.includes('不同实体类型')))
})

test('跨批核对：候选分块与系统提示合计遵守单次输入预算', () => {
  const entries = normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '甲地设定。', { title: '甲' })])
  const facts = Array.from({ length: 20 }, (_, index) => ({
    category: 'fact', title: `事实${index}`, text: '甲地内容'.repeat(60), sources: ['entry:0'],
  }))
  const normalized = normalizeWorldbookProposal({ facts }, entries)
  const chunks = buildWorldbookReconciliationChunks(normalized.parsed, { budgetTokens: 4000 })
  assert.ok(chunks.length > 1)
  for (const chunk of chunks) {
    const total = estimateWorldbookTokens(WORLDBOOK_RECONCILE_MODEL_SYSTEM_PROMPT)
      + estimateWorldbookTokens(chunk.prompt)
    assert.ok(total <= 4000, `核对分块估算 ${total} 应不超过 4000`)
  }
})

test('混合条目的运行规则与整条规则分开归一化，非混合来源的运行规则被隔离', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '世界设定正文', { title: '世界' }),
    entry(EXTRA_SOURCE, 'entry:1', '规则全文', { title: '[战斗回合协议]' }),
    entry(EXTRA_SOURCE, 'entry:2', '<% const era = 1 %>\n纪元设定正文', { title: '纪元触发器' }),
    entry(EXTRA_SOURCE, 'entry:3', '<% const old = 1 %>\n停用设定', { title: '纪元触发器', enabled: false }),
    entry(EXTRA_SOURCE, 'entry:4', '<% const era2 = 1 %>\n纪元设定正文二', { title: '纪元触发器' }),
  ])
  const normalized = normalizeWorldbookProposal({
    entities: [],
    entryClassifications: [
      { id: 'entry:0', kind: 'setting' },
      { id: 'entry:1', kind: 'rule' },
      { id: 'entry:2', kind: 'mixed' },
      { id: 'entry:4', kind: 'mixed' },
    ],
    rules: [
      { title: '纪元切换', text: '条件满足时切换纪元。', trigger: '每年', sources: ['entry:2'] },
      { title: '错误来源', text: '这条不应成为规则。', sources: ['entry:0'] },
      { title: '重复', text: '相同规则。', sources: ['entry:2'] },
      { title: '重复', text: '相同规则。', sources: ['entry:4', 'entry:0'] },
      { title: '停用来源', text: '不应成为规则。', sources: ['entry:3'] },
    ],
  }, entries)
  assert.equal(normalized.rules.length, 2)
  assert.equal(normalized.rules[0].title, '纪元切换')
  assert.deepEqual(normalized.rules[1].sources, ['entry:2', 'entry:4'])
  assert.ok(normalized.report.unresolved.some(item => item.text === '错误来源' && /不是混合条目/.test(item.reason)))
  assert.ok(normalized.report.unresolved.some(item => item.text === '停用来源' && /不是混合条目/.test(item.reason)))
  const rules = buildWorldbookRules(entries, normalized.rules, normalized.parsed.entryClassifications)
  assert.deepEqual(rules.map(rule => rule.kind), ['entry', 'runtime', 'runtime'])
  assert.equal(rules[0].id, 'rule:entry:entry:1')
  assert.equal(rules[1].id, 'rule:runtime:1')
})

test('基线版本追加、回退与存储校验', () => {
  const worldbooks = createEmptyWorldbooks()
  const book = { name: '书', source: EXTRA_SOURCE, revision: 'r1', globalEnabled: false, entries: normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '原文')]) }
  const first = normalizeWorldbookProposal(fakeProposal, book.entries)
  const added = addWorldbookVersion(worldbooks, { source: EXTRA_SOURCE, name: '书', book, parsed: first.parsed, report: first.report, at: AT })
  assert.equal(added.version.rev, 1)
  assert.equal(added.baseline.activeRev, 1)
  const secondParsed = clone(first.parsed)
  secondParsed.entities[0].note = '第二版修改'
  addWorldbookVersion(worldbooks, { source: EXTRA_SOURCE, name: '书', book, parsed: secondParsed, report: first.report, at: '2026-12-30T05:00:00.000Z' })
  assert.equal(worldbooks.baselines['standalone:worldbooks/extra.json'].versions.length, 2)
  restoreWorldbookVersion(worldbooks, 'standalone:worldbooks/extra.json', 1)
  assert.equal(worldbooks.baselines['standalone:worldbooks/extra.json'].activeRev, 1)
  const normalized = normalizeWorldbooks(JSON.parse(JSON.stringify(worldbooks)), { strict: true })
  assert.equal(normalized.baselines['standalone:worldbooks/extra.json'].versions.length, 2)
  assert.deepEqual(worldbookDocStats(normalized), { worldbooks: 1, worldbookVersions: 2 })
  assert.equal(normalized.baselines['standalone:worldbooks/extra.json'].versions[1].parsed.entities[0].note, '第二版修改')
})

test('旧基线缺少 rules 时按条目分类补齐规则库', () => {
  const worldbooks = createEmptyWorldbooks()
  const book = {
    name: '旧书', source: EXTRA_SOURCE, revision: 'r1', globalEnabled: false,
    entries: normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '规则正文', { title: '[战斗回合协议]' })]),
  }
  const { parsed, report } = normalizeWorldbookProposal({}, book.entries)
  addWorldbookVersion(worldbooks, { source: EXTRA_SOURCE, name: '旧书', book, parsed, report, at: AT })
  delete worldbooks.baselines['standalone:worldbooks/extra.json'].versions[0].rules
  const normalized = normalizeWorldbooks(worldbooks, { strict: true })
  const version = normalized.baselines['standalone:worldbooks/extra.json'].versions[0]
  assert.equal(version.rules.length, 1)
  assert.equal(version.rules[0].id, 'rule:entry:entry:0')
})

test('旧 v2 导出缺少 rules 时校验通过并按条目补齐规则库', () => {
  const worldbooks = createEmptyWorldbooks()
  const book = {
    name: '旧导出书', source: EXTRA_SOURCE, revision: 'r1', globalEnabled: false,
    entries: normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '规则正文', { title: '[战斗回合协议]' })]),
  }
  const { parsed, report } = normalizeWorldbookProposal({}, book.entries)
  addWorldbookVersion(worldbooks, { source: EXTRA_SOURCE, name: '旧导出书', book, parsed, report, at: AT })
  const key = 'standalone:worldbooks/extra.json'
  delete worldbooks.baselines[key].versions[0].rules
  const manual = clone(createEmptyStore().manual)
  const doc = {
    format: 'dsh-tavern-sandbox/memory-export',
    formatVersion: 2,
    dataSchema: SCHEMA,
    exportedAt: AT,
    manual,
    worldbooks,
    stats: { records: 0, versions: 0, operations: 0, worldbooks: 1, worldbookVersions: 1 },
    checksum: checksumOf(SCHEMA, manual, worldbooks),
  }
  const valid = validateExportDocument(clone(doc))
  assert.equal(valid.formatVersion, 2)
  assert.equal(valid.worldbooks.baselines[key].versions[0].rules.length, 1)
  assert.equal(valid.worldbooks.baselines[key].versions[0].rules[0].id, 'rule:entry:entry:0')
})

test('导出 v3 以增量格式携带世界书基线且校验和覆盖基线；v1 导出仍可验证', () => {
  const worldbooks = createEmptyWorldbooks()
  const book = { name: '书', source: EXTRA_SOURCE, revision: 'r1', globalEnabled: false, entries: normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '原文')]) }
  const { parsed, report } = normalizeWorldbookProposal(fakeProposal, book.entries)
  addWorldbookVersion(worldbooks, { source: EXTRA_SOURCE, name: '书', book, parsed, report, at: AT })
  const doc = buildExportDocument(createEmptyStore(), new Date(AT), worldbooks)
  assert.equal(doc.formatVersion, 3)
  assert.equal(doc.stats.worldbooks, 1)
  assert.equal(doc.stats.worldbookVersions, 1)
  const valid = validateExportDocument(clone(doc))
  assert.equal(valid.worldbooks.baselines['standalone:worldbooks/extra.json'].versions[0].book.entries[0].content, '原文')
  const broken = clone(doc)
  broken.worldbooks.baselines['standalone:worldbooks/extra.json'].versions[0].book.entries[0].content = '被改'
  assert.throws(() => validateExportDocument(broken), error => error.code === 'INVALID_IMPORT')
  const manual = clone(createEmptyStore().manual)
  const v1 = {
    format: 'dsh-tavern-sandbox/memory-export',
    formatVersion: 1,
    dataSchema: SCHEMA,
    exportedAt: AT,
    manual,
    stats: { records: 0, versions: 0, operations: 0 },
    checksum: checksumOf(SCHEMA, manual),
  }
  const validV1 = validateExportDocument(v1)
  assert.equal(validV1.formatVersion, 1)
  assert.equal(validV1.worldbooks, null)
})

test('插件数据归一化保留世界书基线，容量淘汰不影响基线', () => {
  const doc = createEmptyPluginData()
  assert.deepEqual(doc.worldbooks, createEmptyWorldbooks())
  const book = { name: '书', source: EXTRA_SOURCE, revision: 'r1', globalEnabled: false, entries: normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '原文')]) }
  const { parsed, report } = normalizeWorldbookProposal(fakeProposal, book.entries)
  addWorldbookVersion(doc.worldbooks, { source: EXTRA_SOURCE, name: '书', book, parsed, report, at: AT })
  doc.games['game-a'] = { recalls: [{ turn: 1 }, { turn: 2 }], events: [], logs: [], backups: [] }
  const normalized = normalizePluginData(clone(doc))
  assert.equal(normalized.worldbooks.baselines['standalone:worldbooks/extra.json'].versions.length, 1)
  fitPluginData(normalized, 10)
  assert.equal(normalized.worldbooks.baselines['standalone:worldbooks/extra.json'].versions.length, 1)
  assert.equal(normalized.games['game-a'].recalls.length, 0)
})

// ---------- 服务层：模拟宿主 ----------

function createWorldbookHost() {
  const pluginData = { value: null }
  const requests = []
  const standaloneExtra = {
    source: EXTRA_SOURCE, name: '额外书', revision: 'r1', globalEnabled: true,
    entries: [
      entry(EXTRA_SOURCE, 'entry:0', '旧城在河边。守夜会守北门。', { title: '旧城', keys: ['旧城'] }),
      entry(EXTRA_SOURCE, 'entry:1', '三天后北门会失火。', { title: '未来' }),
      entry(EXTRA_SOURCE, 'entry:2', '停用条目的内容。', { title: '停用条目', enabled: false }),
    ],
  }
  const otherCardBook = {
    source: OTHER_SOURCE, name: '其他卡书', revision: 'r3', globalEnabled: false,
    entries: [entry(OTHER_SOURCE, 'entry:0', '其他人物卡的世界书内容。', { title: '其他卡条目' })],
  }
  const boundBook = {
    source: BOUND_SOURCE, name: '绑定书', revision: 'rb', globalEnabled: false,
    entries: [
      entry(BOUND_SOURCE, 'entry:0', '绑定世界书的当前内容。', { title: '绑定条目' }),
      entry(BOUND_SOURCE, 'entry:1', '绑定的另一条。', { title: '绑定二' }),
    ],
  }
  const heroLibraryBook = {
    source: HERO_SOURCE, name: '英雄卡内置', revision: 'r2', globalEnabled: false,
    entries: [entry(HERO_SOURCE, 'entry:0', '库版英雄内容。', { title: '库版条目' })],
  }
  const snapshotBook = {
    name: '英雄卡内置（快照）',
    entries: [
      { keys: ['快照键'], content: '快照内容·北门在雪线北侧。', comment: '快照条目', enabled: true, insertion_order: 10 },
      { keys: ['停用键'], content: '快照停用条目的内容', comment: '停用条目', enabled: false },
    ],
  }
  const host = {
    apiVersion: 2,
    capabilities: { turnDataPage: 1, boundWorldbookEntries: 1 },
    async listWorldbooks() {
      return {
        standalone: [
          { kind: 'standalone', path: EXTRA_SOURCE.path, name: '额外书', globalEnabled: true, entryCount: 3, enabledCount: 2, revision: 'r1' },
          { kind: 'standalone', path: BOUND_SOURCE.path, name: '绑定书', globalEnabled: true, entryCount: 2, enabledCount: 2, revision: 'rb' },
        ],
        embedded: [
          { kind: 'card', cardPath: HERO_SOURCE.cardPath, cardName: '英雄卡', name: '英雄卡内置', entryCount: 2, enabledCount: 2, revision: 'r2' },
          { kind: 'card', cardPath: OTHER_SOURCE.cardPath, cardName: '其他卡', name: '其他卡书', entryCount: 1, enabledCount: 1, revision: 'r3' },
        ],
        diagnostics: [],
      }
    },
    async readWorldbook(query = {}) {
      if (query.path === EXTRA_SOURCE.path) return standaloneExtra
      if (query.path === BOUND_SOURCE.path) return boundBook
      if (query.card === OTHER_SOURCE.cardPath) return otherCardBook
      if (query.card === HERO_SOURCE.cardPath) return heroLibraryBook
      throw Object.assign(new Error('not found'), { code: 'TAVERN_PLUGIN_NOT_FOUND' })
    },
    async getGameCardId() { return HERO_SOURCE.cardPath },
    async getCard() { return { name: '英雄卡', character_book: snapshotBook } },
    worldbook: {
      async listEntries() {
        return [
          ...clone(heroLibraryBook.entries),
          ...clone(boundBook.entries),
        ]
      },
    },
    async backgroundModel() { return { provider: 'test-provider', model: 'test-model' } },
    async readPluginData() { return pluginData.value == null ? null : JSON.parse(pluginData.value) },
    async savePluginData({ data }) { pluginData.value = data == null ? null : JSON.stringify(data) },
    onGameRemoved() { return () => {} },
  }
  async function* stream(request) {
    requests.push(request)
    yield { type: 'text-delta', text: '```json\n' }
    yield { type: 'text-delta', text: JSON.stringify(fakeProposal) }
    yield { type: 'text-delta', text: '\n```' }
  }
  return {
    host,
    pluginData,
    requests,
    llm: { stream },
  }
}

test('服务：目录与当前对局直读按快照优先列出内置与绑定世界书', async () => {
  const { host, llm } = createWorldbookHost()
  const service = createMemoryService(host, { getLlm: () => llm })
  const catalog = await service.worldbookCatalog({ gameId: 'game-a' })
  assert.equal(catalog.worldbooks.length, 4)
  assert.ok(catalog.worldbooks.some(row => row.sourceKey === 'standalone:worldbooks/extra.json' && row.name === '额外书'))
  const direct = await service.worldbookDirect({ gameId: 'game-a' })
  assert.equal(direct.card.name, '英雄卡')
  const embedded = direct.books.find(book => book.sourceKey === 'card:cards/hero.png')
  assert.equal(embedded.fromSnapshot, true)
  assert.equal(embedded.name, '英雄卡内置（快照）')
  assert.equal(embedded.entryCount, 2)
  assert.equal(embedded.enabledCount, 1)
  const bound = direct.books.find(book => book.sourceKey === 'standalone:worldbooks/bound.json')
  assert.equal(bound.kind, '绑定世界书')
  assert.equal(bound.name, '绑定书')
  assert.equal(direct.books.length, 2)
})

test('服务：准备不落库、解析不改基线，确认后才追加版本并可回退', async () => {
  const { host, pluginData, requests, llm } = createWorldbookHost()
  const service = createMemoryService(host, { getLlm: () => llm })
  const source = { kind: 'standalone', path: EXTRA_SOURCE.path }
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source })
  assert.equal(prepared.name, '额外书')
  assert.equal(prepared.book.entries.length, 3)
  assert.equal(prepared.book.entries[2].enabled, false)
  assert.equal(pluginData.value, null)
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.deepEqual(Object.keys(JSON.parse(pluginData.value).worldbooks.baselines), [])
  assert.ok(requests.length >= 1)
  const promptText = requests[0].messages[0].content[0].text
  assert.match(promptText, /旧城在河边/)
  assert.doesNotMatch(promptText, /停用条目的内容/)
  assert.equal(requests[0].system.includes('只依据'), true)
  assert.equal(parsed.parsed.entities.length, 3)
  assert.ok(parsed.report.unresolved.some(item => item.reason === '测试内容'))
  assert.ok(parsed.report.uncertain.some(item => item.kind === 'entity'))

  const edited = clone(parsed.parsed)
  edited.entities.find(item => item.key === 'person:张三').note = '用户在预览里改过'
  edited.latentSettings = []
  const committed = await service.worldbookCommit({
    gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: edited },
  })
  assert.equal(committed.rev, 1)
  assert.equal(committed.activeRev, 1)
  const plugin = JSON.parse(pluginData.value)
  assert.ok(plugin.games['game-a'].logs.some(item => item.level === 'debug' && item.category === 'worldbook-model'))
  assert.ok(plugin.games['game-a'].logs.some(item => item.level === 'info' && /确认导入/.test(item.message)))
  const baseline = storedWorldbooksOf(pluginData).baselines['standalone:worldbooks/extra.json']
  assert.equal(baseline.versions.length, 1)
  assert.equal(baseline.versions[0].book.entries.length, 3)
  assert.equal(baseline.versions[0].book.entries[2].content, '停用条目的内容。')
  assert.equal(baseline.versions[0].parsed.entities.find(item => item.key === 'person:张三').note, '用户在预览里改过')
  assert.equal(baseline.versions[0].parsed.latentSettings.length, 0)
  assert.equal(baseline.versions[0].parsed.facts.length, 2)

  // 重跑同一来源：生成第二版，第一版保留。
  const again = await service.worldbookPrepare({ gameId: 'game-a', source })
  const parsedAgain = await service.worldbookParse({ gameId: 'game-a', draftId: again.draftId })
  const previewTwo = clone(parsedAgain.parsed)
  previewTwo.entities.find(item => item.key === 'person:张三').note = '第二版修改'
  const second = await service.worldbookCommit({ gameId: 'game-a', draftId: again.draftId, preview: { parsed: previewTwo } })
  assert.equal(second.rev, 2)
  const baselineTwo = storedWorldbooksOf(pluginData).baselines['standalone:worldbooks/extra.json']
  assert.equal(baselineTwo.versions.length, 2)
  assert.equal(baselineTwo.versions[0].parsed.entities.find(item => item.key === 'person:张三').note, '用户在预览里改过')
  assert.equal(baselineTwo.versions[1].parsed.entities.find(item => item.key === 'person:张三').note, '第二版修改')

  const list = await service.worldbookList({ gameId: 'game-a' })
  assert.equal(list.baselines.length, 1)
  assert.equal(list.baselines[0].activeRev, 2)
  assert.equal(list.baselines[0].versions.length, 2)
  const readV1 = await service.worldbookRead({ gameId: 'game-a', id: 'standalone:worldbooks/extra.json', rev: 1 })
  assert.equal(readV1.version.parsed.entities.find(item => item.key === 'person:张三').note, '用户在预览里改过')
  assert.equal(readV1.version.book.entries[2].content, '停用条目的内容。')

  await service.worldbookRestore({ gameId: 'game-a', id: 'standalone:worldbooks/extra.json', rev: 1 })
  const afterRestore = JSON.parse(pluginData.value).worldbooks.baselines['standalone:worldbooks/extra.json']
  assert.equal(afterRestore.activeRev, 1)
  assert.equal(afterRestore.versions.length, 2)
})

test('服务：规则整条入基线，混合条目的运行规则可注入，规则/协议与结构标记不进模型批次', async () => {
  const { host, llm } = createWorldbookHost()
  const source = { kind: 'standalone', path: 'worldbooks/rules.json' }
  const ruleText = '规则正文。'.repeat(1500)
  const rulesBook = {
    source,
    name: '规则书',
    revision: 'r1',
    globalEnabled: false,
    entries: [
      entry(source, 'entry:0', '世界设定正文。', { title: '世界' }),
      entry(source, 'entry:1', ruleText, { title: '[战斗回合协议]' }),
      entry(source, 'entry:2', '<世界观·种族>', { title: '种族' }),
      entry(source, 'entry:3', '<% const era = 1 %>\n纪元设定正文', { title: '纪元触发器' }),
    ],
  }
  const originalRead = host.readWorldbook.bind(host)
  const originalList = host.listWorldbooks.bind(host)
  host.readWorldbook = async query => query.path === source.path ? rulesBook : originalRead(query)
  host.listWorldbooks = async () => {
    const listed = await originalList()
    return {
      ...listed,
      standalone: [
        ...listed.standalone,
        { kind: 'standalone', path: source.path, name: rulesBook.name, globalEnabled: false, entryCount: 4, enabledCount: 4, revision: 'r1' },
      ],
    }
  }
  const seenIds = []
  const seenItems = []
  const service = createMemoryService(host, {
    getLlm: () => llm,
    generateWorldbookProposal: async ({ batches }) => {
      seenIds.push(...batches.flat().map(item => item.id))
      seenItems.push(...batches.flat())
      return {
        entryClassifications: [
          { id: 'entry:0', kind: 'setting' },
          { id: 'entry:1', kind: 'rule' },
          { id: 'entry:2', kind: 'structure' },
          { id: 'entry:3', kind: 'mixed' },
        ],
        rules: [{ title: '纪元切换', text: '条件满足时切换纪元。', trigger: '每年', sources: ['entry:3'] }],
      }
    },
  })

  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.deepEqual(seenIds, ['entry:0', 'entry:1', 'entry:2', 'entry:3'])
  const preparedTemplate = seenItems.find(item => item.id === 'entry:3')
  assert.ok(preparedTemplate.template)
  assert.equal(preparedTemplate.content.includes('<%'), false)
  assert.match(preparedTemplate.content, /纪元设定正文/)
  assert.equal(parsed.rules.some(rule => rule.id === 'rule:entry:entry:1' && rule.kind === 'entry'), true)
  assert.equal(parsed.rules.some(rule => rule.id === 'rule:runtime:1' && rule.kind === 'runtime'), true)

  const committed = await service.worldbookCommit({
    gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: parsed.parsed },
  })
  assert.equal(committed.rules, 2)
  const read = await service.worldbookRead({ gameId: 'game-a', id: sourceKeyOf(source) })
  assert.equal(read.version.rules.length, 2)
  assert.equal(read.version.rules.find(rule => rule.kind === 'runtime').text, '条件满足时切换纪元。')

  const injected = await service.worldbookInjectRule({
    gameId: 'game-a', id: sourceKeyOf(source), ruleId: 'rule:entry:entry:1',
  })
  assert.equal(injected.queued, true)
  assert.equal(injected.chunks, 2)
  const first = service.takeRuleInjectionChunk({ gameId: 'game-a' })
  const second = service.takeRuleInjectionChunk({ gameId: 'game-a' })
  assert.match(first, /^【世界书规则·\[战斗回合协议\]（1\/2）】\n/)
  assert.match(second, /^【世界书规则·\[战斗回合协议\]（2\/2）】\n/)
  assert.ok(first.length <= 8000 && second.length <= 8000)
  assert.equal(service.takeRuleInjectionChunk({ gameId: 'game-a' }), '')
  assert.equal(RULE_INJECTION_SECTIONS, 8)
  await service.worldbookInjectRule({ gameId: 'game-a', id: sourceKeyOf(source), ruleId: 'rule:runtime:1' })
  await service.forgetGame('game-a')
  assert.equal(service.takeRuleInjectionChunk({ gameId: 'game-a' }), '')
})

test('服务：后台解析返回进度，按批推进并可由只读状态查询，完成后才可取结果', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const entries = Array.from({ length: 21 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条进度原文。`, { title: `第 ${index} 条` }))
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '进度书', revision: 'r1', globalEnabled: false, entries }
    : originalRead(query)
  const releases = []
  const entered = []
  setup.llm.stream = async function* (request) {
    if (String(request?.system || '').includes('检查并修复 Agent')) {
      yield { type: 'text-delta', text: '{}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    entered.push(1)
    await new Promise(resolve => { releases.push(resolve) })
    yield { type: 'text-delta', text: '{"entities":[],"facts":[],"events":[],"roleViews":[],"latentSettings":[],"presetNodes":[]}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const started = await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(started.status, 'running')
  assert.equal(started.draftId, prepared.draftId)
  assert.equal(started.batchesTotal, 2)
  assert.equal(started.entriesTotal, 21)
  assert.equal(started.concurrency, 2)
  const running = await waitFor(async () => {
    const status = await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
    return status.batchesTotal === 2 && entered.length === 2 && releases.length === 2 ? status : null
  })
  assert.equal(running.status, 'running')
  assert.equal(running.batchesDone, 0)
  assert.equal(running.entriesDone, 0)
  const again = await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(again.reused, true)
  await assert.rejects(
    () => service.worldbookCommit({ gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: { entities: [] } } }),
    error => error.code === 'PARSE_RUNNING',
  )
  releases[0]()
  const one = await waitFor(async () => {
    const status = await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
    return status.batchesDone === 1 ? status : null
  })
  assert.equal(one.batchesDone, 1)
  assert.equal(one.entriesDone, 20)
  releases[1]()
  const done = await waitFor(async () => {
    const status = await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
    return status.status === 'succeeded' ? status : null
  })
  assert.equal(done.batchesDone, 2)
  assert.equal(done.entriesDone, 21)
  assert.equal(done.hasResult, true)
  assert.deepEqual(Object.keys(JSON.parse(setup.pluginData.value).worldbooks.baselines), [])
  const result = await service.worldbookParseResult({ gameId: 'game-a', draftId: prepared.draftId })
  assert.ok(Array.isArray(result.parsed.entities))
})

test('服务：世界书解析并发数默认 2，可设置并持久化，旧数据回落到默认', async () => {
  const setup = createWorldbookHost()
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const initial = await service.worldbookSettings({ gameId: 'game-a' })
  assert.equal(initial.parseConcurrency, DEFAULT_WORLDBOOK_PARSE_CONCURRENCY)
  assert.equal(initial.maxParseConcurrency, MAX_WORLDBOOK_PARSE_CONCURRENCY)
  assert.equal(initial.inputBudgetK, DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K)
  assert.equal(initial.minInputBudgetK, MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K)
  assert.equal(initial.maxInputBudgetK, MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K)
  const saved = await service.worldbookSaveSettings({ gameId: 'game-a', parseConcurrency: 3 })
  assert.equal(saved.parseConcurrency, 3)
  assert.equal((await service.worldbookSettings({ gameId: 'game-a' })).parseConcurrency, 3)
  assert.equal(JSON.parse(setup.pluginData.value).settings.worldbookParseConcurrency, 3)
  const budgetSaved = await service.worldbookSaveSettings({ gameId: 'game-a', inputBudgetK: 30 })
  assert.equal(budgetSaved.inputBudgetK, 30)
  assert.equal(budgetSaved.parseConcurrency, 3)
  assert.equal((await service.worldbookSettings({ gameId: 'game-a' })).inputBudgetK, 30)
  assert.equal(JSON.parse(setup.pluginData.value).settings.worldbookParseInputBudgetK, 30)
  await assert.rejects(
    () => service.worldbookSaveSettings({ gameId: 'game-a', parseConcurrency: 0 }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.worldbookSaveSettings({ gameId: 'game-a', parseConcurrency: MAX_WORLDBOOK_PARSE_CONCURRENCY + 1 }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.worldbookSaveSettings({ gameId: 'game-a', inputBudgetK: MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K - 1 }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.worldbookSaveSettings({ gameId: 'game-a', inputBudgetK: MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K + 1 }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.worldbookSaveSettings({ gameId: 'game-a' }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  const legacy = normalizePluginData({ schema: 'dsh-tavern-sandbox/plugin@1', games: {}, worldbooks: createEmptyWorldbooks() })
  assert.equal(legacy.settings.worldbookParseConcurrency, DEFAULT_WORLDBOOK_PARSE_CONCURRENCY)
  assert.equal(legacy.settings.worldbookParseInputBudgetK, DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K)
})

test('服务：单次输入预算设置进入新解析计划，低预算拆出更多批次', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const entries = Array.from({ length: 21 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条预算原文。`.repeat(20), { title: `条目 ${index}` }))
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '预算书', revision: 'r1', globalEnabled: true, entries }
    : originalRead(query)
  let capturedBatches = []
  let capturedDirectory = []
  const service = createMemoryService(setup.host, {
    getLlm: () => setup.llm,
    generateWorldbookProposal: async ({ batches, directory }) => {
      capturedBatches = batches
      capturedDirectory = directory
      return { facts: [] }
    },
  })
  await service.worldbookSaveSettings({ gameId: 'game-a', inputBudgetK: 4 })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.ok(capturedBatches.length > 2)
  assert.equal(new Set(capturedBatches.flat().map(item => item.id)).size, 21)
  assert.ok(capturedDirectory.length === 0 || capturedDirectory.length === 21)
})

test('服务：模板条件分支生成独立条件组并随基线保存', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const templateEntry = entry(
    EXTRA_SOURCE,
    'entry:0',
    '<% if (stat_data.好感 >= 50) { %>张三信任你。<% } else { %>张三保持戒备。<% } %>',
    { title: '张三状态', keys: ['张三'] },
  )
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '条件书', revision: 'r1', globalEnabled: false, entries: [templateEntry] }
    : originalRead(query)
  let capturedBatches = []
  const service = createMemoryService(setup.host, {
    getLlm: () => setup.llm,
    generateWorldbookProposal: async ({ batches }) => {
      capturedBatches = batches
      return { entities: [{ entityType: 'person', name: '张三', sources: ['entry:0'] }] }
    },
  })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  const item = capturedBatches.flat().find(entryItem => entryItem.id === 'entry:0')
  assert.ok(item)
  assert.equal(item.conditionBranches.length, 2)
  assert.equal(item.content.includes('张三信任你'), false)
  assert.equal(parsed.parsed.conditionGroups.length, 1)
  assert.equal(parsed.parsed.conditionGroups[0].cases.length, 2)
  assert.deepEqual(parsed.parsed.conditionGroups[0].cases[0].entityRefs, ['person:张三'])
  assert.equal(parsed.report.counts.conditionGroups, 1)
  await service.worldbookCommit({
    gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: parsed.parsed },
  })
  const read = await service.worldbookRead({ gameId: 'game-a', id: sourceKeyOf(EXTRA_SOURCE) })
  assert.equal(read.version.parsed.conditionGroups.length, 1)
  assert.deepEqual(read.version.parsed.conditionGroups[0].cases[1].entityRefs, ['person:张三'])
})

test('服务：解析按并发数限流请求，每批独立会话，结果仍按批次顺序合并', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const entries = Array.from({ length: 41 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条并发原文。`, { title: `第 ${index} 条` }))
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '并发书', revision: 'r1', globalEnabled: false, entries }
    : originalRead(query)
  const calls = []
  let active = 0
  let maxActive = 0
  setup.llm.stream = async function* (request) {
    if (String(request.system || '').includes('跨批汇总核对')) {
      yield { type: 'text-delta', text: JSON.stringify({ entityMerges: [], recordMerges: [], conflicts: [] }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (String(request.system || '').includes('检查并修复 Agent')) {
      yield { type: 'text-delta', text: '{}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const prompt = request.messages?.[0]?.content?.[0]?.text || ''
    const match = prompt.match(/entry:(\d+)/)
    const firstIndex = match ? Number(match[1]) : -1
    const batchIndex = Math.floor(firstIndex / 20)
    let release
    const gate = new Promise(resolve => { release = resolve })
    calls.push({ batchIndex, sessionId: request.sessionId, release })
    active += 1
    maxActive = Math.max(maxActive, active)
    await gate
    active -= 1
    yield {
      type: 'text-delta',
      text: JSON.stringify({
        facts: [{ category: 'fact', title: `批${batchIndex}`, text: `内容${batchIndex}`, sources: [`entry:${firstIndex}`] }],
      }),
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const started = await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(started.concurrency, 2)
  assert.equal(started.batchesTotal, 3)
  await waitFor(async () => calls.length === 2)
  assert.equal(active, 2)
  assert.equal(maxActive, 2)
  assert.equal(new Set(calls.slice(0, 2).map(call => call.sessionId)).size, 2)
  calls[1].release()
  await waitFor(async () => calls.length === 3)
  assert.equal(maxActive, 2)
  assert.equal(calls[2].batchIndex, 2)
  assert.equal(new Set(calls.map(call => call.sessionId)).size, 3)
  calls[0].release()
  calls[2].release()
  const done = await waitFor(async () => {
    const status = await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
    return status.status === 'succeeded' ? status : null
  })
  assert.equal(done.batchesDone, 3)
  assert.equal(done.entriesDone, 41)
  assert.equal(done.concurrency, 2)
  assert.equal(maxActive, 2)
  const result = await service.worldbookParseResult({ gameId: 'game-a', draftId: prepared.draftId })
  assert.deepEqual(result.parsed.facts.map(fact => fact.title), ['批0', '批1', '批2'])
})

test('服务：解析进度包含跨批核对阶段与块进度', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const entries = Array.from({ length: 41 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条原文。`, { title: `条目 ${index}` }))
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '进度书', revision: 'r1', globalEnabled: false, entries }
    : originalRead(query)
  let releaseReconcile
  const reconcileGate = new Promise(resolve => { releaseReconcile = resolve })
  let reconcileStarted = false
  setup.llm.stream = async function* (request) {
    if (String(request.system || '').includes('跨批汇总核对')) {
      reconcileStarted = true
      await reconcileGate
      yield { type: 'text-delta', text: JSON.stringify({ entityMerges: [], recordMerges: [], conflicts: [] }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const prompt = request.messages?.[0]?.content?.[0]?.text || ''
    const ids = [...new Set(String(prompt).match(/entry:\d+/g) || [])]
    yield {
      type: 'text-delta',
      text: JSON.stringify({
        facts: ids.map(id => ({
          category: 'fact',
          title: `事实 ${id}`,
          text: `事实正文 ${id}`,
          sources: [id],
          evidence: [{ source: id, quote: `第 ${id.slice(6)} 条原文。` }],
        })),
      }),
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  await waitFor(async () => reconcileStarted)
  const running = await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(running.status, 'running')
  assert.equal(running.phase, 'reconcile')
  assert.ok(running.batchesTotal > 1)
  assert.equal(running.batchesDone, running.batchesTotal)
  assert.ok(running.reconcileTotal >= 1)
  assert.equal(running.reconcileDone, 0)
  releaseReconcile()
  const done = await waitFor(async () => {
    const status = await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
    return status.status === 'succeeded' ? status : null
  })
  assert.equal(done.phase, 'succeeded')
  assert.equal(done.reconcileDone, done.reconcileTotal)
})

test('服务：确认导入后清理同来源旧草稿与检查点，重启不再恢复旧解析', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const entries = [entry(EXTRA_SOURCE, 'entry:0', '世界原文。', { title: '世界' })]
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '旧稿书', revision: 'r1', globalEnabled: false, entries }
    : originalRead(query)
  const service = createMemoryService(setup.host, {
    getLlm: () => setup.llm,
    generateWorldbookProposal: async () => ({
      facts: [{
        category: 'fact', title: '事实', text: '事实正文', sources: ['entry:0'],
        evidence: [{ source: 'entry:0', quote: '世界原文' }],
      }],
    }),
  })
  const first = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await service.worldbookParse({ gameId: 'game-a', draftId: first.draftId })
  const second = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: second.draftId })
  assert.equal(JSON.parse(setup.pluginData.value).worldbookParseJobs[first.draftId], undefined)
  await service.worldbookCommit({
    gameId: 'game-a', draftId: second.draftId, preview: { parsed: parsed.parsed },
  })
  const jobs = JSON.parse(setup.pluginData.value).worldbookParseJobs || {}
  assert.equal(jobs[first.draftId], undefined)
  assert.equal(jobs[second.draftId], undefined)
  const current = await service.worldbookDraftCurrent({ gameId: 'game-a' })
  assert.equal(current.draft, null)
  const restarted = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const afterRestart = await restarted.worldbookDraftCurrent({ gameId: 'game-a' })
  assert.equal(afterRestart.draft, null)
})

test('服务：后台解析失败记录状态与错误日志，重试成功后仍不提前写基线', async () => {
  const setup = createWorldbookHost()
  let fail = true
  let calls = 0
  const service = createMemoryService(setup.host, {
    getLlm: () => setup.llm,
    generateWorldbookProposal: async ({ batches }) => {
      calls += 1
      assert.ok(batches.length >= 1)
      if (fail) throw Object.assign(new Error('模型停了'), { code: 'MODEL_CALL_FAILED' })
      return { entities: [], facts: [] }
    },
  })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  const failed = await waitFor(async () => {
    const status = await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
    return status.status === 'failed' ? status : null
  })
  assert.match(failed.error, /模型停了/)
  assert.equal(failed.errorCode, 'MODEL_CALL_FAILED')
  assert.equal(failed.hasResult, false)
  await assert.rejects(
    () => service.worldbookParseResult({ gameId: 'game-a', draftId: prepared.draftId }),
    error => error.code === 'NOT_FOUND',
  )
  const saved = JSON.parse(setup.pluginData.value)
  assert.equal(saved.worldbooks.baselines['standalone:worldbooks/extra.json'], undefined)
  assert.ok(saved.games['game-a'].logs.some(item => item.level === 'error' && /模型停了/.test(item.message)))
  const restartedService = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const recovered = await restartedService.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(recovered.status, 'failed')
  assert.match(recovered.error, /模型停了/)
  assert.equal(recovered.errorCode, 'MODEL_CALL_FAILED')
  assert.ok(Number.isFinite(recovered.elapsedMs) && recovered.elapsedMs >= 0)
  fail = false
  const retried = await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(retried.reused, false)
  const done = await waitFor(async () => {
    const status = await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
    return status.status === 'succeeded' ? status : null
  })
  assert.equal(done.hasResult, true)
  assert.equal(calls, 2)
  const after = JSON.parse(setup.pluginData.value)
  assert.equal(after.worldbooks.baselines['standalone:worldbooks/extra.json'], undefined)
})

test('服务：解析中取消会停止后续批次且不写基线', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const entries = Array.from({ length: 41 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条取消原文。`, { title: `第 ${index} 条` }))
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '取消书', revision: 'r1', globalEnabled: false, entries }
    : originalRead(query)
  const releases = []
  const entered = []
  setup.llm.stream = async function* () {
    entered.push(1)
    await new Promise(resolve => { releases.push(resolve) })
    yield { type: 'text-delta', text: '{}' }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  await waitFor(async () => entered.length === 2 && releases.length === 2)
  assert.equal((await service.worldbookCancel({ gameId: 'game-a', draftId: prepared.draftId })).cancelled, true)
  releases[0]()
  releases[1]()
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(entered.length, 2)
  await assert.rejects(
    () => service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId }),
    error => error.code === 'NOT_FOUND',
  )
  assert.deepEqual(Object.keys(JSON.parse(setup.pluginData.value).worldbooks.baselines), [])
  assert.equal(Object.keys(JSON.parse(setup.pluginData.value).worldbookParseJobs).length, 0)
})

test('服务：额外导入拒绝当前对局的内置与绑定世界书，其他来源仍可导入', async () => {
  const { host, pluginData } = createWorldbookHost()
  const service = createMemoryService(host)
  for (const source of [
    { kind: 'card', cardPath: 'cards/hero.png' },
    { kind: 'standalone', path: BOUND_SOURCE.path },
  ]) {
    await assert.rejects(
      () => service.worldbookPrepare({ gameId: 'game-a', source }),
      error => error.code === 'INVALID_ARGUMENT' && /当前对局/.test(error.message),
    )
  }
  const other = await service.worldbookPrepare({
    gameId: 'game-a', source: { kind: 'card', cardPath: 'cards/other.png' },
  })
  assert.equal(other.name, '其他卡书')
  await service.worldbookCancel({ gameId: 'game-a', draftId: other.draftId })
  const extra = await service.worldbookPrepare({
    gameId: 'game-a', source: { kind: 'standalone', path: EXTRA_SOURCE.path },
  })
  assert.equal(extra.name, '额外书')
  await service.worldbookCancel({ gameId: 'game-a', draftId: extra.draftId })
  assert.equal(pluginData.value, null)
})

test('服务：直读内置书取快照原文、额外导入其他卡书、缺模型时解析失败不落库', async () => {
  const { host, pluginData, llm } = createWorldbookHost()
  const service = createMemoryService(host, { getLlm: () => llm })
  const prepared = await service.worldbookPrepare({
    gameId: 'game-a',
    source: { kind: 'card', cardPath: 'cards/hero.png' },
    direct: true,
  })
  assert.equal(prepared.name, '英雄卡内置（快照）')
  assert.equal(prepared.fromSnapshot, true)
  assert.equal(prepared.book.entries[0].content, '快照内容·北门在雪线北侧。')
  assert.equal(prepared.book.entries[1].enabled, false)
  await service.worldbookCancel({ gameId: 'game-a', draftId: prepared.draftId })

  const other = await service.worldbookPrepare({
    gameId: 'game-a',
    source: { kind: 'card', cardPath: 'cards/other.png' },
  })
  assert.equal(other.name, '其他卡书')
  assert.equal(other.book.entries[0].content, '其他人物卡的世界书内容。')
  assert.equal(other.book.entries[0].ref, 'entry:0')

  const noModelHost = createWorldbookHost()
  const noModelService = createMemoryService(noModelHost.host)
  const noModelPrepared = await noModelService.worldbookPrepare({
    gameId: 'game-a', source: { kind: 'standalone', path: EXTRA_SOURCE.path },
  })
  await assert.rejects(
    () => noModelService.worldbookParse({ gameId: 'game-a', draftId: noModelPrepared.draftId }),
    error => error.code === 'MODEL_UNAVAILABLE',
  )
  assert.deepEqual(Object.keys(JSON.parse(noModelHost.pluginData.value).worldbooks.baselines), [])
})

test('服务：流式解析只收正文 text-delta、忽略 reasoning-delta，失败 finish 透传提供方原因', async () => {
  const setup = createWorldbookHost()
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  setup.llm.stream = async function* () {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'reasoning-delta', index: 0, text: '思考内容不应进入正文 JSON' }
    yield { type: 'text-delta', index: 0, text: JSON.stringify(fakeProposal) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const prepared = await service.worldbookPrepare({
    gameId: 'game-a', source: { kind: 'standalone', path: EXTRA_SOURCE.path },
  })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(parsed.parsed.entities.length, 3)
  await service.worldbookCancel({ gameId: 'game-a', draftId: prepared.draftId })

  const failing = createWorldbookHost()
  const failingService = createMemoryService(failing.host, { getLlm: () => failing.llm })
  const failingDraft = await failingService.worldbookPrepare({
    gameId: 'game-a', source: { kind: 'standalone', path: EXTRA_SOURCE.path },
  })
  failing.llm.stream = async function* () {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: '账户余额不足', code: 'INSUFFICIENT_BALANCE' } } }
  }
  await assert.rejects(
    () => failingService.worldbookParse({ gameId: 'game-a', draftId: failingDraft.draftId }),
    error => error.code === 'MODEL_CALL_FAILED' && /账户余额不足/.test(error.message) && /INSUFFICIENT_BALANCE/.test(error.message),
  )

  failing.llm.stream = async function* () {
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  }
  await assert.rejects(
    () => failingService.worldbookParse({ gameId: 'game-a', draftId: failingDraft.draftId }),
    error => error.code === 'MODEL_CALL_FAILED' && /输出上限/.test(error.message),
  )

  failing.llm.stream = async function* () {
    yield { type: 'reasoning-delta', index: 0, text: '只有思考' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  await assert.rejects(
    () => failingService.worldbookParse({ gameId: 'game-a', draftId: failingDraft.draftId }),
    error => error.code === 'MODEL_CALL_FAILED' && /思考内容/.test(error.message),
  )
})

test('服务：同一次解析的每个批次使用独立的模型会话 id，供 opencode 会话头使用', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const bigEntries = Array.from({ length: 21 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条原文。`, { title: `第 ${index} 条` }))
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '大批书', revision: 'rbig', globalEnabled: true, entries: bigEntries }
    : originalRead(query)
  const sessionIds = []
  setup.llm.stream = async function* (request) {
    if (String(request?.system || '').includes('检查并修复 Agent')) {
      yield { type: 'text-delta', text: '{}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    sessionIds.push(request.sessionId)
    yield { type: 'text-delta', text: '{}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.ok(sessionIds.length > 1)
  assert.equal(new Set(sessionIds).size, sessionIds.length)
  assert.ok(sessionIds.every(sessionId => sessionId.startsWith(WORLDBOOK_MODEL_SESSION_PREFIX)))
})

test('模型会话前缀不携带会被酒馆指纹清洗删除的 dsh 标记', () => {
  assert.equal(/(?:^|[\s/;,=_-])dsh(?:$|[\s/;,=_-])/i.test(WORLDBOOK_MODEL_SESSION_PREFIX), false)
})

test('服务：开局快照里的内置世界书即使为空也优先于库当前版；直读绑定书保留全局生效元数据', async () => {
  const setup = createWorldbookHost()
  setup.host.getCard = async () => ({ name: '英雄卡', character_book: { name: '空快照', entries: [] } })
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const direct = await service.worldbookDirect({ gameId: 'game-a' })
  const embedded = direct.books.find(book => book.sourceKey === 'card:cards/hero.png')
  assert.equal(embedded.fromSnapshot, true)
  assert.equal(embedded.name, '空快照')
  assert.equal(embedded.entryCount, 0)
  const prepared = await service.worldbookPrepare({
    gameId: 'game-a', source: { kind: 'card', cardPath: 'cards/hero.png' }, direct: true,
  })
  assert.equal(prepared.fromSnapshot, true)
  assert.equal(prepared.book.entries.length, 0)

  const normal = createWorldbookHost()
  const normalService = createMemoryService(normal.host, { getLlm: () => normal.llm })
  const boundPrepared = await normalService.worldbookPrepare({
    gameId: 'game-a', source: { kind: 'standalone', path: BOUND_SOURCE.path }, direct: true,
  })
  assert.equal(boundPrepared.origin, 'direct')
  assert.equal(boundPrepared.book.globalEnabled, true)
})

test('服务：没有内置世界书的卡不会列出宿主合成空书；拿不到卡时才回退读库版', async () => {
  const emptyBook = {
    source: { kind: 'card', cardPath: 'cards/hero.png' }, name: '英雄卡世界书',
    revision: null, globalEnabled: false, entries: [],
  }
  // 卡存在但 character_book 为 null：卡本身没有内置世界书，不再回退。
  const noBook = createWorldbookHost()
  noBook.host.getCard = async () => ({ name: '英雄卡', character_book: null })
  noBook.host.worldbook.listEntries = async () => []
  noBook.host.listWorldbooks = async () => []
  noBook.host.readWorldbook = async query => {
    if (query.card === 'cards/hero.png') return emptyBook
    throw Object.assign(new Error('not found'), { code: 'TAVERN_PLUGIN_NOT_FOUND' })
  }
  const noBookService = createMemoryService(noBook.host, { getLlm: () => noBook.llm })
  assert.deepEqual((await noBookService.worldbookDirect({ gameId: 'game-a' })).books, [])

  // 拿不到卡且目录也读不到时，合成空书同样不登记。
  const noCard = createWorldbookHost()
  noCard.host.getCard = async () => null
  noCard.host.worldbook.listEntries = async () => []
  noCard.host.listWorldbooks = async () => []
  noCard.host.readWorldbook = async query => {
    if (query.card === 'cards/hero.png') return emptyBook
    throw Object.assign(new Error('not found'), { code: 'TAVERN_PLUGIN_NOT_FOUND' })
  }
  const noCardService = createMemoryService(noCard.host, { getLlm: () => noCard.llm })
  assert.deepEqual((await noCardService.worldbookDirect({ gameId: 'game-a' })).books, [])

  // 拿不到卡但目录里有这本内置书时，仍按库当前版回退列出。
  const fallback = createWorldbookHost()
  fallback.host.getCard = async () => null
  fallback.host.worldbook.listEntries = async () => []
  const fallbackService = createMemoryService(fallback.host, { getLlm: () => fallback.llm })
  const book = (await fallbackService.worldbookDirect({ gameId: 'game-a' })).books
    .find(item => item.sourceKey === 'card:cards/hero.png')
  assert.ok(book)
  assert.equal(book.fromSnapshot, false)
  assert.equal(book.name, '英雄卡内置')
  assert.equal(book.entryCount, 1)
})

function createCoreHost(initialPlugin = null) {
  const pluginData = { value: initialPlugin == null ? null : JSON.stringify(initialPlugin) }
  const gameData = new Map()
  const host = {
    apiVersion: 2,
    capabilities: { turnDataPage: 1 },
    async readGameData({ gameId }) { return gameData.has(gameId) ? JSON.parse(gameData.get(gameId)) : null },
    async saveGameData({ gameId, data }) { gameData.set(gameId, JSON.stringify(data)) },
    async getTurnState() {
      return { turn: 0, textVersion: null, settled: true, greeting: false, generating: false, settling: false, busy: false }
    },
    async saveTurnData() { throw new Error('本测试不写按轮数据') },
    async listTurnData() { return { records: [], nextCursor: null } },
    async getHistory() { return [] },
    turnSection() {},
    async readPluginData() { return pluginData.value == null ? null : JSON.parse(pluginData.value) },
    async savePluginData({ data }) { pluginData.value = data == null ? null : JSON.stringify(data) },
    onGameRemoved() { return () => {} },
  }
  return { host, pluginData, gameData }
}

function makeWorldbooks(name, source, title) {
  const worldbooks = createEmptyWorldbooks()
  const book = {
    name,
    source,
    revision: 'r1',
    globalEnabled: false,
    entries: normalizeBookEntries([entry(source, 'entry:0', `${name}原文`, { title: title || name })]),
  }
  const { parsed, report } = normalizeWorldbookProposal(fakeProposal, book.entries)
  addWorldbookVersion(worldbooks, { source, name, book, parsed, report, at: AT })
  return worldbooks
}

function seededQualityPlugin() {
  const plugin = createEmptyPluginData()
  const book = {
    name: '质量书',
    source: EXTRA_SOURCE,
    revision: 'r1',
    globalEnabled: false,
    entries: normalizeBookEntries([
      entry(EXTRA_SOURCE, 'entry:0', '人物甲是人类。', { title: '人物甲' }),
      entry(EXTRA_SOURCE, 'entry:1', '系统物价：一顿饭 2 铜盾。', { title: '物价' }),
    ]),
  }
  const parsed = {
    entities: [{ key: 'person:甲', entityType: 'person', name: '甲', aliases: [], note: '', sources: ['entry:0'], uncertain: false }],
    facts: [
      { id: 'fact_1', category: 'base', title: '甲基础信息', text: '甲是人类。', entityRefs: ['person:甲'], participants: [], sources: ['entry:0'], uncertain: false },
      { id: 'fact_2', category: 'fact', title: '甲的身份', text: '短描述', entityRefs: ['person:甲'], participants: [], sources: ['entry:0'], uncertain: false },
      { id: 'fact_3', category: 'fact', title: '甲的身份', text: '短描述', entityRefs: ['person:甲'], participants: [], sources: ['entry:0'], uncertain: false },
    ],
    events: [
      { id: 'event_1', title: '同一件事', text: '短事件', occurredAt: '圣光历1461年', participants: [], sources: ['entry:0'], uncertain: false },
      { id: 'event_2', title: '同一件事', text: '短事件', occurredAt: '圣光历1461年', participants: [], sources: ['entry:0'], uncertain: false },
    ],
    roleViews: [{ id: 'view_1', ownerRef: 'person:甲', about: '同一件事', awareness: '知道', targetKind: 'event', targetId: 'event_2', sources: ['entry:0'], uncertain: false }],
    latentSettings: [],
    presetNodes: [],
  }
  addWorldbookVersion(plugin.worldbooks, {
    source: EXTRA_SOURCE,
    name: '质量书',
    book,
    parsed,
    report: buildReportFromParsed(parsed, [{ text: '原有未解析', reason: '坏候选', sources: ['entry:0'] }]),
    at: AT,
  })
  return plugin
}

test('服务：worldbook-active 只读返回当前生效版本，不携带整本原文', async () => {
  const plugin = createEmptyPluginData()
  plugin.worldbooks = makeWorldbooks('书', EXTRA_SOURCE, '条目')
  const { host } = createCoreHost(plugin)
  const service = createMemoryService(host)
  const active = await service.worldbookActive({ gameId: 'game-a' })
  assert.equal(active.baselines.length, 1)
  assert.equal(active.baselines[0].name, '书')
  assert.equal(active.baselines[0].activeRev, 1)
  assert.ok(Array.isArray(active.baselines[0].parsed?.entities))
  assert.ok(Array.isArray(active.baselines[0].rules))
  assert.equal(active.baselines[0].book, undefined)
})

test('服务：质量检查可把人物信息归入人物档案、合并重复并保留未解析报告', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const quality = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.deepEqual(quality.missingEntries.map(item => item.ref), ['entry:1'])
  assert.equal(quality.characterProfileFacts.length, 3)
  assert.equal(quality.duplicateGroups.facts.length, 1)
  assert.equal(quality.duplicateGroups.events.length, 1)
  assert.equal(quality.unresolved.length, 1)

  const reclassified = await service.worldbookRepairReclassify({ gameId: 'game-a', id: baselineId })
  assert.equal(reclassified.changed, 3)
  assert.equal(reclassified.rev, 2)
  const afterClassify = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.equal(afterClassify.characterProfileFacts.length, 0)
  assert.equal(afterClassify.unresolved.length, 1)

  const deduped = await service.worldbookRepairDedupe({ gameId: 'game-a', id: baselineId })
  assert.equal(deduped.merged.facts, 1)
  assert.equal(deduped.merged.events, 1)
  assert.equal(deduped.rev, 3)
  const afterDedupe = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.equal(afterDedupe.duplicateGroups.facts.length, 0)
  assert.equal(afterDedupe.duplicateGroups.events.length, 0)
  assert.equal(afterDedupe.unresolved.length, 1)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  assert.equal(saved.activeRev, 3)
  assert.equal(saved.versions.length, 3)
  assert.equal(saved.versions[2].parsed.roleViews[0].targetId, 'event_1')
  const rawBaseline = JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId]
  assert.equal(rawBaseline.versions[2].parentRev, 2)
  assert.equal(rawBaseline.versions[2].book, undefined)
  assert.ok(rawBaseline.versions[2].parsedDelta || rawBaseline.versions[2].parsed)
})

test('服务：补解析缺失条目在确认时合并进新版本并保留两边未解析报告', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  setup.llm.stream = async function* () {
    yield {
      type: 'text-delta',
      text: JSON.stringify({
        facts: [{
          category: 'fact', title: '物价设定', text: '一顿饭 2 铜盾。', sources: ['entry:1'],
          evidence: [{ source: 'entry:1', quote: '一顿饭 2 铜盾。' }],
        }],
      }),
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const prepared = await service.worldbookPrepareMissing({ gameId: 'game-a', id: baselineId, refs: ['entry:1'] })
  assert.equal(prepared.book.entries.length, 1)
  assert.equal(prepared.book.entries[0].ref, 'entry:1')
  const parsedResult = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  const committed = await service.worldbookCommit({
    gameId: 'game-a',
    draftId: prepared.draftId,
    preview: { parsed: parsedResult.parsed },
  })
  assert.equal(committed.rev, 2)
  assert.equal(committed.unresolved, 1)
  const retried = await service.worldbookCommit({
    gameId: 'game-a',
    draftId: prepared.draftId,
    preview: { parsed: parsedResult.parsed },
  })
  assert.equal(retried.rev, committed.rev)
  assert.equal(retried.id, committed.id)
  const savedAfterRetry = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  assert.equal(savedAfterRetry.versions.length, 2)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  assert.equal(saved.versions.length, 2)
  assert.equal(saved.versions[1].report.unresolved.length, 1)
  const facts = saved.versions[1].parsed.facts
  assert.equal(facts.length, 4)
  assert.equal(facts[3].title, '物价设定')
  assert.equal(facts[3].id, 'fact_4')
  assert.equal(saved.versions[1].book.entries.length, 2)
  assert.equal(saved.versions[1].book.entries[0].ref, 'entry:0')
})

test('服务：确认导入保留解析阶段的未解析清单', async () => {
  const setup = createWorldbookHost()
  const service = createMemoryService(setup.host, {
    getLlm: () => setup.llm,
    generateWorldbookProposal: async () => ({
      facts: [{ category: 'fact', title: '来源无效的事实', text: '不应落库', sources: ['entry:999'] }],
    }),
  })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(parsed.report.unresolved.length, 1)
  const committed = await service.worldbookCommit({
    gameId: 'game-a',
    draftId: prepared.draftId,
    preview: { parsed: parsed.parsed },
  })
  assert.equal(committed.unresolved, 1)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[sourceKeyOf(EXTRA_SOURCE)]
  assert.equal(saved.versions[0].report.unresolved.length, 1)
  assert.match(saved.versions[0].report.unresolved[0].reason, /来源/)
})

test('服务：导出包含世界书基线，覆盖导入 v2 替换基线并先备份旧基线，v1 导入不动基线，删对话保留基线', async () => {
  const oldWorldbooks = makeWorldbooks('旧书', EXTRA_SOURCE, '旧书条目')
  const newWorldbooks = makeWorldbooks('新书', OTHER_SOURCE, '新书条目')
  const plugin = createEmptyPluginData()
  plugin.worldbooks = oldWorldbooks
  const { host, pluginData } = createCoreHost(plugin)
  const service = createMemoryService(host)

  const exported = await service.exportMemory({ gameId: 'game-a' })
  const exportedDoc = JSON.parse(exported.text)
  assert.equal(exportedDoc.formatVersion, 3)
  assert.equal(exportedDoc.stats.worldbooks, 1)
  assert.equal(exportedDoc.worldbooks.baselines['standalone:worldbooks/extra.json'].versions[0].book.entries[0].content, '旧书原文')
  assert.equal(exported.meta.worldbooks, 1)

  const importedDoc = buildExportDocument(createEmptyStore(), new Date(AT), newWorldbooks)
  const imported = await service.importMemory({ gameId: 'game-a', text: JSON.stringify(importedDoc) })
  assert.equal(imported.epoch, 2)
  const afterImport = JSON.parse(pluginData.value)
  assert.equal(afterImport.worldbooks.baselines['card:cards/other.png'].versions[0].book.name, '新书')
  assert.equal(afterImport.worldbooks.baselines['standalone:worldbooks/extra.json'], undefined)
  const backup = afterImport.games['game-a'].backups[0]
  assert.equal(backup.snapshot.worldbooks.baselines['standalone:worldbooks/extra.json'].versions[0].book.name, '旧书')
  assert.equal(backup.worldbooks, 1)

  const manual = clone(createEmptyStore().manual)
  const v1 = {
    format: 'dsh-tavern-sandbox/memory-export',
    formatVersion: 1,
    dataSchema: SCHEMA,
    exportedAt: AT,
    manual,
    stats: { records: 0, versions: 0, operations: 0 },
    checksum: checksumOf(SCHEMA, manual),
  }
  const importedV1 = await service.importMemory({ gameId: 'game-a', text: JSON.stringify(v1) })
  assert.equal(importedV1.epoch, 3)
  const afterV1 = JSON.parse(pluginData.value)
  assert.equal(afterV1.worldbooks.baselines['card:cards/other.png'].versions[0].book.name, '新书')

  const restored = await service.restoreBackup({ gameId: 'game-a', id: imported.backupId })
  assert.equal(restored.epoch, 4)
  const afterRestore = JSON.parse(pluginData.value)
  assert.equal(afterRestore.worldbooks.baselines['standalone:worldbooks/extra.json'].versions[0].book.name, '旧书')
  assert.equal(afterRestore.worldbooks.baselines['card:cards/other.png'], undefined)

  await service.forgetGame('game-a')
  const afterForget = JSON.parse(pluginData.value)
  assert.equal(afterForget.games['game-a'], undefined)
  assert.equal(afterForget.worldbooks.baselines['standalone:worldbooks/extra.json'].versions[0].book.name, '旧书')
})

test('服务：非法基线标识按不存在处理，不抛内部错误', async () => {
  const worldbooks = makeWorldbooks('书', EXTRA_SOURCE, '条目')
  const plugin = createEmptyPluginData()
  plugin.worldbooks = worldbooks
  const { host } = createCoreHost(plugin)
  const service = createMemoryService(host)
  for (const id of ['__proto__', 'constructor', 'prototype', 'toString']) {
    await assert.rejects(
      () => service.worldbookRead({ gameId: 'game-a', id }),
      error => error.code === 'NOT_FOUND',
    )
    await assert.rejects(
      () => service.worldbookRestore({ gameId: 'game-a', id, rev: 1 }),
      error => error.code === 'NOT_FOUND',
    )
  }
})

test('服务：v2 导入写对局世界失败时回滚已替换的世界书基线', async () => {
  const oldWorldbooks = makeWorldbooks('旧书', EXTRA_SOURCE, '旧书条目')
  const newWorldbooks = makeWorldbooks('新书', OTHER_SOURCE, '新书条目')
  const plugin = createEmptyPluginData()
  plugin.worldbooks = oldWorldbooks
  const { host, pluginData } = createCoreHost(plugin)
  host.saveGameData = async () => { throw new Error('disk full') }
  const service = createMemoryService(host)
  const doc = buildExportDocument(createEmptyStore(), new Date(AT), newWorldbooks)
  await assert.rejects(
    () => service.importMemory({ gameId: 'game-a', text: JSON.stringify(doc) }),
    /disk full/,
  )
  const after = JSON.parse(pluginData.value)
  assert.equal(after.worldbooks.baselines['standalone:worldbooks/extra.json'].versions[0].book.name, '旧书')
  assert.equal(after.worldbooks.baselines['card:cards/other.png'], undefined)
  assert.equal(after.games['game-a'].backups.length, 1)
})

test('提案归一化：人物档案接受 profile 类别并必须关联人物实体', () => {
  const entries = normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '甲性格沉静，曾在北门守夜。')])
  const { parsed, report } = normalizeWorldbookProposal({
    entities: [{ entityType: 'person', name: '甲', sources: ['entry:0'] }],
    facts: [
      { category: '人物档案', title: '甲的性格', text: '甲性格沉静。', entityRefs: ['person:甲'], sources: ['entry:0'] },
      { category: 'profile', title: '没有人物关联的档案', text: '缺少人物引用。', entityRefs: [], sources: ['entry:0'] },
    ],
  }, entries)
  assert.equal(parsed.facts.length, 1)
  assert.equal(parsed.facts[0].category, 'profile')
  assert.equal(parsed.facts[0].title, '甲的性格')
  assert.ok(report.unresolved.some(item => /人物档案需要关联人物实体/.test(item.reason)))
})

test('提案归一化：同名跨类型不自动合并，显式多类型按类型交集合并，共享别名不合并', () => {
  const entries = normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '荣国府既是地点也是组织；甲商会和乙商会都简称商会。')])
  const { parsed } = normalizeWorldbookProposal({
    entities: [
      { entityType: 'place', name: '荣国府', aliases: ['荣府'], sources: ['entry:0'] },
      { entityType: 'organization', name: '荣国府', sources: ['entry:0'] },
      { entityType: 'organization', name: '甲商会', aliases: ['商会'], sources: ['entry:0'] },
      { entityType: 'organization', name: '乙商会', aliases: ['商会'], sources: ['entry:0'] },
      { name: '钟楼', types: ['place', 'organization'], sources: ['entry:0'] },
      { entityType: 'organization', name: '钟楼', sources: ['entry:0'] },
    ],
    facts: [{
      category: 'relation', title: '荣国府归属', text: '荣国府隶属于甲商会。', relationType: '隶属',
      participants: [
        { entityRef: 'organization:荣国府', role: '下属' },
        { entityRef: 'organization:甲商会', role: '上级' },
      ],
      sources: ['entry:0'],
    }],
  }, entries)
  const rongguo = parsed.entities.filter(entity => entity.name === '荣国府')
  assert.equal(rongguo.length, 2)
  assert.deepEqual(rongguo.find(entity => entity.key === 'place:荣国府').types, ['place'])
  assert.deepEqual(rongguo.find(entity => entity.key === 'organization:荣国府').types, ['organization'])
  assert.equal(parsed.facts[0].participants[0].entityRef, 'organization:荣国府')
  assert.equal(parsed.entities.filter(entity => ['甲商会', '乙商会'].includes(entity.name)).length, 2)
  assert.equal(parsed.entities.find(entity => entity.name === '甲商会').key, 'organization:甲商会')
  assert.equal(parsed.entities.find(entity => entity.name === '乙商会').key, 'organization:乙商会')
  const clockTower = parsed.entities.find(entity => entity.name === '钟楼')
  assert.equal(parsed.entities.filter(entity => entity.name === '钟楼').length, 1)
  assert.equal(clockTower.key, 'place:钟楼')
  assert.deepEqual(clockTower.types, ['place', 'organization'])
})

test('服务：合并同名跨类型实体并改写证据引用', async () => {
  const setup = createWorldbookHost()
  const plugin = seededQualityPlugin()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const sourceVersion = plugin.worldbooks.baselines[baselineId].versions[0]
  sourceVersion.parsed.entities.push(
    { key: 'place:甲宅', entityType: 'place', types: ['place'], name: '甲宅', aliases: [], note: '', sources: ['entry:0'], uncertain: false },
    { key: 'organization:甲宅', entityType: 'organization', types: ['organization'], name: '甲宅', aliases: [], note: '', sources: ['entry:1'], uncertain: false },
  )
  sourceVersion.parsed.facts[0].entityRefs.push('organization:甲宅')
  setup.pluginData.value = JSON.stringify(plugin)
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const quality = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.equal(quality.sameNameEntities.length, 1)
  const result = await service.worldbookRepairMergeEntities({ gameId: 'game-a', id: baselineId, name: '甲宅' })
  assert.equal(result.merged, 1)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  const merged = saved.versions.at(-1).parsed.entities.find(entity => entity.name === '甲宅')
  assert.equal(saved.versions.length, 2)
  assert.deepEqual(merged.types, ['place', 'organization'])
  assert.equal(merged.key, 'place:甲宅')
  assert.deepEqual(saved.versions.at(-1).parsed.facts[0].entityRefs, ['person:甲', 'place:甲宅'])
})

test('服务：模型检查走后端模型且不改基线，模型修复先预览再确认应用', async () => {
  const setup = createWorldbookHost()
  const plugin = seededQualityPlugin()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const sourceVersion = plugin.worldbooks.baselines[baselineId].versions[0]
  sourceVersion.parsed.entities.push(
    { key: 'place:甲宅', entityType: 'place', types: ['place'], name: '甲宅', aliases: [], note: '甲的住处', sources: ['entry:0'], uncertain: false },
    { key: 'organization:甲宅', entityType: 'organization', types: ['organization'], name: '甲宅', aliases: [], note: '甲宅也是组织', sources: ['entry:0'], uncertain: false },
  )
  setup.pluginData.value = JSON.stringify(plugin)
  setup.llm.stream = async function* (request) {
    const user = request?.messages?.[0]?.content?.[0]?.text || ''
    let body = { judgments: [], findings: [] }
    if (user.includes('模式：candidate')) {
      body = {
        judgments: [
          { kind: 'same_name_entity', ref: '甲宅', decision: 'merge', reason: '同一处所兼具组织与地点', entityKeys: ['place:甲宅', 'organization:甲宅'] },
          { kind: 'profile_fact', ref: 'fact_1', decision: 'reclassify', reason: '甲的基础信息', recordIds: ['fact_1'] },
        ],
        findings: [],
      }
    } else if (user.includes('模式：scan')) {
      body = {
        judgments: [],
        findings: [{
          category: 'contradiction', severity: 'medium', title: '重复事实', description: '甲的身份存在两条重复记录',
          evidence: 'fact_2 与 fact_3 标题相同', relatedFactIds: ['fact_2', 'fact_3'], suggestedAction: 'merge_duplicate_records',
        }],
      }
    } else if (String(request?.system || '').includes('修复助手')) {
      body = {
        items: [
          { type: 'merge_entities', title: '合并甲宅', reason: '同一处所的两个类型', keys: ['place:甲宅', 'organization:甲宅'], primaryKey: 'place:甲宅' },
          { type: 'set_fact_categories', title: '甲的基础信息归入档案', reason: '直接属性', changes: [{ id: 'fact_1', category: 'profile' }] },
          { type: 'update_fact', title: '补充核对备注', reason: '检查发现', changes: [{ id: 'fact_1', fields: { note: '已按模型修复核对' } }] },
          { type: 'merge_duplicate_records', title: '合并甲身份重复项', reason: '同名重复', kind: 'fact', ids: ['fact_2', 'fact_3'], primaryId: 'fact_2' },
          { type: 'merge_entities', title: '无效实体项', reason: '应被过滤', keys: ['person:不存在', 'person:甲'] },
        ],
      }
    }
    yield { type: 'text-delta', text: JSON.stringify(body) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const directPlan = await service.worldbookModelRepairPlan({ gameId: 'game-a', id: baselineId })
  assert.equal(directPlan.items.length, 4)
  assert.equal(JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions.length, 1)
  const started = await service.worldbookModelCheckStart({ gameId: 'game-a', id: baselineId })
  assert.match(started.taskId, /^wbcheck_/)
  let status = null
  for (let index = 0; index < 200; index += 1) {
    status = await service.worldbookModelCheckStatus({ gameId: 'game-a', taskId: started.taskId })
    if (status.status !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(status.status, 'succeeded')
  assert.equal(status.progress.percent, 100)
  assert.equal(status.result.findings.length, 1)
  assert.equal(status.result.findings[0].relatedFactIds.length, 2)
  assert.ok(status.result.candidateJudgments.some(item => item.kind === 'same_name_entity' && item.ref === '甲宅' && item.decision === 'merge'))
  assert.equal(JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions.length, 1)

  const plan = await service.worldbookModelRepairPlan({ gameId: 'game-a', id: baselineId })
  assert.equal(plan.items.length, 4)
  assert.ok(plan.items.every(item => item.id))
  assert.equal(JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions.length, 1)
  const applied = await service.worldbookModelRepairApply({
    gameId: 'game-a', planId: plan.planId, itemIds: plan.items.map(item => item.id),
  })
  assert.equal(applied.applied, 4)
  assert.equal(applied.rev, 2)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  assert.equal(saved.versions.length, 2)
  assert.equal(saved.versions[0].parsed.facts.length, 3)
  const latest = saved.versions[1].parsed
  assert.equal(latest.facts.length, 2)
  assert.equal(latest.facts.find(fact => fact.id === 'fact_1').category, 'profile')
  assert.equal(latest.facts.find(fact => fact.id === 'fact_1').note, '已按模型修复核对')
  assert.equal(latest.facts.find(fact => fact.id === 'fact_2').text, '短描述')
  const mergedEntity = latest.entities.filter(entity => entity.name === '甲宅')
  assert.equal(mergedEntity.length, 1)
  assert.equal(mergedEntity[0].key, 'place:甲宅')
  assert.deepEqual(mergedEntity[0].types, ['place', 'organization'])
  assert.equal(saved.versions[1].report.unresolved.length, 1)
})

test('增量存储与导出：首版完整快照，后续版本按父版本差异重建并可导出压缩', () => {
  const worldbooks = createEmptyWorldbooks()
  const makeBook = suffix => ({
    name: '增量书',
    source: EXTRA_SOURCE,
    revision: 'r1',
    globalEnabled: false,
    entries: normalizeBookEntries(Array.from({ length: 10 }, (_, index) =>
      entry(EXTRA_SOURCE, `entry:${index}`, `${suffix} 条目正文 `.repeat(120), { title: `条目${index}` }))),
  })
  const makeParsed = note => ({
    entities: Array.from({ length: 40 }, (_, index) => ({
      key: `person:人物${index}`, entityType: 'person', types: ['person'], name: `人物${index}`,
      aliases: [], note: index === 0 ? note : '设定'.repeat(100), sources: ['entry:0'], uncertain: false,
    })),
    facts: Array.from({ length: 30 }, (_, index) => ({
      id: `fact_${index + 1}`, category: 'fact', title: `事实${index + 1}`, text: '内容'.repeat(150),
      entityRefs: ['person:人物0'], participants: [], sources: ['entry:0'], uncertain: false,
    })),
    events: [{ id: 'event_1', title: '事件', text: '正文', occurredAt: '', participants: [], sources: ['entry:0'], uncertain: false }],
    roleViews: [{ id: 'view_1', ownerRef: 'person:人物0', about: '事件', awareness: '知道', targetKind: 'event', targetId: 'event_1', sources: ['entry:0'], uncertain: false }],
    latentSettings: [],
    presetNodes: [],
  })
  const bookOne = makeBook('初版')
  const bookTwo = makeBook('改版')
  const parsedOne = makeParsed('第一版')
  const parsedTwo = makeParsed('第二版')
  parsedTwo.facts.push({
    id: 'fact_31', category: 'fact', title: '新增事实', text: '新增内容', entityRefs: ['person:人物0'],
    participants: [], sources: ['entry:0'], uncertain: false,
  })
  const parsedThree = makeParsed('第三版')
  addWorldbookVersion(worldbooks, { source: EXTRA_SOURCE, name: '增量书', book: bookOne, parsed: parsedOne, report: buildReportFromParsed(parsedOne), at: AT })
  addWorldbookVersion(worldbooks, { source: EXTRA_SOURCE, name: '增量书', book: bookOne, parsed: parsedTwo, report: buildReportFromParsed(parsedTwo), at: '2026-12-31T01:00:00.000Z' })
  addWorldbookVersion(worldbooks, { source: EXTRA_SOURCE, name: '增量书', book: bookTwo, parsed: parsedThree, report: buildReportFromParsed(parsedThree), at: '2026-12-31T02:00:00.000Z' })
  const key = 'standalone:worldbooks/extra.json'
  const compact = compactWorldbooks(worldbooks)
  const stored = compact.baselines[key].versions
  assert.equal(stored.length, 3)
  assert.ok(stored[0].book && stored[0].parsed && stored[0].rules)
  assert.equal(stored[1].parentRev, 1)
  assert.equal(stored[1].book, undefined)
  assert.equal(stored[1].rules, undefined)
  assert.equal(stored[1].parsed, undefined)
  assert.ok(stored[1].parsedDelta)
  assert.equal(stored[2].parentRev, 2)
  assert.ok(stored[2].book)
  assert.ok(JSON.stringify(compact).length < JSON.stringify(worldbooks).length * 0.7)

  const hydrated = normalizeWorldbooks(JSON.parse(JSON.stringify(compact)), { strict: true })
  const versions = hydrated.baselines[key].versions
  assert.equal(versions.length, 3)
  assert.equal(versions[1].book.entries.length, 10)
  assert.equal(versions[1].parsed.entities[0].note, '第二版')
  assert.equal(versions[1].parsed.facts.length, 31)
  assert.equal(versions[1].parsed.events[0].id, 'event_1')
  assert.equal(versions[2].book.entries[0].content.includes('改版'), true)
  assert.equal(versions[2].parsed.entities[0].note, '第三版')

  const exported = buildExportDocument(createEmptyStore(), new Date(AT), worldbooks)
  assert.equal(exported.formatVersion, 3)
  const storedExport = exported.worldbooks.baselines[key].versions
  assert.equal(storedExport[1].book, undefined)
  assert.ok(storedExport[1].parsedDelta)
  const validated = validateExportDocument(JSON.parse(JSON.stringify(exported)))
  assert.equal(validated.formatVersion, 3)
  assert.equal(validated.worldbooks.baselines[key].versions[1].parsed.entities[0].note, '第二版')
  assert.equal(validated.worldbooks.baselines[key].versions[1].book.entries.length, 10)

  const broken = JSON.parse(JSON.stringify(compact))
  delete broken.baselines[key].versions[1].parsedDelta.order.facts
  assert.throws(
    () => normalizeWorldbooks(broken, { strict: true }),
    error => error.code === 'INVALID_IMPORT',
  )
})

test('服务：模型检查先筛全局目录再核对候选组，传输失败可重试', async () => {
  const setup = createWorldbookHost()
  const plugin = seededQualityPlugin()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const sourceVersion = plugin.worldbooks.baselines[baselineId].versions[0]
  sourceVersion.parsed.entities.push(
    { key: 'place:甲宅', entityType: 'place', types: ['place'], name: '甲宅', aliases: [], note: '甲的住处', sources: ['entry:0'], uncertain: false },
    { key: 'organization:甲宅', entityType: 'organization', types: ['organization'], name: '甲宅', aliases: [], note: '甲宅也是组织', sources: ['entry:0'], uncertain: false },
  )
  setup.pluginData.value = JSON.stringify(plugin)
  let directoryCalls = 0
  let verifyCalls = 0
  setup.llm.stream = async function* (request) {
    const user = request?.messages?.[0]?.content?.[0]?.text || ''
    let body = { judgments: [], findings: [] }
    if (user.includes('模式：directory')) {
      directoryCalls += 1
      if (directoryCalls === 1) {
        const failure = new Error('Stream ended without finish_reason')
        failure.code = 'TRANSPORT'
        throw failure
      }
      body = { clusters: [{ kind: 'duplicate_entity', entityCodes: ['E2', 'E3'], reason: '同名的地点与组织' }] }
    } else if (user.includes('模式：verify')) {
      verifyCalls += 1
      body = {
        findings: [{
          category: 'duplicate_entity', severity: 'high', title: '甲宅可能重复', description: '同名实体需要核对',
          evidence: 'place:甲宅 与 organization:甲宅', relatedEntityKeys: ['place:甲宅', 'organization:甲宅'],
          suggestedAction: 'merge_entities',
        }],
      }
    }
    yield { type: 'text-delta', text: JSON.stringify(body) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookModelCheckStart({ gameId: 'game-a', id: baselineId })
  let status = null
  for (let index = 0; index < 300; index += 1) {
    status = await service.worldbookModelCheckStatus({ gameId: 'game-a', taskId: started.taskId })
    if (status.status !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(status.status, 'succeeded')
  assert.equal(directoryCalls, 2)
  assert.equal(verifyCalls, 1)
  assert.equal(status.progress.percent, 100)
  assert.equal(status.result.findings.length, 1)
  assert.equal(status.result.findings[0].title, '甲宅可能重复')
  assert.deepEqual(status.result.findings[0].relatedEntityKeys, ['place:甲宅', 'organization:甲宅'])
  assert.equal(JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions.length, 1)
})

test('服务：程序检查后模型修复可直接生成预览，并识别常见修复字段别名', async () => {
  const setup = createWorldbookHost()
  const plugin = seededQualityPlugin()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  setup.pluginData.value = JSON.stringify(plugin)
  let repairPrompt = ''
  setup.llm.stream = async function* (request) {
    repairPrompt = request?.messages?.[0]?.content?.[0]?.text || ''
    const body = {
      repairs: [
        { action: 'reclassify', changes: [{ factId: 'fact_1', to: 'profile' }] },
        { action: 'merge_duplicates', recordKind: 'facts', recordIds: ['fact_2', 'fact_3'] },
      ],
    }
    yield { type: 'text-delta', text: JSON.stringify(body) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const plan = await service.worldbookModelRepairPlan({ gameId: 'game-a', id: baselineId })
  assert.equal(plan.items.length, 2)
  assert.equal(plan.items[0].type, 'set_fact_categories')
  assert.equal(plan.items[0].changes[0].id, 'fact_1')
  assert.equal(plan.items[0].changes[0].category, 'profile')
  assert.equal(plan.items[1].type, 'merge_duplicate_records')
  assert.equal(plan.items[1].kind, 'fact')
  assert.ok(plan.items[1].ids.includes('fact_2') && plan.items[1].ids.includes('fact_3'))
  assert.match(repairPrompt, /program_check_only/)
  assert.match(repairPrompt, /当前没有模型检查结果/)
  assert.equal(JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions.length, 1)
})

test('服务：模型修复顶层字段不会把修复项标题误写成事实标题', async () => {
  const setup = createWorldbookHost()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  setup.llm.stream = async function* () {
    const body = {
      items: [{
        type: 'update_fact',
        title: '模型给的修复项标题',
        reason: '补充备注',
        id: 'fact_1',
        note: '只应写入备注',
      }],
    }
    yield { type: 'text-delta', text: JSON.stringify(body) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const plan = await service.worldbookModelRepairPlan({ gameId: 'game-a', id: baselineId, rev: 1 })
  assert.equal(plan.items.length, 1)
  assert.equal(plan.items[0].type, 'update_fact')
  assert.equal(Object.prototype.hasOwnProperty.call(plan.items[0].changes[0].fields, 'title'), false)
  assert.equal(plan.items[0].changes[0].fields.note, '只应写入备注')
  const applied = await service.worldbookModelRepairApply({
    gameId: 'game-a', planId: plan.planId, itemIds: [plan.items[0].id],
  })
  assert.equal(applied.applied, 1)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  const fact = saved.versions.at(-1).parsed.facts.find(item => item.id === 'fact_1')
  assert.equal(fact.title, '甲基础信息')
  assert.equal(fact.note, '只应写入备注')
})

test('服务：过期基线版本的模型检查、补解析和手动修复被拒绝', async () => {
  const setup = createWorldbookHost()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const deduped = await service.worldbookRepairDedupe({ gameId: 'game-a', id: baselineId, rev: 1 })
  assert.equal(deduped.rev, 2)
  const attempts = [
    () => service.worldbookModelCheckStart({ gameId: 'game-a', id: baselineId, rev: 1 }),
    () => service.worldbookPrepareMissing({ gameId: 'game-a', id: baselineId, rev: 1, refs: ['entry:1'] }),
    () => service.worldbookRepairReclassify({ gameId: 'game-a', id: baselineId, rev: 1, factIds: ['fact_1'] }),
    () => service.worldbookRepairDedupe({ gameId: 'game-a', id: baselineId, rev: 1 }),
    () => service.worldbookRepairMergeEntities({ gameId: 'game-a', id: baselineId, rev: 1, name: '甲' }),
  ]
  for (const [index, attempt] of attempts.entries()) {
    await assert.rejects(attempt, error => error.code === 'REVISION_CONFLICT', `过期尝试 ${index + 1} 应被拒绝`)
  }
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  assert.equal(saved.activeRev, 2)
  assert.equal(saved.versions.length, 2)
})

test('服务：过期补解析草稿提交被拒绝', async () => {
  const setup = createWorldbookHost()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const prepared = await service.worldbookPrepareMissing({ gameId: 'game-a', id: baselineId, refs: ['entry:1'] })
  await service.worldbookRepairDedupe({ gameId: 'game-a', id: baselineId, rev: 1 })
  await assert.rejects(
    () => service.worldbookCommit({
      gameId: 'game-a',
      draftId: prepared.draftId,
      preview: { parsed: { facts: [] } },
    }),
    error => error.code === 'REVISION_CONFLICT',
  )
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  assert.equal(saved.activeRev, 2)
  assert.equal(saved.versions.length, 2)
})

test('服务：模型检查并发上限为 2，不受解析并发设置 5 影响', async () => {
  const setup = createWorldbookHost()
  const plugin = seededQualityPlugin()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const version = plugin.worldbooks.baselines[baselineId].versions[0]
  for (let index = 0; index < 80; index += 1) {
    version.parsed.entities.push({
      key: `person:批量${index}`, entityType: 'person', types: ['person'],
      name: `批量人物${index}`, aliases: [], note: '批量测试'.repeat(30),
      sources: ['entry:0'], uncertain: false,
    })
    version.parsed.facts.push({
      id: `fact_batch_${index}`, category: 'fact', title: `批量事实${index}`,
      text: '测试内容'.repeat(150), entityRefs: [`person:批量${index}`],
      participants: [], sources: ['entry:0'], uncertain: false,
    })
  }
  setup.pluginData.value = JSON.stringify(plugin)
  let active = 0
  let maxActive = 0
  setup.llm.stream = async function* (request) {
    active += 1
    maxActive = Math.max(maxActive, active)
    try {
      await new Promise(resolve => setTimeout(resolve, 8))
      const user = request?.messages?.[0]?.content?.[0]?.text || ''
      let body = { judgments: [], findings: [] }
      if (user.includes('模式：directory')) body = { clusters: [] }
      else if (user.includes('模式：verify')) body = { findings: [] }
      yield { type: 'text-delta', text: JSON.stringify(body) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    } finally {
      active -= 1
    }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  await service.worldbookSaveSettings({ gameId: 'game-a', parseConcurrency: 5 })
  const started = await service.worldbookModelCheckStart({ gameId: 'game-a', id: baselineId })
  let status = null
  for (let index = 0; index < 500; index += 1) {
    status = await service.worldbookModelCheckStatus({ gameId: 'game-a', taskId: started.taskId })
    if (status.status !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(status.status, 'succeeded')
  assert.equal(maxActive, 2)
})

test('服务：导入替换世界书基线后不会复用旧的模型修复预览', async () => {
  const plugin = seededQualityPlugin()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const { host } = createCoreHost(plugin)
  host.backgroundModel = async () => ({ provider: 'test-provider', model: 'test-model' })
  const llm = {
    async* stream() {
      const body = {
        items: [{
          type: 'update_fact', title: '补备注', reason: '核对',
          changes: [{ id: 'fact_1', fields: { note: '旧基线上的预览' } }],
        }],
      }
      yield { type: 'text-delta', text: JSON.stringify(body) }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const service = createMemoryService(host, { getLlm: () => llm })
  const plan = await service.worldbookModelRepairPlan({ gameId: 'game-a', id: baselineId, rev: 1 })
  assert.equal(plan.items.length, 1)
  const replacement = buildExportDocument(createEmptyStore(), new Date(AT), seededQualityPlugin().worldbooks)
  await service.importMemory({ gameId: 'game-a', text: JSON.stringify(replacement) })
  await assert.rejects(
    () => service.worldbookModelRepairApply({
      gameId: 'game-a', planId: plan.planId, itemIds: [plan.items[0].id],
    }),
    error => error.code === 'NOT_FOUND',
  )
})

test('服务：可按对局查询运行中的模型检查，并记录开始日志', async () => {
  const setup = createWorldbookHost()
  const plugin = seededQualityPlugin()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  setup.pluginData.value = JSON.stringify(plugin)
  let releaseGate
  const gate = new Promise(resolve => { releaseGate = resolve })
  let notifyEntered
  const entered = new Promise(resolve => { notifyEntered = resolve })
  let firstCall = true
  setup.llm.stream = async function* () {
    if (firstCall) {
      firstCall = false
      notifyEntered()
      await gate
    }
    yield { type: 'text-delta', text: JSON.stringify({ judgments: [], findings: [], clusters: [] }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookModelCheckStart({ gameId: 'game-a', id: baselineId })
  await entered
  const current = await service.worldbookModelCheckCurrent({ gameId: 'game-a' })
  assert.ok(current.job)
  assert.equal(current.job.taskId, started.taskId)
  assert.equal(current.job.id, baselineId)
  assert.equal(current.job.rev, 1)
  assert.equal(current.job.status, 'running')
  assert.ok(current.job.progress && Number.isFinite(current.job.progress.percent))
  assert.equal((await service.worldbookModelCheckCurrent({ gameId: 'game-b' })).job, null)
  const saved = JSON.parse(setup.pluginData.value)
  assert.ok(saved.games['game-a'].logs.some(item => item.level === 'info' && item.category === 'worldbook-model-check' && /开始模型检查/.test(item.message)))
  releaseGate()
  let status = null
  for (let index = 0; index < 300; index += 1) {
    status = await service.worldbookModelCheckStatus({ gameId: 'game-a', taskId: started.taskId })
    if (status.status !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(status.status, 'succeeded')
  const restored = await service.worldbookModelCheckCurrent({ gameId: 'game-a' })
  assert.equal(restored.job, null)
  assert.ok(restored.result)
  assert.equal(restored.result.id, baselineId)
  assert.equal(restored.result.rev, 1)
})

test('服务：切换对局后可查询并恢复原对局的解析草稿、进度与结果', async () => {
  const { host, llm } = createWorldbookHost()
  let releaseGate
  const gate = new Promise(resolve => { releaseGate = resolve })
  let notifyEntered
  const entered = new Promise(resolve => { notifyEntered = resolve })
  let calls = 0
  const service = createMemoryService(host, {
    getLlm: () => llm,
    generateWorldbookProposal: async () => {
      calls += 1
      notifyEntered()
      await gate
      return { entities: [], facts: [], events: [], roleViews: [], latentSettings: [], presetNodes: [], rules: [] }
    },
  })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  assert.equal((await service.worldbookDraftCurrent({ gameId: 'game-b' })).draft, null)
  const started = await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(started.draftId, prepared.draftId)
  await entered
  const running = await service.worldbookDraftCurrent({ gameId: 'game-a' })
  assert.equal(running.draft.draftId, prepared.draftId)
  assert.equal(running.draft.sourceKey, prepared.sourceKey)
  assert.equal(running.draft.book.entries.length, 3)
  assert.equal(running.parse.status, 'running')
  assert.equal(running.parse.draftId, prepared.draftId)
  assert.ok(running.parse.batchesTotal >= 1)
  releaseGate()
  await waitFor(async () => (await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })).status === 'succeeded')
  const done = await service.worldbookDraftCurrent({ gameId: 'game-a' })
  assert.equal(done.parse.status, 'succeeded')
  assert.equal(done.draft.draftId, prepared.draftId)
  const result = await service.worldbookParseResult({ gameId: 'game-a', draftId: prepared.draftId })
  assert.ok(Array.isArray(result.report.unresolved))
  assert.equal(calls, 1)
})

test('服务：解析中断后保留已完成批次，重启需手动继续，完成后预览仍可恢复', async () => {
  const batchEntries = Array.from({ length: 21 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条重启原文。`, { title: `第 ${index} 条` }))
  const setup1 = createWorldbookHost()
  const originalRead1 = setup1.host.readWorldbook
  setup1.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '重启书', revision: 'r1', globalEnabled: true, entries: batchEntries }
    : originalRead1(query)
  let batchCalls = 0
  let notifySecondEntered
  let releaseSecond
  const secondEntered = new Promise(resolve => { notifySecondEntered = resolve })
  setup1.llm.stream = async function* (request) {
    if (String(request.system || '').includes('跨批汇总核对')) {
      yield { type: 'text-delta', text: JSON.stringify({ entityMerges: [], recordMerges: [], conflicts: [] }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    batchCalls += 1
    if (batchCalls === 1) {
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          facts: [{ category: 'fact', title: '第一批事实', text: '第一批内容', sources: ['entry:0'] }],
        }),
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (batchCalls === 2) {
      notifySecondEntered()
      await new Promise(resolve => { releaseSecond = resolve })
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          facts: [{ category: 'fact', title: '第二批事实', text: '第二批内容', sources: ['entry:20'] }],
        }),
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    throw new Error('旧服务不应发起额外请求')
  }
  const service1 = createMemoryService(setup1.host, { getLlm: () => setup1.llm })
  await service1.worldbookSaveSettings({ gameId: 'game-a', parseConcurrency: 1 })
  const prepared = await service1.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const started1 = await service1.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(started1.batchesTotal, 2)
  await secondEntered
  const snapshot1 = await waitFor(() => {
    const raw = setup1.pluginData.value
    if (!raw) return null
    try {
      const job = JSON.parse(raw).worldbookParseJobs?.[prepared.draftId]
      return job && Object.keys(job.batchResults || {}).length === 1 ? raw : null
    } catch { return null }
  })
  assert.ok(snapshot1)
  const storedJob1 = JSON.parse(snapshot1).worldbookParseJobs[prepared.draftId]
  assert.equal(storedJob1.batchResults['0'].facts[0].title, '第一批事实')
  assert.deepEqual(Object.keys(JSON.parse(snapshot1).worldbooks.baselines), [])
  assert.equal(storedJob1.parseState.batchesDone, 1)
  assert.equal(storedJob1.book, undefined)
  assert.equal(storedJob1.plan, undefined)
  assert.equal(JSON.stringify(storedJob1).includes('第 0 条重启原文'), false)
  assert.ok(storedJob1.bookHash && storedJob1.planHash)

  const changed = createWorldbookHost()
  changed.pluginData.value = snapshot1
  const changedService = createMemoryService(changed.host, { getLlm: () => changed.llm })
  assert.equal((await changedService.worldbookDraftCurrent({ gameId: 'game-a' })).draft, null)

  const setup2 = createWorldbookHost()
  setup2.pluginData.value = snapshot1
  const originalRead2 = setup2.host.readWorldbook
  setup2.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '重启书', revision: 'r1', globalEnabled: true, entries: batchEntries }
    : originalRead2(query)
  const calls2 = []
  let llmCalls2 = 0
  setup2.llm.stream = async function* (request) {
    llmCalls2 += 1
    const system = String(request.system || '')
    const prompt = request.messages?.[0]?.content?.[0]?.text || ''
    calls2.push({ system, prompt })
    if (system.includes('跨批汇总核对')) {
      yield { type: 'text-delta', text: JSON.stringify({ entityMerges: [], recordMerges: [], conflicts: [] }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield {
      type: 'text-delta',
      text: JSON.stringify({
        facts: [{ category: 'fact', title: '第二批事实', text: '第二批内容', sources: ['entry:20'] }],
      }),
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service2 = createMemoryService(setup2.host, { getLlm: () => setup2.llm })
  const restored2 = await service2.worldbookDraftCurrent({ gameId: 'game-a' })
  assert.equal(restored2.draft.draftId, prepared.draftId)
  assert.equal(restored2.draft.book.entries.length, 21)
  assert.equal(restored2.parse.status, 'paused')
  assert.equal(restored2.parse.batchesDone, 1)
  assert.equal(restored2.parse.batchesTotal, 2)
  assert.equal(restored2.parse.hasResult, false)
  assert.equal(llmCalls2, 0)
  assert.equal((await service2.worldbookDraftCurrent({ gameId: 'game-b' })).draft, null)
  const started2 = await service2.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(started2.started, true)
  assert.equal(started2.reused, false)
  const done2 = await waitFor(async () => {
    const status = await service2.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })
    return status.status === 'succeeded' ? status : null
  })
  assert.equal(done2.batchesDone, 2)
  assert.equal(done2.entriesDone, 21)
  assert.equal(done2.concurrency, 1)
  const parseCalls2 = calls2.filter(call => !call.system.includes('检查并修复 Agent'))
  assert.equal(parseCalls2.length, 2)
  assert.equal(parseCalls2[0].system.includes('跨批汇总核对'), false)
  const batchPayload = JSON.parse(parseCalls2[0].prompt.slice(parseCalls2[0].prompt.indexOf('{')))
  assert.equal(batchPayload.entries.length, 1)
  assert.equal(batchPayload.entries[0].id, 'entry:20')
  assert.equal(batchPayload.directory.length, 21)
  assert.equal(parseCalls2[1].system.includes('跨批汇总核对'), true)
  const reconcilePayload = JSON.parse(parseCalls2[1].prompt.slice(parseCalls2[1].prompt.indexOf('{')))
  assert.ok(reconcilePayload.candidates.some(item => item.kind === 'fact' && item.title === '第一批事实'))
  assert.ok(reconcilePayload.candidates.some(item => item.kind === 'fact' && item.title === '第二批事实'))
  const result2 = await service2.worldbookParseResult({ gameId: 'game-a', draftId: prepared.draftId })
  assert.deepEqual(result2.parsed.facts.map(fact => fact.title).sort(), ['第一批事实', '第二批事实'])
  const snapshot2 = setup2.pluginData.value
  const storedJob2 = JSON.parse(snapshot2).worldbookParseJobs[prepared.draftId]
  assert.equal(storedJob2.phase, 'succeeded')
  assert.ok(storedJob2.result?.parsed)
  assert.equal(Object.keys(storedJob2.batchResults).length, 2)
  assert.equal(storedJob2.book, undefined)
  assert.equal(storedJob2.plan, undefined)
  assert.equal(JSON.stringify(storedJob2).includes('第 0 条重启原文'), false)

  const setup3 = createWorldbookHost()
  setup3.pluginData.value = snapshot2
  const originalRead3 = setup3.host.readWorldbook
  setup3.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '重启书', revision: 'r1', globalEnabled: true, entries: batchEntries }
    : originalRead3(query)
  let llmCalls3 = 0
  setup3.llm.stream = async function* () {
    llmCalls3 += 1
    throw new Error('已完成预览恢复不应调用模型')
  }
  const service3 = createMemoryService(setup3.host, { getLlm: () => setup3.llm })
  const restored3 = await service3.worldbookDraftCurrent({ gameId: 'game-a' })
  assert.equal(restored3.draft.draftId, prepared.draftId)
  assert.equal(restored3.parse.status, 'succeeded')
  assert.equal(restored3.parse.hasResult, true)
  assert.equal(restored3.parse.batchesDone, 2)
  const result3 = await service3.worldbookParseResult({ gameId: 'game-a', draftId: prepared.draftId })
  assert.deepEqual(result3.parsed.facts.map(fact => fact.title).sort(), ['第一批事实', '第二批事实'])
  assert.equal(llmCalls3, 0)
  assert.equal((await service3.worldbookCancel({ gameId: 'game-a', draftId: prepared.draftId })).cancelled, true)
  assert.equal(JSON.parse(setup3.pluginData.value).worldbookParseJobs?.[prepared.draftId], undefined)
  assert.equal((await service3.worldbookDraftCurrent({ gameId: 'game-a' })).draft, null)
  if (releaseSecond) releaseSecond()
  await new Promise(resolve => setTimeout(resolve, 20))
})

test('条件变体组是程序字段，不再作为模型未知顶层字段写入未解析报告', () => {
  const entries = normalizeBookEntries([{
    title: '测试', content: '<% if (getvar("stat_data.甲")) { %>甲正文<% } else { %>乙正文<% } %>', enabled: true,
  }])
  const raw = { conditionGroups: buildWorldbookConditionGroups(entries) }
  const out = normalizeWorldbookProposal(raw, entries)
  assert.equal(out.parsed.conditionGroups.length, 1)
  assert.equal(out.report.unresolved.some(item => /未识别字段：conditionGroups/.test(item.reason)), false)
})

test('同名重叠类型实体反复合并到底，类型化引用不再指向残留实体', () => {
  const entries = normalizeBookEntries([{ title: 'x', content: 'x', enabled: true }])
  const out = normalizeWorldbookProposal({
    entities: [
      { name: '荣国府', entityType: 'place', types: ['place'], sources: ['entry:0'] },
      { name: '荣国府', entityType: 'organization', types: ['organization'], sources: ['entry:0'] },
      { name: '荣国府', entityType: 'place', types: ['place', 'organization'], sources: ['entry:0'] },
    ],
    facts: [{ category: 'fact', title: '归属', text: '归属', entityRefs: ['organization:荣国府'], sources: ['entry:0'] }],
  }, entries)
  assert.equal(out.parsed.entities.filter(entity => entity.name === '荣国府').length, 1)
  assert.deepEqual(out.parsed.entities[0].types.sort(), ['organization', 'place'])
  assert.deepEqual(out.parsed.facts[0].entityRefs, [out.parsed.entities[0].key])
})

test('世界书关键词字符串按正则规则切分，含逗号的正则键不被拆开', () => {
  const entries = normalizeBookEntries([{ title: '键', content: 'x', keys: '/a,b/,ttt' }])
  assert.deepEqual(entries[0].primaryKeys, ['/a,b/', 'ttt'])
})

test('模板：受条件保护的数据表不进入无条件内容，组内保留所属分支条件', () => {
  const entries = normalizeBookEntries([{
    title: '分支表', content: '<% if (a) { %>A<% var _T=[{x:1}]; } else { %>B<% } %>', enabled: true,
  }])
  const plan = buildWorldbookParsePlan(entries, { inputBudgetK: 20 })
  const item = plan.batches.flat().find(entry => entry.id === 'entry:0')
  assert.equal(item.content.includes('数据表'), false)
  const groups = buildWorldbookConditionGroups(entries)
  assert.deepEqual(groups[0].tables[0].guard, [{ op: 'if', condition: 'a' }])
})

test('服务：模型返回的未知顶层字段经正常解析路径进入未解析报告', async () => {
  const setup = createWorldbookHost()
  const llm = {
    async* stream() {
      yield { type: 'text-delta', text: JSON.stringify({ entities: [], outline: [{ title: '第一幕', text: '开头', sources: ['entry:0'] }] }) }
    },
  }
  const service = createMemoryService(setup.host, { getLlm: () => llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.ok(parsed.report.unresolved.some(item => /outline/.test(item.reason) && item.text === '开头'))
})

test('服务：预览编辑导致的校验失败并入确认后的未解析报告', async () => {
  const setup = createWorldbookHost()
  const service = createMemoryService(setup.host, {
    getLlm: () => setup.llm,
    generateWorldbookProposal: async () => ({
      entities: [{ entityType: 'person', name: '甲', sources: ['entry:0'] }],
      facts: [{
        category: 'fact', title: '甲的事', text: '甲在河边。', entityRefs: ['person:甲'], sources: ['entry:0'],
        evidence: [{ source: 'entry:0', quote: '旧城在河边。' }],
      }],
    }),
  })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(parsed.report.unresolved.length, 0)
  const edited = clone(parsed.parsed)
  edited.entities = []
  const committed = await service.worldbookCommit({ gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: edited } })
  assert.equal(committed.unresolved, 1)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[sourceKeyOf(EXTRA_SOURCE)]
  assert.match(saved.versions[0].report.unresolved[0].reason, /事实引用的实体无法解析/)
})

test('模型分类：rule 与 structure 条目不进入设定记忆，mixed 才接收运行规则', () => {
  const entries = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '规则正文', { title: '[某规则]' }),
    entry(EXTRA_SOURCE, 'entry:1', '设定正文', { title: '设定' }),
    entry(EXTRA_SOURCE, 'entry:2', '混合正文', { title: '混合' }),
  ])
  const normalized = normalizeWorldbookProposal({
    entryClassifications: [
      { id: 'entry:0', kind: 'rule' },
      { id: 'entry:1', kind: 'setting' },
      { id: 'entry:2', kind: 'mixed' },
    ],
    entities: [
      { entityType: 'person', name: '甲', sources: ['entry:0'] },
      { entityType: 'place', name: '城', sources: ['entry:1'] },
    ],
    facts: [{ category: 'fact', title: '设定事实', text: '城在河边', sources: ['entry:1'] }],
    rules: [
      { title: '运行逻辑', text: '条件满足时执行。', sources: ['entry:2'] },
      { title: '错误规则来源', text: '不应成为运行规则。', sources: ['entry:0'] },
    ],
  }, entries)
  assert.deepEqual(normalized.parsed.entities.map(entity => entity.key), ['place:城'])
  assert.equal(normalized.parsed.facts.length, 1)
  assert.deepEqual(normalized.parsed.entryClassifications.map(item => [item.ref, item.kind]), [
    ['entry:0', 'rule'], ['entry:1', 'setting'], ['entry:2', 'mixed'],
  ])
  assert.equal(normalized.rules.length, 1)
  assert.ok(normalized.report.unresolved.some(item => /规则来源/.test(item.reason) && item.text === '错误规则来源'))
  const allRules = buildWorldbookRules(entries, normalized.rules, normalized.parsed.entryClassifications)
  assert.deepEqual(allRules.map(rule => rule.kind), ['entry', 'runtime'])
  assert.equal(allRules[0].id, 'rule:entry:entry:0')
  const onlyClassified = normalizeWorldbookProposal({
    entryClassifications: normalized.parsed.entryClassifications,
    classificationOnlyRefs: ['entry:1'],
    facts: [{ category: 'fact', title: '超长设定', text: '不应抽取', sources: ['entry:1'] }],
  }, entries)
  assert.equal(onlyClassified.parsed.facts.length, 0)
  assert.ok(onlyClassified.report.unresolved.some(item => /仅完成条目分类/.test(item.reason)))
})

test('服务：预览可编辑规则，确认导入采用编辑后的规则列表', async () => {
  const setup = createWorldbookHost()
  const service = createMemoryService(setup.host, {
    getLlm: () => setup.llm,
    generateWorldbookProposal: async () => ({
      entryClassifications: [{ id: 'entry:0', kind: 'rule' }, { id: 'entry:1', kind: 'setting' }],
      facts: [{ category: 'fact', title: '旧城', text: '旧城在河边。', sources: ['entry:1'] }],
    }),
  })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(parsed.rules.length, 1)
  assert.equal(parsed.rules[0].id, 'rule:entry:entry:0')
  const editedRules = [
    { id: 'rule:entry:entry:0', title: '改过的规则', kind: 'entry', text: '改过的规则正文', trigger: '每回合', sources: ['entry:0'] },
    { title: '用户新增规则', text: '用户新增的规则正文', trigger: '', sources: ['entry:1'] },
  ]
  const committed = await service.worldbookCommit({
    gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: parsed.parsed, rules: editedRules },
  })
  assert.equal(committed.rules, 2)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[sourceKeyOf(EXTRA_SOURCE)]
  const rules = saved.versions[0].rules
  assert.equal(rules.length, 2)
  assert.equal(rules.find(rule => rule.id === 'rule:entry:entry:0').text, '改过的规则正文')
  assert.equal(rules.find(rule => rule.title === '用户新增规则').kind, 'runtime')
})

test('服务：预览修改条目分类为规则，确认时剔除该条目设定候选并补整条规则', async () => {
  const setup = createWorldbookHost()
  const service = createMemoryService(setup.host, {
    getLlm: () => setup.llm,
    generateWorldbookProposal: async () => ({
      entryClassifications: [{ id: 'entry:0', kind: 'setting' }, { id: 'entry:1', kind: 'setting' }],
      facts: [{ category: 'fact', title: '设定', text: '来自 entry:1 的设定。', sources: ['entry:1'] }],
    }),
  })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  const edited = clone(parsed.parsed)
  edited.entryClassifications = edited.entryClassifications.map(item =>
    item.ref === 'entry:1' ? { ...item, kind: 'rule' } : item)
  const committed = await service.worldbookCommit({
    gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: edited, rules: [] },
  })
  assert.equal(committed.rules, 1)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[sourceKeyOf(EXTRA_SOURCE)]
  const version = saved.versions[0]
  assert.equal(version.parsed.facts.length, 0)
  assert.equal(version.rules[0].id, 'rule:entry:entry:1')
  assert.ok(version.report.unresolved.some(item => /规则或结构标记/.test(item.reason)))
})

test('服务：批次解析与跨批核对遇到瞬时错误自动重试后成功', async () => {
  const setup = createWorldbookHost()
  const entries = Array.from({ length: 30 }, (_, index) =>
    entry(EXTRA_SOURCE, `entry:${index}`, `第 ${index} 条长设定。`.repeat(60), { title: `条目${index}` }))
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '重试书', revision: 'r1', globalEnabled: false, entries }
    : (() => { throw new Error('unexpected') })()
  const plugin = createEmptyPluginData()
  plugin.settings.worldbookParseInputBudgetK = 4
  setup.pluginData.value = JSON.stringify(plugin)
  let batchCalls = 0
  let reconcileCalls = 0
  setup.llm.stream = async function* (request) {
    if (String(request?.system || '').includes('跨批汇总核对')) {
      reconcileCalls += 1
      if (reconcileCalls === 1) {
        const error = new Error('rate limit 429')
        error.code = 'TRANSPORT'
        throw error
      }
      yield { type: 'text-delta', text: JSON.stringify({ entityMerges: [], recordMerges: [], conflicts: [] }) }
      return
    }
    batchCalls += 1
    if (batchCalls === 1) {
      const error = new Error('Stream ended without finish_reason')
      error.code = 'TRANSPORT'
      throw error
    }
    yield { type: 'text-delta', text: JSON.stringify(fakeProposal) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.equal(parsed.report.counts.entities > 0, true)
  assert.equal(batchCalls >= 3, true)
  assert.equal(reconcileCalls, 2)
  assert.equal(parsed.report.counts.entities > 0, true)
})

test('版本差异：识别新增、修改、删除，且不让重排后的同内容记录误报', () => {
  const base = {
    entities: [{ key: 'person:甲', entityType: 'person', types: ['person'], name: '甲', aliases: [], note: '旧备注', sources: ['entry:0'], uncertain: false }],
    facts: [
      { id: 'fact_1', category: 'fact', title: '旧城', text: '旧城在河边', entityRefs: [], participants: [], relationType: '', validFrom: '', validTo: '', note: '', sources: ['entry:0'], uncertain: false },
      { id: 'fact_2', category: 'fact', title: '不变事实', text: '保持原样', entityRefs: [], participants: [], relationType: '', validFrom: '', validTo: '', note: '', sources: ['entry:1'], uncertain: false },
    ],
    events: [{ id: 'event_1', title: '旧事件', text: '曾发生', occurredAt: '', placeRef: '', participants: [], result: '', note: '', sources: ['entry:1'], uncertain: false }],
    roleViews: [],
    latentSettings: [],
    presetNodes: [],
    conditionGroups: [],
  }
  const previous = { rev: 1, parsed: base, rules: [{ id: 'rule:entry:entry:0', kind: 'entry', title: '旧规则', text: '规则正文', trigger: '', sources: ['entry:0'] }] }
  const nextParsed = {
    ...clone(base),
    entities: [{ ...clone(base.entities[0]), note: '新备注' }],
    facts: [
      { ...clone(base.facts[0]), text: '旧城在河岸' },
      { ...clone(base.facts[1]), id: 'fact_2' },
    ],
    events: [],
    roleViews: [{ id: 'view_1', ownerRef: 'person:甲', about: '旧城', awareness: '知道', targetKind: 'fact', targetId: 'fact_1', sources: ['entry:0'], uncertain: false }],
  }
  const next = { rev: 2, parsed: nextParsed, rules: [] }
  const diff = diffWorldbookVersions(previous, next)
  assert.equal(diff.fromRev, 1)
  assert.equal(diff.toRev, 2)
  assert.equal(diff.counts.entities.modified, 1)
  assert.equal(diff.counts.facts.modified, 1)
  assert.equal(diff.counts.facts.unchanged, 1)
  assert.equal(diff.counts.events.removed, 1)
  assert.equal(diff.counts.roleViews.added, 1)
  assert.equal(diff.counts.rules.removed, 1)
  assert.equal(diff.counts.facts.added, 0)
  const modifiedFact = diff.changes.find(change => change.kind === 'facts' && change.change === 'modified')
  assert.equal(modifiedFact.title, '旧城')
  assert.deepEqual(modifiedFact.fields, ['text'])
  assert.match(diff.changes.find(change => change.kind === 'rules').title, /旧规则/)
})

test('来源条目索引：按启用条目统计候选、未解析与规则结构状态', () => {
  const list = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '甲在河边。', { title: '甲' }),
    entry(EXTRA_SOURCE, 'entry:1', '规则正文', { title: '[规则]' }),
    entry(EXTRA_SOURCE, 'entry:2', '另一条设定', { title: '未覆盖' }),
    entry(EXTRA_SOURCE, 'entry:3', '停用条目', { title: '停用', enabled: false }),
  ])
  const parsed = {
    entryClassifications: [
      { id: 'entry:0', ref: 'entry:0', kind: 'setting' },
      { id: 'entry:1', ref: 'entry:1', kind: 'rule' },
      { id: 'entry:2', ref: 'entry:2', kind: 'setting' },
    ],
    entities: [{ key: 'person:甲', name: '甲', sources: ['entry:0'] }],
    facts: [{ id: 'fact_1', title: '甲在河边', text: '甲在河边。', sources: ['entry:0'] }],
    events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const report = {
    unresolved: [{ text: '没抽出来', reason: '模型遗漏', sources: ['entry:2'] }],
    uncertain: [{ text: '不确定', reason: '不确定', sources: ['entry:0'] }],
  }
  const rules = [{ id: 'rule:entry:entry:1', kind: 'entry', title: '[规则]', text: '规则正文', sources: ['entry:1'] }]
  const index = buildWorldbookSourceIndex(list, parsed, report, rules)
  assert.equal(index.totals.entries, 3)
  assert.equal(index.totals.covered, 1)
  assert.equal(index.totals.missing, 1)
  assert.equal(index.totals.unresolved, 1)
  assert.equal(index.totals.nonMemory, 1)
  assert.equal(index.totals.withUnresolved, 1)
  const covered = index.rows.find(row => row.ref === 'entry:0')
  assert.equal(covered.status, 'covered')
  assert.equal(covered.counts.entities, 1)
  assert.equal(covered.counts.facts, 1)
  assert.equal(covered.uncertain, 1)
  assert.equal(index.rows.find(row => row.ref === 'entry:1').status, 'nonMemory')
  assert.equal(index.rows.find(row => row.ref === 'entry:2').status, 'unresolved')
  assert.equal(index.rows.find(row => row.ref === 'entry:2').unresolved, 1)
  assert.equal(index.rows.some(row => row.ref === 'entry:3'), false)
})

test('角色视角：同名目标有歧义时不自动链接，服务可从歧义候选重链或取消链接', async () => {
  const list = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '同一件事的两个版本。', { title: '书' }),
  ])
  const normalized = normalizeWorldbookProposal({
    entryClassifications: [{ id: 'entry:0', kind: 'setting' }],
    facts: [
      { category: 'fact', title: '同一件事', text: '版本一', sources: ['entry:0'] },
      { category: 'fact', title: '同一件事', text: '版本二', sources: ['entry:0'] },
    ],
    roleViews: [{ ownerRef: 'person:甲', about: '同一件事', awareness: '知道', sources: ['entry:0'] }],
    entities: [{ entityType: 'person', name: '甲', sources: ['entry:0'] }],
  }, list)
  assert.equal(normalized.parsed.roleViews[0].targetId, '')
  assert.ok(normalized.report.uncertain.some(item => item.kind === 'roleView' && /多个同名/.test(item.reason)))
  const quality = analyzeWorldbookQuality({ entries: list, parsed: normalized.parsed, rules: [], report: normalized.report })
  const link = quality.roleViewLinks[0]
  assert.equal(link.issue, 'ambiguous')
  assert.equal(link.candidates.length, 2)
  const relinked = relinkRoleViews(normalized.parsed, [{ viewId: normalized.parsed.roleViews[0].id, targetKind: 'fact', targetId: normalized.parsed.facts[1].id }])
  assert.equal(relinked.changed.length, 1)
  assert.equal(relinked.parsed.roleViews[0].targetId, normalized.parsed.facts[1].id)
  assert.throws(() => relinkRoleViews(normalized.parsed, [{ viewId: normalized.parsed.roleViews[0].id, targetKind: 'fact', targetId: 'fact_404' }]), /不存在/)
})

test('服务：版本差异与角色视角重链生成新的基线版本', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const id = sourceKeyOf(EXTRA_SOURCE)
  const reclassified = await service.worldbookRepairReclassify({ gameId: 'game-a', id })
  assert.equal(reclassified.rev, 2)
  const diff = await service.worldbookDiff({ gameId: 'game-a', id, toRev: 2 })
  assert.equal(diff.fromRev, 1)
  assert.equal(diff.toRev, 2)
  assert.ok(diff.counts.facts.modified >= 1)
  assert.ok(diff.changes.some(change => change.kind === 'facts' && change.fields.includes('category')))
  await assert.rejects(() => service.worldbookDiff({ gameId: 'game-a', id, toRev: 1 }), error => error.code === 'INVALID_ARGUMENT')
  const quality = await service.worldbookQuality({ gameId: 'game-a', id })
  const link = quality.roleViewLinks.find(item => item.viewId)
  assert.ok(link)
  const unlinked = await service.worldbookRepairLinkRoleViews({
    gameId: 'game-a', id, rev: quality.rev,
    links: [{ viewId: link.viewId, targetKind: '', targetId: '' }],
  })
  assert.equal(unlinked.changed, 1)
  assert.equal(unlinked.rev, 3)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[id]
  assert.equal(saved.versions[2].parsed.roleViews.find(view => view.id === link.viewId).targetId, '')
  const relinked = await service.worldbookRepairLinkRoleViews({
    gameId: 'game-a', id, rev: 3,
    links: [{ viewId: link.viewId, targetKind: 'fact', targetId: 'fact_1' }],
  })
  assert.equal(relinked.rev, 4)
  const latest = storedWorldbooksOf(setup.pluginData).baselines[id].versions[3]
  const view = latest.parsed.roleViews.find(item => item.id === link.viewId)
  assert.equal(view.targetKind, 'fact')
  assert.equal(view.targetId, 'fact_1')
})

test('候选证据：引文逐字命中才通过，缺失或核不到时标记存疑并记未解析', () => {
  const list = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '旧城在河边。守夜会守北门。', { title: '旧城' }),
  ])
  const normalized = normalizeWorldbookProposal({
    entryClassifications: [{ id: 'entry:0', kind: 'setting' }],
    facts: [
      {
        category: 'fact', title: '旧城', text: '旧城在河边。', sources: ['entry:0'],
        evidence: [{ source: 'entry:0', quote: '旧城 在 河边。' }],
      },
      {
        category: 'fact', title: '假事实', text: '守夜会投降。', sources: ['entry:0'],
        evidence: [{ source: 'entry:0', quote: '守夜会投降' }],
      },
      { category: 'fact', title: '缺证据', text: '无引文。', sources: ['entry:0'] },
    ],
    events: [{
      title: '守北门', text: '守夜会守北门。', sources: ['entry:0'],
      evidence: { source: 'entry:0', quote: '守夜会守北门。' },
    }],
  }, list)
  const byTitle = title => normalized.parsed.facts.find(fact => fact.title === title)
  assert.equal(byTitle('旧城').evidenceStatus, 'verified')
  assert.equal(byTitle('旧城').uncertain, false)
  assert.equal(byTitle('旧城').evidence[0].verified, true)
  assert.equal(byTitle('假事实').evidenceStatus, 'unverified')
  assert.equal(byTitle('假事实').uncertain, true)
  assert.equal(byTitle('缺证据').evidenceStatus, 'missing')
  assert.equal(byTitle('缺证据').uncertain, true)
  assert.equal(normalized.parsed.events[0].evidenceStatus, 'verified')
  assert.ok(normalized.report.unresolved.some(item => /引文未在来源条目原文中找到/.test(item.reason) && item.text === '假事实'))
  assert.ok(normalized.report.unresolved.some(item => /缺少逐字证据引文/.test(item.reason) && item.text === '缺证据'))
  assert.ok(normalized.report.uncertain.some(item => item.kind === 'fact' && item.title === '假事实'))
})

test('角色化事实：普通事实也可带 participants，实体引用取并集且保留角色', () => {
  const list = normalizeBookEntries([
    entry(EXTRA_SOURCE, 'entry:0', '甲持有铜钥匙。乙在场。', { title: '持有' }),
  ])
  const normalized = normalizeWorldbookProposal({
    entryClassifications: [{ id: 'entry:0', kind: 'setting' }],
    entities: [
      { entityType: 'person', name: '甲', sources: ['entry:0'] },
      { entityType: 'person', name: '乙', sources: ['entry:0'] },
      { entityType: 'object', name: '铜钥匙', sources: ['entry:0'] },
    ],
    facts: [{
      category: 'fact', title: '甲持有铜钥匙', text: '甲持有铜钥匙。', entityRefs: ['person:甲'],
      participants: [{ entityRef: 'object:铜钥匙', role: '持有物' }, { entityRef: 'person:乙', role: '见证者' }],
      sources: ['entry:0'], evidence: [{ source: 'entry:0', quote: '甲持有铜钥匙。' }],
    }],
  }, list)
  const fact = normalized.parsed.facts[0]
  assert.deepEqual(fact.entityRefs, ['person:甲', 'object:铜钥匙', 'person:乙'])
  assert.deepEqual(fact.participants, [
    { entityRef: 'object:铜钥匙', role: '持有物' },
    { entityRef: 'person:乙', role: '见证者' },
  ])
  assert.equal(fact.evidenceStatus, 'verified')
})

test('服务：模型检查与模型修复覆盖条件变体组，修复只改标题和存疑标记', async () => {
  const setup = createWorldbookHost()
  const plugin = seededQualityPlugin()
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  plugin.worldbooks.baselines[baselineId].versions[0].parsed.conditionGroups = [{
    id: 'condition_1', title: '条件组', sources: ['entry:0'],
    variables: [{ kind: 'state', path: '同伴', via: 'getvar', raw: "getvar('stat_data.同伴')" }],
    activation: {},
    cases: [{ id: 'case_1', conditions: [{ op: 'if', condition: "getvar('stat_data.同伴')" }], text: '分支正文', entityRefs: [] }],
    tables: [], dynamic: [], uncertain: false,
  }]
  setup.pluginData.value = JSON.stringify(plugin)
  let repairCalls = 0
  setup.llm.stream = async function* (request) {
    const system = String(request?.system || '')
    const user = request?.messages?.[0]?.content?.[0]?.text || ''
    let body = { judgments: [], findings: [] }
    if (user.includes('模式：scan')) {
      assert.match(user, /conditionGroup/)
      assert.match(user, /条件组/)
      body = {
        judgments: [],
        findings: [{
          category: 'condition_error', severity: 'medium', title: '条件组可疑',
          description: '条件分支依赖未说明的变量', evidence: '条件组记录',
          relatedConditionGroupIds: ['condition_1'], suggestedAction: 'update_condition_group',
        }],
      }
    } else if (system.includes('修复助手')) {
      assert.match(user, /conditionGroups/)
      repairCalls += 1
      body = {
        items: [{
          type: 'update_condition_group', title: '核对条件组', reason: '模型检查发现可疑',
          changes: [{
            id: 'condition_1',
            fields: repairCalls === 1
              ? { title: '已核对组', uncertain: true }
              : { title: '模型第二次建议', uncertain: true },
          }],
        }],
      }
    }
    yield { type: 'text-delta', text: JSON.stringify(body) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookModelCheckStart({ gameId: 'game-a', id: baselineId })
  let status = null
  for (let index = 0; index < 200; index += 1) {
    status = await service.worldbookModelCheckStatus({ gameId: 'game-a', taskId: started.taskId })
    if (status.status !== 'running') break
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  assert.equal(status.status, 'succeeded')
  const finding = status.result.findings.find(item => item.category === 'condition_error')
  assert.ok(finding)
  assert.deepEqual(finding.relatedConditionGroupIds, ['condition_1'])
  assert.equal(finding.suggestedAction, 'update_condition_group')
  const qualityWithModel = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  const modelIssue = qualityWithModel.issues.find(item => item.source === 'model' && item.category === 'condition_error')
  assert.ok(modelIssue)
  assert.equal(modelIssue.targets[0].kind, 'conditionGroup')
  assert.equal(modelIssue.targets[0].id, 'condition_1')
  const plan = await service.worldbookModelRepairPlan({ gameId: 'game-a', id: baselineId })
  const item = plan.items.find(entry => entry.type === 'update_condition_group')
  assert.ok(item)
  assert.equal(item.changes[0].fields.title, '已核对组')
  const applied = await service.worldbookModelRepairApply({
    gameId: 'game-a', planId: plan.planId, itemIds: [item.id],
  })
  assert.equal(applied.applied, 1)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  const group = saved.versions[saved.versions.length - 1].parsed.conditionGroups[0]
  assert.equal(group.title, '已核对组')
  assert.equal(group.uncertain, true)
  assert.equal(group.cases[0].text, '分支正文')
  const secondPlan = await service.worldbookModelRepairPlan({ gameId: 'game-a', id: baselineId })
  const secondItem = secondPlan.items.find(entry => entry.type === 'update_condition_group')
  assert.ok(secondItem)
  const edited = await service.worldbookModelRepairApply({
    gameId: 'game-a',
    planId: secondPlan.planId,
    items: [{
      ...secondItem,
      changes: [{ id: 'condition_1', fields: { title: '人工修改的组名', uncertain: false } }],
    }],
  })
  assert.equal(edited.applied, 1)
  assert.equal(edited.rev, 3)
  const editedRead = await service.worldbookRead({ gameId: 'game-a', id: baselineId, rev: 3 })
  const editedGroup = editedRead.version.parsed.conditionGroups[0]
  assert.equal(editedGroup.title, '人工修改的组名')
  assert.equal(editedGroup.uncertain, false)
  assert.equal(editedGroup.cases[0].text, '分支正文')
})

test('服务：通用记录编辑支持多修改草稿、生成新版本，问题处置按版本保存', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const before = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  const profileIssue = before.issues.find(item => item.category === 'profile_candidate')
  assert.ok(profileIssue)
  assert.equal(profileIssue.disposition.status, 'open')
  const reviewed = await service.worldbookIssueReview({
    gameId: 'game-a', id: baselineId, rev: 1, issueKey: profileIssue.id, status: 'ignored', note: '人工确认保留',
  })
  assert.equal(reviewed.disposition.status, 'ignored')
  const afterReview = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.equal(afterReview.issues.find(item => item.id === profileIssue.id).disposition.status, 'ignored')
  const rawReviewed = JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions[0]
  assert.equal(rawReviewed.reviews[profileIssue.id].status, 'ignored')
  const readReviewed = await service.worldbookRead({ gameId: 'game-a', id: baselineId, rev: 1 })
  assert.equal(readReviewed.version.reviews[profileIssue.id].note, '人工确认保留')

  const operations = [
    {
      op: 'update', kind: 'fact', id: 'fact_1',
      data: { title: '甲基础信息（已改）', text: '甲是人类，来自旧城。', note: '人工补充' },
    },
    { op: 'add', kind: 'entity', data: { entityType: 'place', types: ['place'], name: '旧城', sources: [] } },
    {
      op: 'add', kind: 'fact',
      data: { category: 'fact', title: '旧城位置', text: '旧城在河边。', entityRefs: ['place:旧城'], sources: [] },
    },
    { op: 'delete', kind: 'fact', id: 'fact_3' },
  ]
  const preview = await service.worldbookEditPreview({ gameId: 'game-a', id: baselineId, rev: 1, operations })
  assert.equal(preview.rev, 1)
  assert.ok(preview.changed.some(item => item.op === 'add' && item.kind === 'entity'))
  assert.ok(preview.changed.some(item => item.op === 'delete' && item.kind === 'fact'))
  const applied = await service.worldbookEditApply({ gameId: 'game-a', id: baselineId, rev: 1, operations })
  assert.equal(applied.rev, 2)
  assert.equal(applied.changed, 4)
  const readNew = await service.worldbookRead({ gameId: 'game-a', id: baselineId, rev: 2 })
  assert.equal(readNew.version.parsed.facts.find(item => item.id === 'fact_1').title, '甲基础信息（已改）')
  assert.equal(readNew.version.parsed.facts.some(item => item.id === 'fact_3'), false)
  const oldCity = readNew.version.parsed.entities.find(item => item.name === '旧城')
  assert.equal(oldCity.manual, true)
  const addedFact = readNew.version.parsed.facts.find(item => item.title === '旧城位置')
  assert.equal(addedFact.manual, true)
  assert.equal(Object.keys(readNew.version.reviews || {}).length, 0)
  const readOld = await service.worldbookRead({ gameId: 'game-a', id: baselineId, rev: 1 })
  assert.equal(readOld.version.parsed.facts.find(item => item.id === 'fact_1').title, '甲基础信息')
  assert.equal(readOld.version.reviews[profileIssue.id].status, 'ignored')

  await assert.rejects(
    () => service.worldbookEditPreview({
      gameId: 'game-a', id: baselineId, rev: 2,
      operations: [{ op: 'delete', kind: 'entity', id: 'person:甲' }],
    }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.worldbookEditApply({ gameId: 'game-a', id: baselineId, rev: 1, operations }),
    error => error.code === 'REVISION_CONFLICT',
  )
})

test('服务：世界书编辑支持在人物实体下新增人物档案与角色视角', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const operations = [
    {
      op: 'add', kind: 'fact',
      data: {
        category: 'profile', title: '甲的新档案', text: '甲行事谨慎，重视承诺。',
        entityRefs: ['person:甲'], sources: [],
      },
    },
    {
      op: 'add', kind: 'roleView',
      data: {
        ownerRef: 'person:甲', about: '甲知道旧城的位置', awareness: '知道',
        targetKind: '', targetId: '', sources: [],
      },
    },
  ]
  const preview = await service.worldbookEditPreview({ gameId: 'game-a', id: baselineId, rev: 1, operations })
  assert.equal(preview.changed.length, 2)
  const applied = await service.worldbookEditApply({ gameId: 'game-a', id: baselineId, rev: 1, operations })
  const read = await service.worldbookRead({ gameId: 'game-a', id: baselineId, rev: applied.rev })
  const profile = read.version.parsed.facts.find(item => item.title === '甲的新档案')
  assert.equal(profile?.category, 'profile')
  assert.deepEqual(profile?.entityRefs, ['person:甲'])
  const view = read.version.parsed.roleViews.find(item => item.about === '甲知道旧城的位置')
  assert.equal(view?.ownerRef, 'person:甲')
})

function agentPromptPayload(request) {
  const user = String(request?.messages?.[0]?.content?.[0]?.text || '')
  const start = user.indexOf('{')
  return JSON.parse(user.slice(start))
}

async function waitWorldbookAgent(service, taskId) {
  return waitFor(async () => {
    const status = await service.worldbookAgentStatus({ gameId: 'game-a', taskId })
    return status.status !== 'running' ? status : null
  })
}

test('服务：检查并修复 Agent 只生成草稿，确认后一次生成新版本并带入处置', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const payloads = []
  setup.llm.stream = async function* (request) {
    const system = String(request?.system || '')
    if (system.includes('检查并修复 Agent')) {
      const payload = agentPromptPayload(request)
      payloads.push(payload)
      const issues = payload.issues || []
      const profileIssues = issues.filter(issue => issue.category === 'profile_candidate')
      const profileFactIds = [...new Set(profileIssues.flatMap(issue => (issue.targets || [])
        .filter(target => target.kind === 'fact').map(target => target.id)))]
      const factDuplicate = issues.find(issue => issue.category === 'duplicate_record' && String(issue.title).includes('事实'))
      const eventDuplicate = issues.find(issue => issue.category === 'duplicate_record' && String(issue.title).includes('事件'))
      const decisions = issues.map(issue => {
        if (issue.category === 'unresolved') return { issueId: issue.id, status: 'ignored', note: 'EJS 数据表，不是世界事实' }
        if (issue.category === 'missing_entry') return { issueId: issue.id, status: 'deferred', note: '保留人工补解析' }
        return { issueId: issue.id, status: 'fixed', note: '已在草稿中处理' }
      })
      const actions = []
      const fact1Issue = profileIssues.find(issue => (issue.targets || []).some(target => target.id === 'fact_1'))
      if (fact1Issue) {
        actions.push({
          type: 'edit', issueIds: [fact1Issue.id], reason: '补充核对备注',
          operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { note: 'Agent已核对' } }],
        })
      }
      if (profileIssues.length) {
        actions.push({
          type: 'reclassify_profiles', issueIds: profileIssues.map(issue => issue.id),
          reason: '人物直接属性归入档案', factIds: profileFactIds,
        })
      }
      if (factDuplicate) {
        actions.push({
          type: 'merge_duplicate_records', issueIds: [factDuplicate.id], reason: '事实重复',
          kind: 'fact', ids: (factDuplicate.targets || []).filter(target => target.kind === 'fact').map(target => target.id),
          primaryId: 'fact_2',
        })
      }
      if (eventDuplicate) {
        actions.push({
          type: 'merge_duplicate_records', issueIds: [eventDuplicate.id], reason: '事件重复',
          kind: 'event', ids: (eventDuplicate.targets || []).filter(target => target.kind === 'event').map(target => target.id),
          primaryId: 'event_1',
        })
      }
      yield { type: 'text-delta', text: JSON.stringify({ decisions, actions, findings: [], summary: '测试 Agent 批次' }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield { type: 'text-delta', text: JSON.stringify({ judgments: [], findings: [], clusters: [] }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookAgentStart({ gameId: 'game-a', id: baselineId })
  assert.match(started.taskId, /^wbagent_/)
  const status = await waitWorldbookAgent(service, started.taskId)
  assert.equal(status.status, 'succeeded')
  assert.equal(status.progress.phase, 'done')
  assert.equal(status.progress.stage, 'done')
  assert.ok(status.startedAt)
  assert.ok(status.finishedAt)
  assert.ok(status.result.draftId)
  assert.equal(payloads.length >= 1, true)
  assert.ok(payloads.some(payload => (payload.context?.entries || []).some(entry => entry.ref === 'entry:0' && entry.content.includes('人物甲'))))
  assert.equal(JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions.length, 1)
  const draft = await service.worldbookAgentDraft({ gameId: 'game-a', draftId: status.result.draftId })
  assert.ok(draft.changed > 0)
  assert.ok(draft.actions.some(action => action.type === 'reclassify_profiles' && action.ok))
  assert.ok(draft.actions.some(action => action.type === 'merge_duplicate_records' && action.ok))
  assert.ok(draft.actions.some(action => action.type === 'edit' && action.ok))
  assert.ok(draft.conclusions.some(conclusion => conclusion.status === 'fixed'))
  assert.ok(draft.conclusions.some(conclusion => conclusion.status === 'ignored' && /EJS/.test(conclusion.note)))
  assert.ok(draft.conclusions.some(conclusion => conclusion.status === 'deferred'))
  const applied = await service.worldbookAgentApply({ gameId: 'game-a', draftId: status.result.draftId })
  assert.equal(applied.versionCreated, true)
  assert.equal(applied.rev, 2)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  assert.equal(saved.versions.length, 2)
  assert.equal(saved.versions[0].parsed.facts.length, 3)
  const latest = saved.versions[1].parsed
  assert.equal(latest.facts.find(fact => fact.id === 'fact_1').category, 'profile')
  assert.equal(latest.facts.find(fact => fact.id === 'fact_1').note, 'Agent已核对')
  assert.equal(latest.facts.filter(fact => fact.title === '甲的身份').length, 1)
  assert.equal(latest.events.length, 1)
  assert.equal(saved.versions[1].report.unresolved.length, 1)
  const reviews = Object.values(saved.versions[1].reviews || {})
  assert.ok(reviews.some(item => item.status === 'ignored'))
  assert.ok(reviews.some(item => item.status === 'deferred'))
  await assert.rejects(
    () => service.worldbookAgentDraft({ gameId: 'game-a', draftId: status.result.draftId }),
    error => error.code === 'NOT_FOUND',
  )
})

test('服务：检查并修复 Agent 只给结论时不生成新版本，草稿可放弃并在确认后保存处置', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  setup.llm.stream = async function* (request) {
    const system = String(request?.system || '')
    if (system.includes('检查并修复 Agent')) {
      const payload = agentPromptPayload(request)
      const decisions = (payload.issues || []).map(issue => ({
        issueId: issue.id, status: 'ignored', note: 'Agent 判断暂不需要改动数据',
      }))
      yield { type: 'text-delta', text: JSON.stringify({ decisions, actions: [], findings: [], summary: '只给结论' }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield { type: 'text-delta', text: JSON.stringify({ judgments: [], findings: [], clusters: [] }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const first = await service.worldbookAgentStart({ gameId: 'game-a', id: baselineId })
  const firstStatus = await waitWorldbookAgent(service, first.taskId)
  assert.equal(firstStatus.status, 'succeeded')
  const firstDraft = await service.worldbookAgentDraft({ gameId: 'game-a', draftId: firstStatus.result.draftId })
  assert.equal(firstDraft.changed, 0)
  assert.ok(firstDraft.conclusions.length > 0)
  assert.equal(firstDraft.conclusions.every(item => item.status === 'ignored'), true)
  const currentDraft = await service.worldbookAgentCurrent({ gameId: 'game-a' })
  assert.equal(currentDraft.job, null)
  assert.equal(currentDraft.draft?.draftId, firstStatus.result.draftId)
  assert.equal(storedWorldbooksOf(setup.pluginData).baselines[baselineId].versions.length, 1)
  assert.equal(storedWorldbooksOf(setup.pluginData).baselines[baselineId].versions[0].reviews, undefined)
  const discarded = await service.worldbookAgentDiscard({ gameId: 'game-a', draftId: firstStatus.result.draftId })
  assert.equal(discarded.discarded, true)
  assert.equal((await service.worldbookAgentCurrent({ gameId: 'game-a' })).draft, null)
  assert.equal(storedWorldbooksOf(setup.pluginData).baselines[baselineId].versions[0].reviews, undefined)
  const second = await service.worldbookAgentStart({ gameId: 'game-a', id: baselineId })
  const secondStatus = await waitWorldbookAgent(service, second.taskId)
  assert.equal(secondStatus.status, 'succeeded')
  const applied = await service.worldbookAgentApply({ gameId: 'game-a', draftId: secondStatus.result.draftId })
  assert.equal(applied.versionCreated, false)
  assert.equal(applied.rev, 1)
  const saved = storedWorldbooksOf(setup.pluginData).baselines[baselineId]
  assert.equal(saved.versions.length, 1)
  assert.ok(Object.keys(saved.versions[0].reviews || {}).length > 0)
  const quality = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.ok(quality.issues.length > 0)
  assert.equal(quality.issues.every(issue => issue.disposition.status === 'ignored'), true)
})

test('服务：基线版本变化使运行中的检查并修复 Agent 失效', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  let markEntered
  let release
  const entered = new Promise(resolve => { markEntered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  setup.llm.stream = async function* (request) {
    markEntered()
    await gate
    const system = String(request?.system || '')
    if (system.includes('检查并修复 Agent')) {
      const payload = agentPromptPayload(request)
      const decisions = (payload.issues || []).map(issue => ({
        issueId: issue.id, status: 'deferred', note: '等待基线变化测试',
      }))
      yield { type: 'text-delta', text: JSON.stringify({ decisions, actions: [], findings: [], summary: '测试' }) }
    } else {
      yield { type: 'text-delta', text: JSON.stringify({ judgments: [], findings: [], clusters: [] }) }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookAgentStart({ gameId: 'game-a', id: baselineId })
  await entered
  await service.worldbookRestore({ gameId: 'game-a', id: baselineId, rev: 1 })
  release()
  const status = await waitWorldbookAgent(service, started.taskId)
  assert.equal(status.status, 'failed')
  assert.match(status.error, /数据已变化|失效/)
})

test('服务：dispose 清理运行任务，旧任务返回后不再出现在状态中', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  let markEntered
  let release
  const entered = new Promise(resolve => { markEntered = resolve })
  const gate = new Promise(resolve => { release = resolve })
  setup.llm.stream = async function* () {
    markEntered()
    await gate
    yield { type: 'text-delta', text: '{}' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookAgentStart({ gameId: 'game-a', id: baselineId })
  await entered
  service.dispose()
  await assert.rejects(
    () => service.worldbookAgentStatus({ gameId: 'game-a', taskId: started.taskId }),
    error => error.code === 'NOT_FOUND',
  )
  release()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions.length, 1)
})

test('服务：解析 Agent 整理问题并在确认导入后保留处置', async () => {
  const setup = createWorldbookHost()
  const originalRead = setup.host.readWorldbook
  const entries = [
    entry(EXTRA_SOURCE, 'entry:0', '第一条原文。', { title: '第一条' }),
    entry(EXTRA_SOURCE, 'entry:1', '第二条原文。', { title: '第二条' }),
  ]
  setup.host.readWorldbook = async query => query.path === EXTRA_SOURCE.path
    ? { source: EXTRA_SOURCE, name: '解析整理书', revision: 'r1', globalEnabled: false, entries }
    : originalRead(query)
  let agentCalls = 0
  setup.llm.stream = async function* (request) {
    const system = String(request?.system || '')
    const prompt = request?.messages?.[0]?.content?.[0]?.text || ''
    let body
    if (system.includes('检查并修复 Agent')) {
      agentCalls += 1
      const payload = JSON.parse(prompt.slice(prompt.indexOf('{')))
      const decisions = (payload.issues || []).map(issue => ({
        issueId: issue.id, status: 'ignored', note: '模板内容，不是世界记忆事实',
      }))
      body = { decisions, actions: [], findings: [], summary: '解析整理测试' }
    } else {
      const ids = [...new Set(prompt.match(/entry:\d+/g) || [])]
      body = {
        facts: ids.map(id => ({
          category: 'fact',
          title: `事实 ${id}`,
          text: `内容 ${id}`,
          sources: [id],
          evidence: [{ source: id, quote: entries.find(item => item.ref === id)?.content || '' }],
        })),
        unresolved: [{ text: '某段无法归类', reason: '模板内容', sources: ['entry:0'] }],
      }
    }
    yield { type: 'text-delta', text: JSON.stringify(body) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  assert.ok(agentCalls >= 1)
  assert.ok(parsed.report.unresolved.length >= 1)
  const committed = await service.worldbookCommit({
    gameId: 'game-a', draftId: prepared.draftId, preview: parsed,
  })
  const quality = await service.worldbookQuality({ gameId: 'game-a', id: committed.id, rev: committed.rev })
  const unresolvedIssue = quality.issues.find(issue => issue.kind === 'unresolved')
  assert.equal(unresolvedIssue?.disposition?.status, 'ignored')
})

test('服务：检查并修复 Agent 动作修复模型 finding 后不再保留该问题', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  setup.llm.stream = async function* (request) {
    const system = String(request?.system || '')
    const user = request?.messages?.[0]?.content?.[0]?.text || ''
    let body = { judgments: [], findings: [], clusters: [] }
    if (system.includes('检查并修复 Agent')) {
      const payload = agentPromptPayload(request)
      const decisions = []
      const actions = []
      for (const issue of payload.issues || []) {
        if (issue.source === 'model') {
          decisions.push({ issueId: issue.id, status: 'fixed', note: '补充核对备注' })
          actions.push({
            type: 'edit', issueIds: [issue.id], reason: '补充核对备注',
            operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { note: '模型问题已核对' } }],
          })
        } else {
          decisions.push({ issueId: issue.id, status: 'deferred', note: '留给人工处理' })
        }
      }
      body = { decisions, actions, findings: [], summary: '模型问题修复测试' }
    } else if (user.includes('模式：scan')) {
      body = {
        judgments: [], findings: [{
          category: 'contradiction', severity: 'medium', title: '模型矛盾',
          description: '两条事实互相矛盾', evidence: 'fact_1 与 fact_2',
          relatedFactIds: ['fact_1', 'fact_2'], suggestedAction: 'edit',
        }],
      }
    }
    yield { type: 'text-delta', text: JSON.stringify(body) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookAgentStart({ gameId: 'game-a', id: baselineId })
  const status = await waitWorldbookAgent(service, started.taskId)
  assert.equal(status.status, 'succeeded')
  const applied = await service.worldbookAgentApply({ gameId: 'game-a', draftId: status.result.draftId })
  const quality = await service.worldbookQuality({ gameId: 'game-a', id: applied.id, rev: applied.rev })
  assert.equal(quality.issues.filter(issue => issue.source === 'model' && issue.title === '模型矛盾').length, 0)
})

function agentSessionLlm(setup) {
  setup.llm.stream = async function* (request) {
    const system = String(request?.system || '')
    const user = String(request?.messages?.[0]?.content?.[0]?.text || '')
    if (system.includes('检查并修复 Agent')) {
      const payload = agentPromptPayload(request)
      const decisions = (payload.issues || []).map(issue => ({
        issueId: issue.id,
        status: issue.source === 'model' ? 'deferred' : 'ignored',
        note: issue.source === 'model' ? '留给人工核对' : '程序问题暂不改动',
      }))
      yield { type: 'text-delta', text: JSON.stringify({ decisions, actions: [], findings: [], summary: '会话测试' }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (user.includes('模式：scan')) {
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          judgments: [],
          findings: [{
            category: 'contradiction', severity: 'medium', title: '需人工核对矛盾',
            description: '两条事实互相矛盾', evidence: 'fact_1 与 fact_2',
            relatedFactIds: ['fact_1', 'fact_2'], suggestedAction: 'edit',
          }],
        }),
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield { type: 'text-delta', text: JSON.stringify({ judgments: [], findings: [], clusters: [] }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

test('§49 临时会话槽：草稿与结论跨重启恢复、确认后保留待人工问题、孤儿处置只标注不删', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  agentSessionLlm(setup)
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookAgentStart({ gameId: 'game-a', id: baselineId })
  const status = await waitWorldbookAgent(service, started.taskId)
  assert.equal(status.status, 'succeeded')
  const raw = JSON.parse(setup.pluginData.value)
  const session = raw.worldbookAgentSession
  assert.ok(session)
  assert.equal(session.gameId, 'game-a')
  assert.equal(session.baselineId, baselineId)
  assert.equal(session.rev, 1)
  assert.equal(session.draft.draftId, status.result.draftId)
  assert.ok(session.draft.parsedDelta || session.draft.parsed)
  assert.equal(session.check.kind, 'agent')
  assert.ok(session.check.findings.some(item => item.title === '需人工核对矛盾'))
  assert.equal(raw.worldbooks.baselines[baselineId].versions.length, 1)
  const exportDoc = buildExportDocument(createEmptyStore(), new Date(), raw.worldbooks)
  assert.equal(Object.hasOwn(exportDoc, 'worldbookAgentSession'), false)

  // 模拟重启酒馆：新建服务实例，内存 Map 全部清空
  const restarted = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const current = await restarted.worldbookAgentCurrent({ gameId: 'game-a' })
  assert.equal(current.draft?.draftId, status.result.draftId)
  assert.equal(current.check?.kind, 'agent')
  assert.equal(current.stale, false)
  const draft = await restarted.worldbookAgentDraft({ gameId: 'game-a', draftId: status.result.draftId })
  assert.equal(draft.invalid, false)
  assert.ok(draft.conclusions.some(item => item.status === 'deferred' && item.note === '留给人工核对'))
  assert.ok(draft.diff && typeof draft.diff === 'object')
  const beforeApply = await restarted.worldbookQuality({ gameId: 'game-a', id: baselineId })
  const modelIssue = beforeApply.issues.find(issue => issue.source === 'model' && issue.title === '需人工核对矛盾')
  assert.ok(modelIssue)
  assert.equal(modelIssue.disposition.status, 'open')
  assert.equal(beforeApply.check.kind, 'agent')

  const applied = await restarted.worldbookAgentApply({ gameId: 'game-a', draftId: status.result.draftId })
  assert.equal(applied.versionCreated, false)
  assert.equal(JSON.parse(setup.pluginData.value).worldbookAgentSession.draft, null)

  // 再次重启：已确认草稿留下的待人工问题仍在
  const restarted2 = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const afterApply = await restarted2.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.ok(afterApply.issues.some(issue => issue.source === 'model'
    && issue.title === '需人工核对矛盾'
    && issue.disposition.status === 'deferred'
    && issue.disposition.note === '留给人工核对'))
  const reviewedId = afterApply.issues.find(issue => issue.source === 'model').id
  await restarted2.worldbookIssueReview({
    gameId: 'game-a', id: baselineId, rev: 1, issueKey: reviewedId, status: 'deferred', note: '留给人工复查',
  })
  await restarted2.worldbookAgentDiscard({ gameId: 'game-a', draftId: '', clearSession: true })
  assert.equal(JSON.parse(setup.pluginData.value).worldbookAgentSession, null)
  const afterClear = await restarted2.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.equal(afterClear.issues.some(issue => issue.source === 'model'), false)
  assert.equal(afterClear.orphanReviews.length, 1)
  assert.equal(afterClear.orphanReviews[0].id, reviewedId)
  assert.equal(afterClear.orphanReviews[0].note, '留给人工复查')
  assert.equal(JSON.parse(setup.pluginData.value).worldbooks.baselines[baselineId].versions[0].reviews[reviewedId].note, '留给人工复查')
})

test('§49 临时会话槽：基线版本变化即失效，回退旧版本不复活旧检查结论', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  agentSessionLlm(setup)
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookAgentStart({ gameId: 'game-a', id: baselineId })
  const status = await waitWorldbookAgent(service, started.taskId)
  assert.equal(status.status, 'succeeded')
  const edited = await service.worldbookEditApply({
    gameId: 'game-a', id: baselineId, rev: 1,
    operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { title: '人工改名' } }],
  })
  assert.equal(edited.rev, 2)
  assert.equal(JSON.parse(setup.pluginData.value).worldbookAgentSession, null)
  const afterEdit = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.equal(afterEdit.check, null)
  assert.equal(afterEdit.issues.some(issue => issue.source === 'model'), false)
  await assert.rejects(
    () => service.worldbookAgentDraft({ gameId: 'game-a', draftId: status.result.draftId }),
    error => error.code === 'NOT_FOUND',
  )
  await assert.rejects(
    () => service.worldbookAgentApply({ gameId: 'game-a', draftId: status.result.draftId }),
    error => error.code === 'NOT_FOUND',
  )
  await service.worldbookRestore({ gameId: 'game-a', id: baselineId, rev: 1 })
  const afterRestore = await service.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.equal(afterRestore.check, null)
  assert.equal(afterRestore.issues.some(issue => issue.source === 'model'), false)
})

test('§49 临时会话槽：独立模型检查结论跨重启恢复，体积淘汰不删除会话槽', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  agentSessionLlm(setup)
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const started = await service.worldbookModelCheckStart({ gameId: 'game-a', id: baselineId })
  await waitFor(async () => (await service.worldbookModelCheckStatus({ gameId: 'game-a', taskId: started.taskId })).status === 'succeeded')
  const raw = JSON.parse(setup.pluginData.value)
  assert.equal(raw.worldbookAgentSession.check.kind, 'model')
  assert.equal(raw.worldbookAgentSession.draft, null)
  const restarted = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const current = await restarted.worldbookModelCheckCurrent({ gameId: 'game-a' })
  assert.equal(current.result?.id, baselineId)
  assert.equal(current.result?.rev, 1)
  assert.ok(current.result.findings.some(item => item.title === '需人工核对矛盾'))
  const quality = await restarted.worldbookQuality({ gameId: 'game-a', id: baselineId })
  assert.equal(quality.check.kind, 'model')
  assert.ok(quality.issues.some(issue => issue.source === 'model' && issue.title === '需人工核对矛盾'))
  await assert.rejects(
    () => restarted.worldbookModelRepairPlan({ gameId: 'game-a', id: baselineId }),
    error => error.code === 'MODEL_OUTPUT_INVALID',
  )
  assert.ok(JSON.parse(setup.pluginData.value).games['game-a'].logs.some(item =>
    item.category === 'worldbook-model-repair' && /参考已有模型检查（判断 0 条、问题 1 条）/.test(item.message)))
  const fitted = fitPluginData(raw, 1)
  assert.ok(fitted.bytes > 1)
  assert.ok(fitted.doc.worldbookAgentSession)
  assert.equal(normalizeWorldbookAgentSession({
    ...raw.worldbookAgentSession,
    check: { ...raw.worldbookAgentSession.check, findings: Array(500).fill({ title: 'x' }) },
  }).check.findings.length, 400)
  assert.equal(normalizeWorldbookAgentSession(null), null)
})

test('§51 通用引用：归一化去重、非法项返回原因、目标与条件分支解析', () => {
  const normalized = normalizeWorldbookRefs([
    { kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' },
    { kind: 'fact', id: 'fact_1' },
    { kind: 'fact', id: 'fact_1' },
    { kind: 'entity', id: 'person:甲' },
    { kind: 'conditionCase', groupId: 'condition_1' },
    { kind: 'conditionGroup', id: '' },
    'bad',
  ])
  assert.deepEqual(normalized.refs, [
    { kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' },
    { kind: 'fact', id: 'fact_1' },
  ])
  assert.equal(normalized.errors.length, 4)
  assert.ok(normalized.errors.some(message => /不支持的引用类型：entity/.test(message)))
  assert.ok(normalized.errors.some(message => /条件分支引用需要 groupId 与 caseId/.test(message)))
  assert.ok(normalized.errors.some(message => /引用项格式无效/.test(message)))
  assert.equal(worldbookRefKey(normalized.refs[0]), 'conditionCase|condition_1|case_1')
  assert.equal(worldbookRefKey(normalized.refs[1]), 'fact|fact_1')
  assert.deepEqual(normalizeWorldbookRefs(null), { refs: [], errors: [] })
  assert.deepEqual(normalizeWorldbookRefs('x'), { refs: [], errors: ['引用列表格式无效'] })
  const parsed = {
    facts: [{ id: 'fact_1', title: '事实一' }],
    conditionGroups: [{ id: 'condition_1', title: '年龄组', cases: [{ id: 'case_1', order: 1, text: '分支正文' }] }],
  }
  assert.equal(resolveWorldbookRef(parsed, { kind: 'fact', id: 'fact_1' }).exists, true)
  const branch = resolveWorldbookRef(parsed, { kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' })
  assert.equal(branch.exists, true)
  assert.equal(branch.branch.id, 'case_1')
  assert.equal(branch.title, '年龄组 · case_1')
  assert.equal(resolveWorldbookRef(parsed, { kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_9' }).exists, false)
  assert.equal(resolveWorldbookRef(parsed, { kind: 'conditionCase', groupId: 'condition_9', caseId: 'case_1' }).exists, false)
  assert.equal(resolveWorldbookRef(parsed, { kind: 'conditionGroup', id: 'condition_9' }).exists, false)
  const listed = listWorldbookRefs({
    facts: [{ id: 'fact_1', title: '事实一', refs: [{ kind: 'conditionGroup', id: 'condition_1' }] }],
    conditionGroups: [{ id: 'condition_1', title: '年龄组', refs: [{ kind: 'fact', id: 'fact_1' }] }],
  })
  assert.deepEqual(listed.map(item => [item.ownerKind, item.ownerId, worldbookRefKey(item.ref)]), [
    ['fact', 'fact_1', 'conditionGroup|condition_1'],
    ['conditionGroup', 'condition_1', 'fact|fact_1'],
  ])
})

test('§52 解析质量收口：note 归一化去重、头衔别名判定与静态年龄保守标注', () => {
  assert.equal(mergeNoteText('甲是团长。', '甲是团长；村中长者；', '村中长者', '附近唯一的铁匠'), '甲是团长。；村中长者；附近唯一的铁匠')
  assert.equal(mergeNoteText('', null, undefined), '')
  assert.equal(mergeNoteText('短；村中长者', '村中长者；'), '短；村中长者')
  assert.equal(isTitleLikeAlias('狂战士团长'), true)
  assert.equal(isTitleLikeAlias('王储'), true)
  assert.equal(isTitleLikeAlias('西境公爵'), true)
  assert.equal(isTitleLikeAlias('阿甲'), false)
  assert.equal(isTitleLikeAlias(''), false)
  const entries = normalizeBookEntries([entry(EXTRA_SOURCE, 'entry:0', '甲是铁匠，现年55岁。')])
  const { parsed, report } = normalizeWorldbookProposal({
    entities: [
      { entityType: 'person', name: '甲', aliases: ['阿甲'], note: '铁匠；住在村口', sources: ['entry:0'] },
      { entityType: 'person', name: '甲', aliases: ['团长', '老甲'], note: '住在村口；铁匠。', sources: ['entry:0'] },
    ],
    facts: [
      { category: 'profile', title: '年龄', text: '当前 55 岁。', entityRefs: ['person:甲'], sources: ['entry:0'], evidence: [{ source: 'entry:0', quote: '现年55岁' }] },
      { category: 'profile', title: '所属', text: '属于圣光骑士团。', entityRefs: ['person:甲'], sources: ['entry:0'], evidence: [{ source: 'entry:0', quote: '甲是铁匠' }] },
    ],
  }, entries)
  const person = parsed.entities.find(item => item.key === 'person:甲')
  assert.deepEqual(person.aliases, ['阿甲', '老甲'])
  assert.equal(person.note, '铁匠；住在村口')
  const ageFact = parsed.facts.find(item => item.title === '年龄')
  assert.equal(ageFact.uncertain, true)
  assert.equal(ageFact.text, '当前 55 岁。')
  assert.equal(parsed.facts.find(item => item.title === '所属').uncertain, false)
  assert.ok(report.uncertain.some(item => item.kind === 'fact' && item.title === '年龄'))
  assert.equal(isTimeBoundProfileFact({ category: 'fact', title: '年龄', text: '当前 55 岁。' }), false)
})

test('§52 提示词：实体只做身份索引、描述性内容归人物档案、时效性内容保留时点语境', () => {
  assert.match(WORLDBOOK_MODEL_SYSTEM_PROMPT, /实体只做身份索引/)
  assert.match(WORLDBOOK_MODEL_SYSTEM_PROMPT, /头衔、职务、身份.*不作为别名/)
  assert.match(WORLDBOOK_MODEL_SYSTEM_PROMPT, /按主题写成 category "profile"/)
  assert.match(WORLDBOOK_MODEL_SYSTEM_PROMPT, /时效性内容必须保留时点语境/)
  assert.match(WORLDBOOK_MODEL_SYSTEM_PROMPT, /不得当作永久档案/)
})

test('§57 待保存修改临时槽：重启后按当前基线版本恢复，清空、确认保存与删局后清理', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const operations = [
    { op: 'update', kind: 'fact', id: 'fact_1', data: { title: '实体改名（待保存）' } },
    { op: 'add', kind: 'event', data: { title: '新事件', text: '待保存修改里的新事件' } },
    { op: 'delete', kind: 'fact', id: 'fact_3' },
  ]
  const saved = await service.worldbookEditPendingSave({ gameId: 'game-a', id: baselineId, rev: 1, operations })
  assert.equal(saved.saved, true)
  assert.equal(saved.count, 3)
  const slot = JSON.parse(setup.pluginData.value).worldbookEditPending
  assert.equal(slot.gameId, 'game-a')
  assert.equal(slot.baselineId, baselineId)
  assert.equal(slot.rev, 1)
  assert.equal(slot.operations.length, 3)

  // 模拟重启酒馆：新服务实例内存全空，待保存修改仍从插件临时槽恢复。
  const restarted = createMemoryService(setup.host, { getLlm: () => setup.llm })
  const read = await restarted.worldbookEditPendingRead({ gameId: 'game-a' })
  assert.equal(read.pending.baselineId, baselineId)
  assert.equal(read.pending.rev, 1)
  assert.deepEqual(read.pending.operations, operations)
  // 其他对局、其他基线或不匹配的版本读不到。
  assert.equal((await restarted.worldbookEditPendingRead({ gameId: 'game-b' })).pending, null)
  assert.equal((await restarted.worldbookEditPendingRead({ gameId: 'game-a', id: baselineId, rev: 2 })).pending, null)
  assert.equal((await restarted.worldbookEditPendingRead({ gameId: 'game-a', id: 'other-baseline' })).pending, null)
  // 临时槽不进入世界书导出包。
  const exported = buildExportDocument(createEmptyStore(), new Date(AT), JSON.parse(setup.pluginData.value).worldbooks)
  assert.equal(Object.hasOwn(exported, 'worldbookEditPending'), false)

  // 手动清空后槽清空；再次保存后确认保存生成新版本也会清空槽。
  const cleared = await restarted.worldbookEditPendingClear({ gameId: 'game-a' })
  assert.equal(cleared.cleared, true)
  assert.equal(JSON.parse(setup.pluginData.value).worldbookEditPending, null)
  assert.equal((await restarted.worldbookEditPendingRead({ gameId: 'game-a' })).pending, null)
  await restarted.worldbookEditPendingSave({ gameId: 'game-a', id: baselineId, rev: 1, operations })
  const applied = await restarted.worldbookEditApply({
    gameId: 'game-a', id: baselineId, rev: 1,
    operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { title: '正式改名' } }],
  })
  assert.equal(applied.rev, 2)
  assert.equal(JSON.parse(setup.pluginData.value).worldbookEditPending, null)
  // 内存里的槽被保存后，清空接口不误清其他对局的槽。
  await restarted.worldbookEditPendingSave({
    gameId: 'game-a', id: baselineId, rev: 2,
    operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { title: 'v2 待保存' } }],
  })
  const wrongGameClear = await restarted.worldbookEditPendingClear({ gameId: 'game-b' })
  assert.equal(wrongGameClear.cleared, false)
  assert.equal(JSON.parse(setup.pluginData.value).worldbookEditPending.gameId, 'game-a')
  await restarted.forgetGame('game-a')
  assert.equal(JSON.parse(setup.pluginData.value).worldbookEditPending, null)
})

test('§57 待保存修改临时槽：非法操作与超限拒绝，版本变化后旧槽失效', async () => {
  const setup = createWorldbookHost()
  setup.pluginData.value = JSON.stringify(seededQualityPlugin())
  const baselineId = sourceKeyOf(EXTRA_SOURCE)
  const service = createMemoryService(setup.host, { getLlm: () => setup.llm })
  await assert.rejects(
    () => service.worldbookEditPendingSave({
      gameId: 'game-a', id: baselineId, rev: 1,
      operations: [{ op: 'nuke', kind: 'fact', id: 'fact_1' }],
    }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.worldbookEditPendingSave({
      gameId: 'game-a', id: baselineId, rev: 1,
      operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { text: 'x'.repeat(4 * 1024 * 1024 + 1024) } }],
    }),
    error => error.code === 'EDIT_PENDING_TOO_LARGE',
  )
  await assert.rejects(
    () => service.worldbookEditPendingSave({ gameId: 'game-a', id: 'missing-baseline', rev: 1, operations: [{ op: 'delete', kind: 'fact', id: 'fact_1' }] }),
    error => error.code === 'NOT_FOUND',
  )
  assert.equal(JSON.parse(setup.pluginData.value).worldbookEditPending, null)

  // 版本变化（检查修复生成新版本）后旧版本的待保存修改读不到；保存旧版本被拒绝。
  await service.worldbookEditPendingSave({
    gameId: 'game-a', id: baselineId, rev: 1,
    operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { title: '旧版本修改' } }],
  })
  const deduped = await service.worldbookRepairDedupe({ gameId: 'game-a', id: baselineId })
  assert.equal(deduped.rev, 2)
  const restarted = createMemoryService(setup.host, { getLlm: () => setup.llm })
  assert.equal((await restarted.worldbookEditPendingRead({ gameId: 'game-a' })).pending, null)
  assert.equal(JSON.parse(setup.pluginData.value).worldbookEditPending, null)
  await assert.rejects(
    () => restarted.worldbookEditPendingSave({
      gameId: 'game-a', id: baselineId, rev: 1,
      operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { title: '继续改' } }],
    }),
    error => error.code === 'REVISION_CONFLICT',
  )
  // 规范化：空操作、非法操作、非法基线 id 均视为无槽。
  assert.equal(normalizeWorldbookEditPending(null), null)
  assert.equal(normalizeWorldbookEditPending({ gameId: 'g', baselineId: 'b', rev: 1, operations: [] }), null)
  assert.equal(normalizeWorldbookEditPending({ gameId: 'g', baselineId: '__proto__', rev: 1, operations: [{ op: 'delete', kind: 'fact', id: 'fact_1' }] }), null)
  assert.equal(normalizeWorldbookEditPending({ gameId: 'g', baselineId: 'b', rev: 1, operations: [{ op: 'delete', kind: 'unknown', id: 'x' }] }), null)
  assert.equal(normalizeWorldbookEditPending({ gameId: 'g', baselineId: 'b', rev: 1, operations: [{ op: 'delete', kind: 'fact', id: 'fact_1' }] }).operations.length, 1)
})
