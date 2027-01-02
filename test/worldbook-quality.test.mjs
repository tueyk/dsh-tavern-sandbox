import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeConditionGroupIssues,
  analyzeWorldbookQuality,
  buildReportFromParsed,
  mergeDuplicateItems,
  mergeDuplicateRecordGroup,
  mergeEntitiesByKeys,
  mergeParsedForMissing,
  mergeSameNameEntityTypes,
  reclassifyCharacterProfileFacts,
  updateConditionGroupFields,
} from '../lib/worldbook-quality.mjs'
import { buildWorldbookIssues } from '../lib/worldbook-issues.mjs'

const clone = value => value === undefined ? value : JSON.parse(JSON.stringify(value))

const entries = [
  { ref: 'entry:1', title: '人物甲', enabled: true, content: '人物甲的内容' },
  { ref: 'entry:2', title: '未解析条目', enabled: true, content: '还有一条内容' },
]

const parsed = {
  entities: [{ key: 'person:甲', entityType: 'person', name: '甲', aliases: [], note: '', sources: ['entry:1'], uncertain: false }],
  facts: [
    { id: 'fact_1', category: 'base', title: '甲基础信息', text: '甲是人类。', entityRefs: ['person:甲'], participants: [], sources: ['entry:1'], uncertain: false },
    { id: 'fact_2', category: 'fact', title: '同一身份', text: '短描述', entityRefs: ['person:甲'], participants: [], sources: ['entry:1'], uncertain: false },
    { id: 'fact_3', category: 'fact', title: '同一身份', text: '更完整的描述', entityRefs: ['person:甲'], participants: [], sources: ['entry:1'], uncertain: false },
    { id: 'fact_4', category: 'fact', title: '甲的经历', text: '甲离开了家乡。', entityRefs: ['person:甲'], participants: [], sources: ['entry:1'], uncertain: false },
  ],
  events: [
    { id: 'event_1', title: '同一事件', text: '短事件', occurredAt: '圣光历1461年', participants: [], sources: ['entry:1'], uncertain: false },
    { id: 'event_2', title: '同一事件', text: '更完整的事件', occurredAt: '圣光历1461年6月', participants: [], sources: ['entry:1'], uncertain: false },
  ],
  roleViews: [{ id: 'view_1', ownerRef: 'person:甲', about: '同一事件', awareness: '知道', targetKind: 'event', targetId: 'event_2', sources: ['entry:1'], uncertain: false }],
  latentSettings: [],
  presetNodes: [],
}

test('质量检查：找出漏解析条目、待归入人物档案的信息、重复组和未解析报告', () => {
  const report = { unresolved: [{ text: '坏候选', reason: '无来源', sources: ['entry:1'] }] }
  const quality = analyzeWorldbookQuality({ entries, parsed, rules: [], report })
  assert.deepEqual(quality.missingEntries.map(item => item.ref), ['entry:2'])
  assert.equal(quality.unresolved.length, 1)
  assert.deepEqual(quality.characterProfileFacts.map(item => item.id), ['fact_1', 'fact_2', 'fact_3'])
  // 同名但核心字段（正文、时间）不同，不算可自动合并的重复项。
  assert.equal(quality.duplicateGroups.facts.length, 0)
  assert.equal(quality.duplicateGroups.events.length, 0)
  assert.equal(quality.duplicateGroups.presets.length, 0)
})

test('事实分类合并：旧 base 与 fact 同名同内容归入同一重复组', () => {
  const legacy = {
    entities: [],
    facts: [
      { id: 'f1', category: 'base', title: '同一设定', text: '同一内容', entityRefs: [], participants: [], sources: ['entry:1'], uncertain: false },
      { id: 'f2', category: 'fact', title: '同一设定', text: '同一内容', entityRefs: [], participants: [], sources: ['entry:1'], uncertain: false },
    ],
    events: [],
    roleViews: [],
    latentSettings: [],
    presetNodes: [],
  }
  const quality = analyzeWorldbookQuality({ entries, parsed: legacy, rules: [], report: {} })
  assert.equal(quality.duplicateGroups.facts.length, 1)
  assert.deepEqual(quality.duplicateGroups.facts[0].items.map(item => item.id), ['f1', 'f2'])
})

test('人物档案重分类移动人物直接属性，人物经历仍保留为事实', () => {
  const result = reclassifyCharacterProfileFacts(parsed)
  assert.deepEqual(result.changed.map(item => item.id), ['fact_1', 'fact_2', 'fact_3'])
  assert.equal(result.parsed.facts.find(item => item.id === 'fact_1').category, 'profile')
  assert.equal(result.parsed.facts.find(item => item.id === 'fact_1').text, '甲是人类。')
  assert.equal(parsed.facts.find(item => item.id === 'fact_1').category, 'base')
  assert.equal(result.parsed.facts.find(item => item.id === 'fact_4').category, 'fact')
})

test('重复合并：同名但核心字段不一致时不合并', () => {
  const result = mergeDuplicateItems(parsed)
  assert.equal(result.merged.facts.length, 0)
  assert.equal(result.merged.events.length, 0)
  assert.equal(result.parsed.facts.filter(item => item.title === '同一身份').length, 2)
  assert.equal(result.parsed.events.length, 2)
  assert.equal(result.parsed.roleViews[0].targetId, 'event_2')
})

test('重复合并：核心字段一致的重复项合并并重映射角色视角目标', () => {
  const sameCore = {
    ...parsed,
    facts: parsed.facts.map(fact => fact.id === 'fact_3'
      ? { ...fact, text: '短描述', sources: ['entry:2'] }
      : fact),
    events: [
      { ...parsed.events[0], sources: ['entry:1'] },
      { ...parsed.events[0], id: 'event_2', sources: ['entry:2'] },
    ],
  }
  const result = mergeDuplicateItems(sameCore)
  assert.equal(result.merged.facts.length, 1)
  assert.equal(result.merged.events.length, 1)
  const keptFact = result.parsed.facts.find(item => item.id === 'fact_2')
  assert.deepEqual(keptFact.sources, ['entry:1', 'entry:2'])
  assert.equal(result.parsed.events.length, 1)
  assert.equal(result.parsed.roleViews[0].targetId, 'event_1')
})

test('报告由解析数组重新生成并保留未解析清单', () => {
  const report = buildReportFromParsed(parsed, [{ text: '保留我', reason: 'x', sources: [] }])
  assert.equal(report.counts.entities, 1)
  assert.equal(report.counts.facts, 4)
  assert.equal(report.unresolved.length, 1)
  assert.equal(report.conditionalUntriggered.length, 0)
})

test('补解析合并：实体按 key 合并，新条目重新编号且视角目标跟着改', () => {
  const target = { ...parsed, entities: [parsed.entities[0]], facts: [parsed.facts[0]], events: [], roleViews: [], latentSettings: [], presetNodes: [] }
  const incoming = {
    entities: [{ ...parsed.entities[0], aliases: ['新别名'], note: '补充说明', sources: ['entry:2'] }],
    facts: [{ id: 'fact_1', category: 'fact', title: '新增事实', text: '内容', entityRefs: ['person:甲'], participants: [], sources: ['entry:2'], uncertain: false }],
    events: [],
    roleViews: [],
    latentSettings: [],
    presetNodes: [],
  }
  const result = mergeParsedForMissing(target, incoming)
  assert.equal(result.added.entities, 1)
  assert.equal(result.parsed.entities.length, 1)
  assert.deepEqual(result.parsed.entities[0].aliases, ['新别名'])
  assert.equal(result.parsed.facts.length, 2)
  assert.equal(result.parsed.facts[1].id, 'fact_2')
})

test('多类型实体：同名跨类型合并类型与来源并改写引用，共享别名不合并实体', () => {
  const multi = {
    entities: [
      { key: 'place:荣国府', entityType: 'place', types: ['place'], name: '荣国府', aliases: ['荣府'], note: '地点说明', sources: ['entry:1'], uncertain: false },
      { key: 'organization:荣国府', entityType: 'organization', types: ['organization'], name: '荣国府', aliases: [], note: '组织说明', sources: ['entry:2'], uncertain: true },
      { key: 'organization:甲商会', entityType: 'organization', types: ['organization'], name: '甲商会', aliases: ['商会'], note: '', sources: ['entry:1'], uncertain: false },
      { key: 'organization:乙商会', entityType: 'organization', types: ['organization'], name: '乙商会', aliases: ['商会'], note: '', sources: ['entry:1'], uncertain: false },
    ],
    facts: [{ id: 'fact_1', category: 'fact', title: '荣国府归属', text: '归属甲商会。', entityRefs: ['organization:荣国府', 'organization:甲商会'], participants: [], sources: ['entry:1'], uncertain: false }],
    events: [{ id: 'event_1', title: '荣国府集会', text: '在荣国府集会。', placeRef: 'organization:荣国府', participants: [{ entityRef: 'organization:荣国府', role: '地点' }], sources: ['entry:1'], uncertain: false }],
    roleViews: [{ id: 'view_1', ownerRef: 'organization:荣国府', about: '荣国府归属', awareness: '知道', targetKind: 'fact', targetId: 'fact_1', sources: ['entry:1'], uncertain: false }],
    latentSettings: [], presetNodes: [],
  }
  const quality = analyzeWorldbookQuality({ entries: [], parsed: multi, rules: [], report: {} })
  assert.equal(quality.sameNameEntities.length, 1)
  assert.equal(quality.sameNameEntities[0].name, '荣国府')
  assert.equal(quality.sharedAliases.length, 1)
  assert.equal(quality.sharedAliases[0].alias, '商会')
  const result = mergeSameNameEntityTypes(multi)
  assert.equal(result.merged.length, 1)
  const merged = result.parsed.entities.find(entity => entity.name === '荣国府')
  assert.equal(result.parsed.entities.filter(entity => entity.name === '荣国府').length, 1)
  assert.deepEqual(merged.types, ['place', 'organization'])
  assert.equal(merged.key, 'place:荣国府')
  assert.deepEqual(merged.sources, ['entry:1', 'entry:2'])
  assert.deepEqual(result.parsed.facts[0].entityRefs, ['place:荣国府', 'organization:甲商会'])
  assert.equal(result.parsed.events[0].placeRef, 'place:荣国府')
  assert.equal(result.parsed.events[0].participants[0].entityRef, 'place:荣国府')
  assert.equal(result.parsed.roleViews[0].ownerRef, 'place:荣国府')
  assert.equal(result.parsed.entities.filter(entity => ['甲商会', '乙商会'].includes(entity.name)).length, 2)
})

test('补解析合并：同名实体并入新解析出的类型', () => {
  const target = {
    entities: [{ key: 'person:甲', entityType: 'person', types: ['person'], name: '甲', aliases: [], note: '', sources: ['entry:1'] }],
    facts: [], events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const incoming = {
    entities: [{ key: 'person:甲', entityType: 'person', types: ['person', 'organization'], name: '甲', aliases: [], note: '', sources: ['entry:2'] }],
    facts: [], events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const result = mergeParsedForMissing(target, incoming)
  assert.deepEqual(result.parsed.entities[0].types, ['person', 'organization'])
  assert.equal(result.parsed.entities[0].entityType, 'person')
  assert.deepEqual(result.parsed.entities[0].sources, ['entry:1', 'entry:2'])
})

test('质量检查：已记入未解析报告的条目不再列入漏解析', () => {
  const entries = [
    { ref: 'entry:1', title: '已解析', enabled: true, content: 'a' },
    { ref: 'entry:2', title: '模板失败', enabled: true, content: '<% broken' },
  ]
  const parsed = {
    entities: [{ key: 'person:甲', name: '甲', sources: ['entry:1'] }],
    facts: [], events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const report = { unresolved: [{ text: '模板静态解析失败', reason: '模板静态解析失败', sources: ['entry:2'] }] }
  const quality = analyzeWorldbookQuality({ entries, parsed, rules: [], report })
  assert.deepEqual(quality.missingEntries, [])
  assert.equal(quality.unresolved.length, 1)
})

test('条件变体组程序校验：空分支、缺条件、坏依赖、坏实体引用、空表与重复分支标识', () => {
  const testEntries = [
    { ref: 'entry:1', title: '模板', enabled: true, content: 'x' },
  ]
  const badParsed = {
    entities: [{ key: 'person:甲', entityType: 'person', name: '甲', sources: ['entry:1'] }],
    facts: [], events: [], roleViews: [], latentSettings: [], presetNodes: [],
    conditionGroups: [
      {
        id: 'condition_1', title: '问题组', sources: ['entry:1'],
        variables: [{ kind: 'state', path: '同伴' }, { kind: 'state' }],
        cases: [
          { id: 'case_1', conditions: [], text: '', entityRefs: ['person:不存在'] },
          { id: 'case_1', conditions: [{ op: 'if', condition: '' }, { op: 'loop' }, { op: 'if', condition: "getvar('stat_data.同伴')" }, { op: 'if', condition: "getvar('stat_data.未登记')" }], text: '有正文' },
        ],
        tables: [{ name: '空表', rows: [] }],
      },
      {
        id: 'condition_2', title: '', sources: ['entry:404'], variables: [],
        cases: [{ id: 'case_2', conditions: [{ op: 'if', condition: 'a' }], text: '正文' }],
        tables: [],
      },
    ],
  }
  const issues = analyzeConditionGroupIssues(badParsed, testEntries)
  const text = issues.map(item => item.issue).join('|')
  assert.match(text, /条件分支正文为空/)
  assert.match(text, /条件分支没有任何条件/)
  assert.match(text, /缺少条件表达式/)
  assert.match(text, /循环条件缺少循环头/)
  assert.match(text, /条件分支引用了不存在的实体/)
  assert.match(text, /变量依赖缺少 kind 或 path/)
  assert.match(text, /数据表「空表」没有行/)
  assert.match(text, /条件分支标识重复/)
  assert.match(text, /条件变体组的来源条目不存在/)
  assert.match(text, /条件变体组缺少标题/)
  assert.match(text, /条件引用了未登记的变量：未登记/)
  assert.equal(text.includes('未登记的变量：同伴'), false)
  assert.equal(badParsed.conditionGroups.length, 2)
  const quality = analyzeWorldbookQuality({ entries: testEntries, parsed: badParsed, rules: [], report: {} })
  assert.ok(quality.variableDependencies.some(item => item.kind === 'state' && item.path === '同伴' && item.groupCount === 1))
})

test('条件变体组修复：只允许改标题和存疑标记，不改分支与变量', () => {
  const source = {
    conditionGroups: [{
      id: 'condition_1', title: '旧标题', sources: ['entry:1'], uncertain: false,
      variables: [{ kind: 'state', path: '同伴' }],
      cases: [{ id: 'case_1', conditions: [{ op: 'if', condition: "getvar('stat_data.同伴')" }], text: '分支正文' }],
    }],
  }
  const result = updateConditionGroupFields(source, [{ id: 'condition_1', fields: { title: '新标题', uncertain: true } }])
  assert.equal(result.changed.length, 1)
  assert.equal(result.parsed.conditionGroups[0].title, '新标题')
  assert.equal(result.parsed.conditionGroups[0].uncertain, true)
  assert.deepEqual(result.parsed.conditionGroups[0].cases, source.conditionGroups[0].cases)
  assert.deepEqual(result.parsed.conditionGroups[0].variables, source.conditionGroups[0].variables)
  assert.throws(() => updateConditionGroupFields(source, [{ id: 'condition_1', fields: { cases: [] } }]), /不允许修改/)
})

test('手动合并重复记录：核心字段不一致时拒绝合并', () => {
  assert.throws(
    () => mergeDuplicateRecordGroup(parsed, 'event', ['event_1', 'event_2'], 'event_1'),
    /核心字段不一致/,
  )
  assert.equal(parsed.events.length, 2)
})

test('§52 质量检查：note 重复、时点档案、头衔别名与实体说明承载档案生成程序问题并可收敛', () => {
  const source = {
    entities: [{
      key: 'person:甲', entityType: 'person', types: ['person'], name: '甲',
      aliases: ['狂战士团长', '阿甲'], note: '铁匠；铁匠。；团里的铁匠是甲', sources: ['entry:1'], uncertain: false,
    }],
    facts: [
      { id: 'fact_1', category: 'profile', title: '年龄', text: '当前 55 岁。', entityRefs: ['person:甲'], participants: [], sources: ['entry:1'], uncertain: true },
      { id: 'fact_2', category: 'profile', title: '身份', text: '团里的铁匠', entityRefs: ['person:甲'], participants: [], sources: ['entry:1'], uncertain: false },
    ],
    events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const quality = analyzeWorldbookQuality({ entries, parsed: source, rules: [], report: {} })
  assert.deepEqual(quality.duplicateEntityNotes.map(item => item.key), ['person:甲'])
  assert.deepEqual(quality.timeBoundProfiles.map(item => item.id), ['fact_1'])
  assert.deepEqual(quality.titleAliases.map(item => [item.key, item.aliases]), [['person:甲', ['狂战士团长']]])
  assert.equal(quality.entityNoteProfiles.length, 1)
  assert.equal(quality.entityNoteProfiles[0].key, 'person:甲')
  const issues = buildWorldbookIssues({ parsed: source, quality })
  const ids = issues.map(issue => issue.id)
  for (const prefix of ['program:duplicate_note:', 'program:time_bound:', 'program:alias_title:', 'program:entity_note_profile:']) {
    assert.ok(ids.some(id => id.startsWith(prefix)), prefix)
  }
  const aliasIssue = issues.find(issue => issue.kind === 'alias_title')
  assert.deepEqual(aliasIssue.actions, ['edit'])
  assert.deepEqual(aliasIssue.targets.map(item => [item.kind, item.id, item.editable]), [['entity', 'person:甲', true]])
  const noteIssue = issues.find(issue => issue.kind === 'entity_note_profile')
  assert.ok(noteIssue.targets.some(item => item.kind === 'entity' && item.id === 'person:甲'))
  assert.ok(noteIssue.targets.some(item => item.kind === 'fact' && item.id === 'fact_2'))
  // shared_alias 不再因头衔型别名误报。
  const shared = {
    entities: [
      { key: 'person:甲', entityType: 'person', types: ['person'], name: '甲', aliases: ['团长'], note: '', sources: ['entry:1'], uncertain: false },
      { key: 'person:乙', entityType: 'person', types: ['person'], name: '乙', aliases: ['团长'], note: '', sources: ['entry:1'], uncertain: false },
    ],
    facts: [], events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  assert.equal(analyzeWorldbookQuality({ entries, parsed: shared, rules: [], report: {} }).sharedAliases.length, 0)
  // 修复后四类问题都从复核中消失。
  const fixed = clone(source)
  fixed.entities[0].aliases = ['阿甲']
  fixed.entities[0].note = '村中铁匠'
  fixed.facts[0].text = '基准：圣光历1497年1月，当时 55 岁。'
  const fixedIssues = buildWorldbookIssues({ parsed: fixed, quality: analyzeWorldbookQuality({ entries, parsed: fixed, rules: [], report: {} }) })
  for (const kind of ['duplicate_entity_note', 'profile_time_bound', 'alias_title', 'entity_note_profile']) {
    assert.equal(fixedIssues.some(issue => issue.kind === kind), false, kind)
  }
})

test('§51 引用质量检查：缺失引用与条件组引用环生成程序问题，合并重复记录重映射引用', () => {
  const base = {
    entities: [],
    facts: [
      {
        id: 'fact_1', category: 'fact', title: '同一事实', text: '同一内容', entityRefs: [], participants: [],
        sources: ['entry:1'], uncertain: false,
        refs: [{ kind: 'conditionGroup', id: 'condition_1' }, { kind: 'fact', id: 'fact_9' }],
      },
      {
        id: 'fact_2', category: 'fact', title: '同一事实', text: '同一内容', entityRefs: [], participants: [],
        sources: ['entry:1'], uncertain: false,
        refs: [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' }],
      },
      {
        id: 'fact_3', category: 'fact', title: '引用方', text: '指向 fact_2', entityRefs: [], participants: [],
        sources: ['entry:1'], uncertain: false,
        refs: [{ kind: 'fact', id: 'fact_2' }],
      },
    ],
    events: [], roleViews: [], latentSettings: [], presetNodes: [],
    conditionGroups: [
      {
        id: 'condition_1', title: '甲组', sources: ['entry:1'], variables: [], activation: {}, dynamic: [], uncertain: false,
        refs: [{ kind: 'conditionGroup', id: 'condition_2' }],
        cases: [{ id: 'case_1', order: 1, conditions: [{ op: 'if', condition: 'true' }], text: '分支', entityRefs: [], uncertain: false }],
        tables: [],
      },
      {
        id: 'condition_2', title: '乙组', sources: ['entry:1'], variables: [], activation: {}, dynamic: [], uncertain: false,
        refs: [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' }],
        cases: [], tables: [],
      },
    ],
  }
  const quality = analyzeWorldbookQuality({ entries, parsed: base, rules: [], report: {} })
  assert.equal(quality.refIssues.brokenRefs.length, 1)
  assert.equal(quality.refIssues.brokenRefs[0].refKey, 'fact|fact_9')
  assert.equal(quality.refIssues.brokenRefs[0].ownerKind, 'fact')
  assert.deepEqual(quality.refIssues.refCycles.map(cycle => [...cycle].sort()), [['condition_1', 'condition_2']])
  const issues = buildWorldbookIssues({ parsed: base, quality })
  const brokenIssue = issues.find(issue => issue.kind === 'broken_ref')
  assert.deepEqual(brokenIssue.targets.map(item => [item.kind, item.id, item.editable]), [['fact', 'fact_1', true]])
  const cycleIssue = issues.find(issue => issue.kind === 'ref_cycle')
  assert.deepEqual(cycleIssue.targets.map(item => item.id).sort(), ['condition_1', 'condition_2'])
  // 合并重复事实：保留 fact_1（refs 取并集），指向 fact_2 的引用改写到 fact_1。
  const merged = mergeDuplicateRecordGroup(base, 'fact', ['fact_1', 'fact_2'], 'fact_1')
  const keeper = merged.parsed.facts.find(item => item.id === 'fact_1')
  assert.deepEqual(keeper.refs, [
    { kind: 'conditionGroup', id: 'condition_1' },
    { kind: 'fact', id: 'fact_9' },
    { kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' },
  ])
  assert.deepEqual(merged.parsed.facts.find(item => item.id === 'fact_3').refs, [{ kind: 'fact', id: 'fact_1' }])
  assert.equal(merged.parsed.facts.some(item => item.id === 'fact_2'), false)
  // 条件组互引也支持合并重映射（这里验证自动合并重复事实时的引用改写）。
  const auto = mergeDuplicateItems(base)
  assert.equal(auto.parsed.facts.some(item => item.id === 'fact_2'), false)
  assert.deepEqual(auto.parsed.facts.find(item => item.id === 'fact_3').refs, [{ kind: 'fact', id: 'fact_1' }])
  assert.deepEqual(auto.parsed.facts.find(item => item.id === 'fact_1').refs, [
    { kind: 'conditionGroup', id: 'condition_1' },
    { kind: 'fact', id: 'fact_9' },
    { kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' },
  ])
})

test('§52 实体合并过滤头衔型别名：并入与同名跨类型合并只保留指代别名', () => {
  const source = {
    entities: [
      { key: 'person:甲', entityType: 'person', types: ['person'], name: '甲', aliases: ['阿甲'], note: '铁匠；住在村口', sources: ['entry:1'], uncertain: false },
      { key: 'person:甲二', entityType: 'person', types: ['person'], name: '甲二', aliases: ['团长', '小甲'], note: '住在村口', sources: ['entry:1'], uncertain: false },
      {
        key: 'person:同名', entityType: 'person', types: ['person'], name: '老甲',
        aliases: ['甲老'], note: '守夜人；守夜人。', sources: ['entry:1'], uncertain: false,
      },
    ],
    facts: [
      {
        id: 'fact_1', category: 'fact', title: '旧事', text: '旧内容', entityRefs: ['person:同名'],
        relationType: '', participants: [], validFrom: '', validTo: '', note: '', sources: ['entry:1'],
        uncertain: false, refs: [{ kind: 'fact', id: 'fact_9' }],
      },
      {
        id: 'fact_2', category: 'fact', title: '另一条', text: '旧内容', entityRefs: ['person:同名'],
        relationType: '', participants: [], validFrom: '', validTo: '', note: '', sources: ['entry:1'],
        uncertain: false, refs: [{ kind: 'fact', id: 'fact_8' }],
      },
    ],
    events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const mergedEntities = mergeEntitiesByKeys(source, ['person:甲', 'person:甲二'], 'person:甲')
  const entity = mergedEntities.parsed.entities.find(item => item.key === 'person:甲')
  assert.deepEqual(entity.aliases, ['阿甲', '甲二', '小甲'])
  // 保留实体自身原有别名不回改；并入实体的头衔型别名被过滤。
  const sameNameSrc = clone(source)
  sameNameSrc.entities.push({
    key: 'organization:老甲', entityType: 'organization', types: ['organization'], name: '老甲', aliases: ['族长'],
    note: '', sources: ['entry:1'], uncertain: false,
  })
  const mergedTypes = mergeSameNameEntityTypes(sameNameSrc)
  const mergedEntity = mergedTypes.parsed.entities.find(item => item.name === '老甲')
  assert.ok(mergedEntity)
  assert.equal(mergedEntity.aliases.includes('甲老'), true)
  assert.equal(mergedEntity.aliases.includes('族长'), false)
  // 补解析合并实体：并入头衔别名过滤，note 归一化去重。
  const target = {
    entities: [{
      key: 'person:丙', entityType: 'person', types: ['person'], name: '丙', aliases: ['阿丙'], note: '铁匠；村中铁匠',
      sources: ['entry:1'], uncertain: false,
    }],
    facts: [], events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const incoming = {
    entities: [
      { key: 'person:丙', entityType: 'person', types: ['person'], name: '丙', aliases: ['铁匠团长', '丙哥'], note: '铁匠；村中铁匠', sources: ['entry:2'], uncertain: false },
      {
        key: 'place:村', entityType: 'place', types: ['place'], name: '村', aliases: [], note: '', sources: ['entry:2'], uncertain: false,
      },
    ],
    facts: [{
      id: 'fact_1', category: 'fact', title: '事', text: '内容', entityRefs: ['person:丙'],
      relationType: '', participants: [], validFrom: '', validTo: '', note: '', sources: ['entry:2'],
      uncertain: false, refs: [{ kind: 'fact', id: 'fact_9' }],
    }],
    events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const combined = mergeParsedForMissing(target, incoming)
  const merged = combined.parsed.entities.find(item => item.key === 'person:丙')
  assert.deepEqual(merged.aliases, ['阿丙', '丙哥'])
  assert.match(merged.note, /铁匠/)
  assert.equal(merged.note.split('；').length, merged.note.split('；').filter((text, index, list) => list.indexOf(text) === index).length)
})
