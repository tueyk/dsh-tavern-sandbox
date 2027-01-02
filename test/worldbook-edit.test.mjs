import test from 'node:test'
import assert from 'node:assert/strict'
import { applyWorldbookEditOperations } from '../lib/worldbook-edit.mjs'
import { buildWorldbookIssues } from '../lib/worldbook-issues.mjs'
import {
  addWorldbookVersion,
  compactWorldbooks,
  createEmptyWorldbooks,
  normalizeBookEntries,
  normalizeFactCategory,
  normalizeWorldbooks,
  sourceKeyOf,
} from '../lib/worldbook.mjs'
import { buildReportFromParsed } from '../lib/worldbook-quality.mjs'
import { buildWorldbookAgentBatchPayload, chunkWorldbookAgentIssues, WORLDBOOK_AGENT_REPAIR_SYSTEM_PROMPT } from '../lib/worldbook-agent.mjs'

const clone = value => JSON.parse(JSON.stringify(value))

function baseParsed() {
  return {
    entities: [
      { key: 'person:甲', entityType: 'person', types: ['person'], name: '甲', aliases: ['阿甲'], note: '', sources: ['entry:0'], uncertain: false },
      { key: 'place:城', entityType: 'place', types: ['place'], name: '城', aliases: [], note: '', sources: ['entry:0'], uncertain: false },
    ],
    facts: [
      {
        id: 'fact_1', category: 'fact', title: '旧事实', text: '旧内容', entityRefs: ['person:甲'],
        relationType: '', participants: [], validFrom: '', validTo: '', note: '', sources: ['entry:0'],
        uncertain: false, evidence: [{ source: 'entry:0', quote: '旧内容', verified: true }], evidenceStatus: 'verified',
      },
    ],
    events: [],
    roleViews: [
      { id: 'view_1', ownerRef: 'person:甲', about: '旧事实', awareness: '知道', targetKind: 'fact', targetId: 'fact_1', sources: ['entry:0'], uncertain: false },
    ],
    latentSettings: [],
    presetNodes: [],
    conditionGroups: [
      {
        id: 'condition_1', title: '旧条件组', sources: ['entry:0'], variables: [{ kind: 'state', path: '同伴' }],
        activation: {}, dynamic: [], uncertain: false,
        cases: [{ id: 'case_1', order: 1, conditions: [{ op: 'if', condition: 'true' }], text: '旧分支', entityRefs: ['person:甲'], uncertain: false }],
        tables: [],
      },
    ],
    entryClassifications: [],
  }
}

function baseRules() {
  return [{ id: 'rule:entry:entry:0', title: '旧规则', kind: 'entry', text: '旧规则正文', trigger: '', sources: ['entry:0'] }]
}

test('通用编辑：多操作合并、证据重算、新增删除与报告改版', () => {
  const parsed = baseParsed()
  const rules = baseRules()
  const entries = [
    { ref: 'entry:0', content: '新内容 人物甲 村口。', title: '条目' },
  ]
  const result = applyWorldbookEditOperations({
    parsed,
    rules,
    entries,
    operations: [
      {
        op: 'update', kind: 'fact', id: 'fact_1',
        data: { title: '新事实', text: '新内容', entityRefs: ['person:甲', 'place:城'], participants: [{ entityRef: 'person:甲', role: '持有者' }] },
      },
      {
        op: 'add', kind: 'entity',
        data: { entityType: 'person', types: ['person', 'organization'], name: '乙', aliases: ['阿乙'], note: '', sources: [] },
      },
      {
        op: 'add', kind: 'fact',
        data: {
          category: 'fact', title: '新事实二', text: '新内容二', entityRefs: ['person:甲', 'person:乙'],
          sources: ['entry:0'], evidence: [{ source: 'entry:0', quote: '不存在' }],
        },
      },
      { op: 'update', kind: 'roleView', id: 'view_1', data: { about: '新事实', targetKind: 'fact', targetId: 'fact_1', attitude: '相信', note: '已核对' } },
      { op: 'update', kind: 'conditionGroup', id: 'condition_1', data: { title: '新条件组', uncertain: true, cases: [{ id: 'case_1', text: '新分支' }] } },
      { op: 'update', kind: 'rule', id: 'rule:entry:entry:0', data: { title: '新规则', note: '保留备注' } },
      { op: 'add', kind: 'rule', data: { title: '人工规则', text: '人工规则正文', kind: 'runtime', sources: [] } },
    ],
  })
  assert.ok(result.changed.some(item => item.kind === 'entity' && item.op === 'add'))
  assert.ok(result.changed.some(item => item.kind === 'rule' && item.op === 'add'))
  const fact = result.parsed.facts.find(item => item.id === 'fact_1')
  assert.equal(fact.title, '新事实')
  assert.deepEqual(fact.entityRefs, ['person:甲', 'place:城'])
  assert.equal(fact.evidenceStatus, 'unverified')
  const addedEntity = result.parsed.entities.find(item => item.name === '乙')
  assert.deepEqual(addedEntity.types, ['person', 'organization'])
  assert.equal(addedEntity.manual, true)
  assert.equal(result.parsed.roleViews[0].attitude, '相信')
  assert.equal(result.parsed.roleViews[0].note, '已核对')
  assert.equal(result.parsed.conditionGroups[0].title, '新条件组')
  assert.equal(result.parsed.conditionGroups[0].uncertain, true)
  assert.equal(result.parsed.conditionGroups[0].cases[0].text, '新分支')
  assert.equal(result.parsed.conditionGroups[0].cases[0].conditions[0].condition, 'true')
  assert.equal(result.rules[0].note, '保留备注')
  assert.equal(result.rules[1].manual, true)
  assert.equal(parsed.entities.length, 2)
  assert.equal(parsed.facts[0].title, '旧事实')
})

test('通用编辑：删除引用中的实体被拒绝，条件组越界字段被拒绝', () => {
  const parsed = baseParsed()
  assert.throws(
    () => applyWorldbookEditOperations({ parsed, rules: baseRules(), entries: [{ ref: 'entry:0', content: '旧内容' }], operations: [{ op: 'delete', kind: 'entity', id: 'person:甲' }] }),
    /引用的实体不存在|地点不是|不存在/,
  )
  assert.throws(
    () => applyWorldbookEditOperations({
      parsed, rules: baseRules(), entries: [{ ref: 'entry:0', content: '旧内容' }],
      operations: [{ op: 'update', kind: 'conditionGroup', id: 'condition_1', data: { cases: [{ id: 'case_1', text: '改名' }], variables: [] } }],
    }),
    /暂只允许修改标题、存疑标记、分支正文和引用/,
  )
  assert.throws(
    () => applyWorldbookEditOperations({ parsed, rules: baseRules(), entries: [{ ref: 'entry:0', content: '旧内容' }], operations: [] }),
    /没有可保存的编辑内容/,
  )
})

test('问题工作台：统一程序与模型问题，并带上处置状态', () => {
  const parsed = baseParsed()
  const quality = {
    missingEntries: [{ ref: 'entry:1', title: '缺失条目', chars: 10 }],
    unresolved: [{ text: '某候选', reason: '缺少来源', sources: ['entry:0'] }],
    characterProfileFacts: [{ id: 'fact_1', title: '旧事实', text: '旧内容', entityRefs: ['person:甲'], sources: ['entry:0'] }],
    duplicateGroups: { facts: [{ kind: 'fact', title: '重复事实', count: 2, items: [{ id: 'fact_1' }, { id: 'fact_2' }] }], events: [], presets: [] },
    sameNameEntities: [], sharedAliases: [], conditionGroupIssues: [], roleViewLinks: [],
  }
  const modelCheck = {
    findings: [{
      category: 'contradiction', title: '事实矛盾', description: '两处说法不同', evidence: '旧内容', severity: 'high',
      relatedEntityKeys: ['person:甲'], relatedFactIds: ['fact_1'], relatedEventIds: ['event_1'], suggestedAction: 'update_fact',
    }],
  }
  const issues = buildWorldbookIssues({ parsed, quality, modelCheck, reviews: {} })
  const model = issues.find(item => item.source === 'model')
  assert.ok(model)
  assert.deepEqual(model.targets.map(item => `${item.kind}:${item.id}`), ['entity:person:甲', 'fact:fact_1', 'event:event_1'])
  assert.equal(model.disposition.status, 'open')
  const profile = issues.find(item => item.category === 'profile_candidate')
  assert.ok(profile)
  assert.equal(profile.targets[0].editable, true)
  const reviewed = buildWorldbookIssues({
    parsed, quality, modelCheck,
    reviews: { [profile.id]: { status: 'ignored', note: '不是人物档案', updatedAt: '2027-01-01T00:00:00.000Z' } },
  })
  assert.equal(reviewed.find(item => item.id === profile.id).disposition.status, 'ignored')
  assert.equal(reviewed.find(item => item.id === profile.id).disposition.note, '不是人物档案')
  const linkedUnresolved = buildWorldbookIssues({
    parsed,
    quality: {
      unresolved: [{ text: 'place:城 与 person:甲 的别名需要核对', reason: '别名重叠', sources: ['entry:0'] }],
    },
  }).find(item => item.category === 'unresolved')
  assert.ok(linkedUnresolved)
  assert.ok(linkedUnresolved.targets.some(item => item.kind === 'entity' && item.id === 'place:城' && item.editable))
  assert.ok(linkedUnresolved.actions.includes('edit'))
})

test('世界书存储保留问题处置元数据与规则备注，紧凑和恢复后仍在', () => {
  const source = { kind: 'standalone', path: 'books/test.json' }
  const book = {
    name: '书', source, revision: 'r1', globalEnabled: false,
    entries: normalizeBookEntries([{
      uid: 'entry:0', ref: 'entry:0', title: '条目', comment: '条目', enabled: true,
      content: '正文', primaryKeys: [], secondaryKeys: [], order: 100,
      position: 'before_char', depth: 4, role: 'system', source, revision: 'r1',
    }]),
  }
  const parsed = baseParsed()
  const rules = [{ ...baseRules()[0], note: '人工备注', manual: true }]
  const worldbooks = createEmptyWorldbooks()
  const added = addWorldbookVersion(worldbooks, {
    source, name: '书', book, parsed, report: buildReportFromParsed(parsed, []), rules, at: '2027-01-01T00:00:00.000Z',
  })
  added.version.reviews = { 'program:profile:fact_1': { status: 'ignored', note: '不是人物档案', updatedAt: '2027-01-01T00:01:00.000Z' } }
  const compact = compactWorldbooks(worldbooks)
  const key = sourceKeyOf(source)
  assert.equal(compact.baselines[key].versions[0].reviews['program:profile:fact_1'].status, 'ignored')
  const restored = normalizeWorldbooks(compact, { strict: true })
  const version = restored.baselines[key].versions[0]
  assert.equal(version.reviews['program:profile:fact_1'].note, '不是人物档案')
  assert.equal(version.rules[0].note, '人工备注')
  assert.equal(version.rules[0].manual, true)
})

test('事实分类合并：base 兼容为 fact，新版本迁移而旧版本保持原样', () => {
  assert.equal(normalizeFactCategory('base'), 'fact')
  assert.equal(normalizeFactCategory('世界基础设定'), 'fact')
  const source = { kind: 'standalone', path: 'books/test.json' }
  const book = {
    name: '书', source, revision: 'r1', globalEnabled: false,
    entries: normalizeBookEntries([{
      uid: 'entry:0', ref: 'entry:0', title: '条目', comment: '条目', enabled: true,
      content: '正文', primaryKeys: [], secondaryKeys: [], order: 100,
      position: 'before_char', depth: 4, role: 'system', source, revision: 'r1',
    }]),
  }
  const firstParsed = baseParsed()
  const worldbooks = createEmptyWorldbooks()
  const first = addWorldbookVersion(worldbooks, {
    source, name: '书', book, parsed: firstParsed, report: buildReportFromParsed(firstParsed, []), rules: baseRules(), at: '2027-01-01T00:00:00.000Z',
  })
  // 模拟旧版本中已经保存的 base 分类。
  first.version.parsed.facts[0].category = 'base'
  const nextParsed = baseParsed()
  nextParsed.facts[0].category = 'base'
  const second = addWorldbookVersion(worldbooks, {
    source, name: '书', book, parsed: nextParsed, report: buildReportFromParsed(nextParsed, []), rules: baseRules(), at: '2027-01-01T00:01:00.000Z',
  })
  assert.equal(second.version.rev, 2)
  assert.equal(first.version.parsed.facts[0].category, 'base')
  assert.equal(second.version.parsed.facts[0].category, 'fact')
  assert.equal(nextParsed.facts[0].category, 'base')
})

test('检查并修复 Agent：按来源聚合批次并带来源原文、目标记录与引用实体', () => {
  const parsed = baseParsed()
  const entries = [
    { ref: 'entry:0', title: '条目', content: '旧内容，人物甲在城边。' },
    { ref: 'entry:9', title: '第二条', content: '另一段来源原文。' },
  ]
  const issues = [
    { id: 'issue:1', source: 'program', category: 'unresolved', title: '未解析一', description: '', evidence: 'entry:0', targets: [], actions: [], disposition: { status: 'open' } },
    { id: 'issue:2', source: 'program', category: 'profile_candidate', title: '档案候选', description: '', evidence: 'entry:0', targets: [{ kind: 'fact', id: 'fact_1', label: '旧事实' }], actions: ['edit'], disposition: { status: 'open' } },
    { id: 'issue:3', source: 'program', category: 'unresolved', title: '未解析二', description: '', evidence: 'entry:9', targets: [], actions: [], disposition: { status: 'open' } },
  ]
  const batches = chunkWorldbookAgentIssues(issues, parsed, entries, { maxIssues: 2, maxEntryChars: 4000 })
  assert.deepEqual(batches.map(batch => batch.map(issue => issue.id)), [['issue:1', 'issue:2'], ['issue:3']])
  const payload = buildWorldbookAgentBatchPayload({
    parsed, rules: baseRules(), issues: batches[0], entries, batchIndex: 0, batchCount: batches.length,
  })
  assert.equal(payload.issues.length, 2)
  assert.ok(payload.issues.some(issue => issue.id === 'issue:1' && issue.sources.includes('entry:0')))
  assert.ok(payload.context.entries.some(entry => entry.ref === 'entry:0' && entry.content.includes('旧内容')))
  assert.ok(payload.context.facts.some(fact => fact.id === 'fact_1'))
  assert.ok([...(payload.context.entities || []), ...(payload.context.referencedEntities || [])]
    .some(entity => entity.key === 'person:甲'))
})

test('§51 引用型人物档案：纯引用正文可空，非法引用与不存在的目标被拒绝', () => {
  const parsed = baseParsed()
  const entries = [{ ref: 'entry:0', content: '旧内容' }]
  const added = applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{
      op: 'add', kind: 'fact',
      data: {
        category: 'profile', title: '年龄分支', text: '', entityRefs: ['person:甲'],
        refs: [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' }],
      },
    }],
  })
  const addedFact = added.parsed.facts.find(item => item.title === '年龄分支')
  assert.equal(addedFact.text, '')
  assert.deepEqual(addedFact.refs, [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' }])
  assert.equal(addedFact.manual, true)
  // 非引用型事实仍必须填写内容；引用型也不能缺标题。
  assert.throws(() => applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{ op: 'add', kind: 'fact', data: { category: 'profile', title: '空档案', text: '', entityRefs: ['person:甲'] } }],
  }), /事实标题和内容不能为空/)
  assert.throws(() => applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{ op: 'add', kind: 'fact', data: { category: 'profile', title: '', text: '', entityRefs: ['person:甲'], refs: [{ kind: 'conditionGroup', id: 'condition_1' }] } }],
  }), /事实标题不能为空/)
  // 非法引用类型与缺失定位字段被拒绝。
  assert.throws(() => applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { refs: [{ kind: 'entity', id: 'person:甲' }] } }],
  }), /引用无效：不支持的引用类型/)
  assert.throws(() => applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { refs: [{ kind: 'conditionCase', groupId: 'condition_1' }] } }],
  }), /引用无效：条件分支引用需要 groupId 与 caseId/)
  // 目标不存在（分支不属于该组）被拒绝。
  assert.throws(() => applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { refs: [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_9' }] } }],
  }), /引用的目标不存在/)
  assert.throws(() => applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{ op: 'update', kind: 'fact', id: 'fact_1', data: { refs: [{ kind: 'fact', id: 'fact_9' }] } }],
  }), /引用的目标不存在/)
})

test('§51 条件组引用与删除保护：可改 refs、清空即删字段、仍被引用的事实不能删', () => {
  const parsed = baseParsed()
  parsed.facts.push({
    id: 'fact_2', category: 'fact', title: '被引事实', text: '内容', entityRefs: ['person:甲'],
    relationType: '', participants: [], validFrom: '', validTo: '', note: '', sources: ['entry:0'], uncertain: false,
  })
  const entries = [{ ref: 'entry:0', content: '旧内容' }]
  const withRefs = applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{ op: 'update', kind: 'conditionGroup', id: 'condition_1', data: { refs: [{ kind: 'fact', id: 'fact_2' }] } }],
  })
  assert.deepEqual(withRefs.parsed.conditionGroups[0].refs, [{ kind: 'fact', id: 'fact_2' }])
  // 事实仍被条件组引用时删除事实被拒绝。
  assert.throws(() => applyWorldbookEditOperations({
    parsed: withRefs.parsed, rules: baseRules(), entries,
    operations: [{ op: 'delete', kind: 'fact', id: 'fact_2' }],
  }), /条件组「旧条件组」引用的目标不存在/)
  // 条件组也可引用条件分支。
  const caseRef = applyWorldbookEditOperations({
    parsed: withRefs.parsed, rules: baseRules(), entries,
    operations: [{
      op: 'update', kind: 'conditionGroup', id: 'condition_1',
      data: { refs: [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' }] },
    }],
  })
  assert.deepEqual(caseRef.parsed.conditionGroups[0].refs, [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' }])
  // 清空引用后字段移除，事实可删。
  const cleared = applyWorldbookEditOperations({
    parsed: caseRef.parsed, rules: baseRules(), entries,
    operations: [{ op: 'update', kind: 'conditionGroup', id: 'condition_1', data: { refs: [] } }],
  })
  assert.equal('refs' in cleared.parsed.conditionGroups[0], false)
  const removed = applyWorldbookEditOperations({
    parsed: cleared.parsed, rules: baseRules(), entries,
    operations: [{ op: 'delete', kind: 'fact', id: 'fact_2' }],
  })
  assert.equal(removed.parsed.facts.some(item => item.id === 'fact_2'), false)
  // 条件组仍拒绝越界字段。
  assert.throws(() => applyWorldbookEditOperations({
    parsed, rules: baseRules(), entries,
    operations: [{ op: 'update', kind: 'conditionGroup', id: 'condition_1', data: { variables: [] } }],
  }), /暂只允许修改标题、存疑标记、分支正文和引用/)
})

test('§51/§52 Agent：上下文带 refs，提示包含新问题口径与引用编辑说明', () => {
  const parsed = baseParsed()
  parsed.facts[0].refs = [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' }]
  parsed.conditionGroups[0].refs = [{ kind: 'fact', id: 'fact_1' }]
  const issues = [{
    id: 'issue:1', source: 'program', category: 'broken_ref', title: '引用问题', description: '', evidence: '',
    targets: [{ kind: 'fact', id: 'fact_1', label: '旧事实' }, { kind: 'conditionGroup', id: 'condition_1', label: '旧条件组' }],
    actions: ['edit'], disposition: { status: 'open' },
  }]
  const payload = buildWorldbookAgentBatchPayload({
    parsed, rules: baseRules(), issues, entries: [{ ref: 'entry:0', content: '旧内容' }],
  })
  assert.deepEqual(payload.context.facts[0].refs, [{ kind: 'conditionCase', groupId: 'condition_1', caseId: 'case_1' }])
  assert.deepEqual(payload.context.conditionGroups[0].refs, [{ kind: 'fact', id: 'fact_1' }])
  for (const label of ['alias_title', 'entity_note_profile', 'duplicate_entity_note', 'profile_time_bound', 'broken_ref', 'ref_cycle']) {
    assert.match(WORLDBOOK_AGENT_REPAIR_SYSTEM_PROMPT, new RegExp(label))
  }
  assert.match(WORLDBOOK_AGENT_REPAIR_SYSTEM_PROMPT, /改 entity\.aliases/)
  assert.match(WORLDBOOK_AGENT_REPAIR_SYSTEM_PROMPT, /改 entity\.note/)
  assert.match(WORLDBOOK_AGENT_REPAIR_SYSTEM_PROMPT, /profile 事实若只指向条件分支/)
  assert.match(WORLDBOOK_AGENT_REPAIR_SYSTEM_PROMPT, /"refs":\[\]/)
})
