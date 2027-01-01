import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeConditionGroupIssues,
  analyzeWorldbookQuality,
  buildReportFromParsed,
  mergeDuplicateItems,
  mergeDuplicateRecordGroup,
  mergeParsedForMissing,
  mergeSameNameEntityTypes,
  reclassifyCharacterProfileFacts,
  updateConditionGroupFields,
} from '../lib/worldbook-quality.mjs'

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
