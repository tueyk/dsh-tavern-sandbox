import test from 'node:test'
import assert from 'node:assert/strict'
import {
  analyzeWorldbookQuality,
  buildReportFromParsed,
  mergeDuplicateItems,
  mergeParsedForMissing,
  reclassifyCharacterProfileFacts,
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
  assert.equal(quality.duplicateGroups.facts.length, 1)
  assert.equal(quality.duplicateGroups.events.length, 1)
  assert.equal(quality.duplicateGroups.presets.length, 0)
})

test('人物档案重分类移动人物直接属性，人物经历仍保留为事实', () => {
  const result = reclassifyCharacterProfileFacts(parsed)
  assert.deepEqual(result.changed.map(item => item.id), ['fact_1', 'fact_2', 'fact_3'])
  assert.equal(result.parsed.facts.find(item => item.id === 'fact_1').category, 'profile')
  assert.equal(result.parsed.facts.find(item => item.id === 'fact_1').text, '甲是人类。')
  assert.equal(parsed.facts.find(item => item.id === 'fact_1').category, 'base')
  assert.equal(result.parsed.facts.find(item => item.id === 'fact_4').category, 'fact')
})

test('重复合并：保留更完整正文、更明确事件时间并重映射角色视角目标', () => {
  const result = mergeDuplicateItems(parsed)
  assert.equal(result.merged.facts.length, 1)
  assert.equal(result.merged.events.length, 1)
  assert.equal(result.parsed.facts.filter(item => item.title === '同一身份').length, 1)
  assert.equal(result.parsed.facts.find(item => item.title === '同一身份').text, '更完整的描述')
  const event = result.parsed.events.find(item => item.title === '同一事件')
  assert.equal(event.occurredAt, '圣光历1461年6月')
  assert.equal(result.parsed.roleViews[0].targetId, event.id)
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
