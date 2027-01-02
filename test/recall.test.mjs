import test from 'node:test'
import assert from 'node:assert/strict'
import { addRecord, createEmptyStore, editRecord, restoreRecord, retireRecord } from '../lib/store.mjs'
import { buildQueryText, computeRecall } from '../lib/recall.mjs'

const AT = '2026-12-29T01:00:00.000Z'

function baseStore() {
  const state = createEmptyStore()
  addRecord(state, 'entity', { entityType: 'place', name: '霜降城', aliases: ['北城'] }, AT, 'ent_city')
  addRecord(state, 'entity', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, AT, 'ent_ailin')
  addRecord(state, 'entity', { entityType: 'person', name: '城主', aliases: [] }, AT, 'ent_lord')
  addRecord(state, 'entity', { entityType: 'organization', name: '守夜会', aliases: [] }, AT, 'ent_guild')
  addRecord(state, 'fact', { category: 'fact', title: '霜降城北门', text: '戌时后关闭', entityRefs: ['ent_city'] }, AT, 'fact_city')
  addRecord(state, 'fact', { category: 'base', title: '魔力来源', text: '来自古神遗骸', entityRefs: [] }, AT, 'fact_base')
  addRecord(state, 'fact', { category: 'fact', title: '城主底线', text: '不放弃霜降城', entityRefs: ['ent_lord'] }, AT, 'fact_lord')
  addRecord(state, 'fact', {
    category: 'relation', title: '创办人', text: '守夜会由艾琳和城主创办', relationType: '创办人',
    participants: [{ entityId: 'ent_guild', role: '组织' }, { entityId: 'ent_ailin', role: '创办人' }, { entityId: 'ent_lord', role: '创办人' }],
  }, AT, 'fact_founders')
  addRecord(state, 'profileVariable', { ownerId: 'ent_ailin', category: '倾向', text: '开锁前先敲门' }, AT, 'pv_ailin')
  addRecord(state, 'profileVariable', { ownerId: 'ent_lord', category: '底线', text: '不放弃霜降城' }, AT, 'pv_lord')
  addRecord(state, 'event', { title: '守夜会集会', text: '众人在北门集合', placeId: 'ent_city', participants: [{ entityId: 'ent_ailin', role: '主体' }] }, AT, 'evt_meet')
  addRecord(state, 'roleView', { ownerId: 'ent_ailin', about: '城主值得信任', awareness: '知道', attitude: '相信' }, AT, 'view_trust')
  addRecord(state, 'placeRule', { ownerId: 'ent_city', title: '宵禁', text: '戌时关闭北门' }, AT, 'rule_curfew')
  addRecord(state, 'item', { ownerId: 'ent_ailin', name: '铜钥匙', quantity: '一把' }, AT, 'item_key')
  return state
}

test('按实体名和别名召回关联事实与人物档案，不按关键词或常驻', () => {
  const result = computeRecall(baseStore(), { input: '我让小艾去北城打听' })
  assert.match(result.text, /【世界事实／设定】/)
  assert.match(result.text, /霜降城北门：戌时后关闭/)
  assert.match(result.text, /【人物档案】/)
  assert.match(result.text, /艾琳（倾向）：开锁前先敲门/)
  assert.doesNotMatch(result.text, /城主底线：|魔力来源|守夜会集会|城主值得信任|宵禁|铜钥匙/)
  const included = result.receipt.included.find(item => item.id === 'fact_city')
  assert.equal(included.reason, 'entity')
  assert.deepEqual(included.matchedEntities, [{ id: 'ent_city', name: '霜降城', matchedNames: ['北城'] }])
})

test('关系事实通过参与实体命中，并标记为关系', () => {
  const result = computeRecall(baseStore(), { input: '小艾创办了守夜会吗' })
  assert.match(result.text, /关系·创办人：守夜会由艾琳和城主创办/)
  const included = result.receipt.included.find(item => item.id === 'fact_founders')
  assert.equal(included.matchedEntities.length, 2)
  assert.equal(result.receipt.totalRelations, 1)
})

test('只提到事实标题里的词、没有提到实体时不会命中', () => {
  const result = computeRecall(baseStore(), { input: '北门什么时候关？' })
  assert.equal(result.text, '')
  assert.equal(result.receipt.included.length, 0)
})

test('未关联实体的世界基础设定可以保存，但不参与召回', () => {
  const result = computeRecall(baseStore(), { input: '魔力从哪来？' })
  assert.doesNotMatch(result.text, /魔力来源/)
  assert.equal(result.receipt.unlinkedFacts, 1)
})

test('事件、角色视角、地点规则和普通物品暂不进入召回文本', () => {
  const result = computeRecall(baseStore(), { input: '小艾在北城和城主说话，守夜会集会' })
  assert.doesNotMatch(result.text, /守夜会集会|城主值得信任|宵禁|铜钥匙/)
  assert.equal(result.receipt.totalEvents, 1)
  assert.equal(result.receipt.totalRoleViews, 1)
})

test('最近楼层的输入和正文也参与实体匹配', () => {
  const history = [{ turn: 3, input: '我去北城', text: '北城门口有人。' }]
  const result = computeRecall(baseStore(), { input: '然后呢', history })
  assert.match(result.text, /霜降城北门：戌时后关闭/)
  assert.doesNotMatch(result.text, /艾琳|城主/)
  assert.equal(result.receipt.historyTurns, 1)
})

test('多个实体同时出现时，各自关联的事实和人物档案都会被召回', () => {
  const result = computeRecall(baseStore(), { input: '小艾在北城和城主说话' })
  const ids = result.receipt.included.map(item => item.id)
  assert.ok(ids.indexOf('fact_city') >= 0)
  assert.ok(ids.indexOf('fact_lord') >= 0)
  assert.ok(ids.indexOf('pv_ailin') >= 0)
  assert.ok(ids.indexOf('pv_lord') >= 0)
})

test('预算不足时完整省略条目并记录原因', () => {
  const result = computeRecall(baseStore(), { input: '小艾在北城和城主说话', budget: 60 })
  assert.ok(result.text.length <= 60)
  assert.ok(result.receipt.omitted.length >= 1)
  assert.ok(result.receipt.omitted.every(item => item.reason === 'budget'))
  assert.equal(result.receipt.outputLength, result.text.length)
})

test('无任何实体命中时返回空字符串，不输出空标题', () => {
  const empty = computeRecall(createEmptyStore(), { input: '随便说什么' })
  assert.equal(empty.text, '')
  assert.equal(empty.receipt.included.length, 0)
})

test('命中实体但没有关联条目时不注入，调试仍记录命中实体与表面词', () => {
  const state = createEmptyStore()
  addRecord(state, 'entity', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, AT, 'ent_ailin')
  const result = computeRecall(state, { input: '小艾来了' })
  assert.equal(result.text, '')
  assert.deepEqual(result.receipt.matchedEntities, [{ id: 'ent_ailin', name: '艾琳', matchedNames: ['小艾'] }])
})

test('构建查询包含输入与历史正文', () => {
  const text = buildQueryText('当前', [{ input: '过去输入', text: '过去正文' }])
  assert.match(text, /当前/)
  assert.match(text, /过去输入/)
  assert.match(text, /过去正文/)
})

test('实体删除后关联条目与人物档案不召回，恢复实体后按新名称／别名重新参与', () => {
  const state = baseStore()
  retireRecord(state, 'ent_city', 1, AT)
  retireRecord(state, 'ent_ailin', 1, AT)
  let result = computeRecall(state, { input: '小艾去北城' })
  assert.doesNotMatch(result.text, /霜降城北门|艾琳/)
  assert.equal(result.receipt.included.length, 0)

  restoreRecord(state, 'ent_city', 1, AT)
  restoreRecord(state, 'ent_ailin', 1, AT)
  result = computeRecall(state, { input: '小艾去北城' })
  assert.match(result.text, /霜降城北门：戌时后关闭/)
  assert.match(result.text, /艾琳（倾向）：开锁前先敲门/)
})

test('实体改名或改别名后旧名称不再命中、新名称开始命中', () => {
  const state = baseStore()
  editRecord(state, 'ent_city', { entityType: 'place', name: '雪城', aliases: ['白城'] }, 1, AT)
  const old = computeRecall(state, { input: '小艾去北城' })
  assert.doesNotMatch(old.text, /霜降城北门/)
  assert.equal(old.receipt.included.some(item => item.id === 'fact_city'), false)
  const result = computeRecall(state, { input: '小艾去白城' })
  assert.match(result.text, /霜降城北门：戌时后关闭/)
})

test('实体名和别名匹配规范大小写，命中记录保留原样表面词', () => {
  const state = createEmptyStore()
  addRecord(state, 'entity', { entityType: 'person', name: 'Alice', aliases: ['Alicia'] }, AT, 'ent_alice')
  addRecord(state, 'fact', { title: '旧约', text: '她住在城西', entityRefs: ['ent_alice'] }, AT, 'fact_alice')
  const result = computeRecall(state, { input: 'ALICE 在哪' })
  assert.match(result.text, /旧约：她住在城西/)
  assert.deepEqual(result.receipt.included[0].matchedEntities, [{ id: 'ent_alice', name: 'Alice', matchedNames: ['Alice'] }])
  const byAlias = computeRecall(state, { input: 'who is ALICIA' })
  assert.deepEqual(byAlias.receipt.included[0].matchedEntities, [{ id: 'ent_alice', name: 'Alice', matchedNames: ['Alicia'] }])
})

test('排序按命中实体数降序、写入时间降序、记录 id 升序', () => {
  const state = createEmptyStore()
  addRecord(state, 'entity', { entityType: 'place', name: '甲地', aliases: [] }, '2026-12-29T01:00:00.000Z', 'ent_a')
  addRecord(state, 'entity', { entityType: 'place', name: '乙地', aliases: [] }, '2026-12-29T01:00:00.000Z', 'ent_b')
  addRecord(state, 'fact', { title: '两处', text: '关联两地', entityRefs: ['ent_a', 'ent_b'] }, '2026-12-29T01:00:00.000Z', 'fact_two')
  addRecord(state, 'fact', { title: '旧', text: '较早', entityRefs: ['ent_a'] }, '2026-12-29T01:01:00.000Z', 'fact_old')
  addRecord(state, 'fact', { title: '新', text: '最新', entityRefs: ['ent_a'] }, '2026-12-29T01:05:00.000Z', 'fact_new')
  addRecord(state, 'fact', { title: 'Z', text: '同刻 Z', entityRefs: ['ent_a'] }, '2026-12-29T01:03:00.000Z', 'fact_z')
  addRecord(state, 'fact', { title: 'A', text: '同刻 A', entityRefs: ['ent_a'] }, '2026-12-29T01:03:00.000Z', 'fact_a')
  const result = computeRecall(state, { input: '甲地乙地' })
  assert.deepEqual(result.receipt.included.map(item => item.id), ['fact_two', 'fact_new', 'fact_a', 'fact_z', 'fact_old'])
})

test('单条超出预算时整条省略，不截断也不输出空壳', () => {
  const result = computeRecall(baseStore(), { input: '北城', budget: 30 })
  assert.equal(result.text, '')
  assert.equal(result.receipt.included.length, 0)
  assert.ok(result.receipt.omitted.some(item => item.id === 'fact_city' && item.reason === 'budget'))
})

test('同一事实重复引用同一实体只算一个命中实体，重复引用不抬高排序', () => {
  const state = baseStore()
  state.manual.records.fact_city.versions[0].data.entityRefs = ['ent_city', 'ent_city']
  const result = computeRecall(state, { input: '小艾去北城' })
  const included = result.receipt.included.find(item => item.id === 'fact_city')
  assert.equal(included.matchedEntities.length, 1)
  assert.equal(result.receipt.queryPreview.includes('小艾去北城'), true)
})

test('损坏或缺少字段的记录不会阻断召回', () => {
  const raw = {
    schema: 'dsh-tavern-sandbox/game@2',
    manual: {
      records: {
        bad_fact: { kind: 'fact', versions: [{ rev: 1, kind: 'fact', data: null }], activeRev: 1 },
        bad_entity: { kind: 'entity', versions: [{ rev: 1, kind: 'entity', data: null }], activeRev: 1 },
      },
      operations: [],
      nextSeq: 1,
    },
  }
  assert.doesNotThrow(() => computeRecall(raw, { input: '随便说什么' }))
})

test('删除关系参与实体后整条连接隐藏，恢复后重新可见', () => {
  const state = baseStore()
  retireRecord(state, 'ent_ailin', 1, AT)
  let result = computeRecall(state, { input: '守夜会' })
  assert.doesNotMatch(result.text, /关系·创办人/)
  assert.equal(result.receipt.hiddenRelations, 1)
  restoreRecord(state, 'ent_ailin', 1, AT)
  result = computeRecall(state, { input: '守夜会' })
  assert.match(result.text, /关系·创办人：守夜会由艾琳和城主创办/)
  assert.equal(result.receipt.hiddenRelations, 0)
})

test('§59 本局新增四类参与召回：按标题／触发词命中查询', () => {
  const state = createEmptyStore()
  addRecord(state, 'storyRule', { title: '宵禁', kind: 'runtime', text: '入夜后任何人不得出门', trigger: '宵禁' }, AT, 'wrule_curfew')
  addRecord(state, 'latentSetting', { title: '城门戒严', text: '北门关闭，行人绕行', condition: '战事' }, AT, 'latent_gate')
  addRecord(state, 'presetNode', { title: '北门大火', text: '第三夜北门失火', timeAnchor: '第三夜', trigger: '失火' }, AT, 'preset_fire')
  addRecord(state, 'conditionGroup', { title: '天气变化', uncertain: false, cases: [{ id: 'case_a', text: '下雨收摊' }, { id: 'case_b', text: '晴天赶路' }] }, AT, 'cgroup_weather')
  const result = computeRecall(state, { input: '今晚宵禁吗，战事如何，失火了吗，天气变化呢' })
  assert.match(result.text, /【规则与机制】/)
  assert.match(result.text, /规则·宵禁：入夜后任何人不得出门/)
  assert.match(result.text, /【条件设定】/)
  assert.match(result.text, /条件设定·城门戒严：北门关闭，行人绕行/)
  assert.match(result.text, /【预设节点】/)
  assert.match(result.text, /预设节点·北门大火：第三夜北门失火/)
  assert.match(result.text, /【条件变体组】/)
  assert.match(result.text, /条件变体组·天气变化：下雨收摊；晴天赶路/)
  const ids = result.receipt.included.map(item => item.id)
  assert.deepEqual(ids.slice().sort(), ['cgroup_weather', 'latent_gate', 'preset_fire', 'wrule_curfew'])
  assert.equal(result.receipt.included.every(item => item.reason === 'phrase'), true)
  assert.equal(result.receipt.totalStoryRules, 1)
  assert.equal(result.receipt.totalLatentSettings, 1)
  assert.equal(result.receipt.totalPresetNodes, 1)
  assert.equal(result.receipt.totalConditionGroups, 1)

  const none = computeRecall(state, { input: '随便聊聊别的' })
  assert.equal(none.text, '')
  assert.equal(none.receipt.included.length, 0)
})

test('§59 本局新增四类：正文里提到被点名的实体时也会被召回', () => {
  const state = createEmptyStore()
  addRecord(state, 'entity', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, AT, 'ent_ailin')
  addRecord(state, 'presetNode', { title: '北门大火', text: '第三夜北门失火，艾琳前去查看', timeAnchor: '第三夜' }, AT, 'preset_fire')
  addRecord(state, 'storyRule', { title: '巡夜制度', kind: 'entry', text: '每晚由艾琳带人巡夜' }, AT, 'wrule_patrol')
  const result = computeRecall(state, { input: '小艾今晚做什么' })
  assert.match(result.text, /预设节点·北门大火/)
  assert.match(result.text, /规则·巡夜制度/)
  const included = result.receipt.included.find(item => item.id === 'preset_fire')
  assert.equal(included.reason, 'entity')
  // 实体未被点名时不按正文命中。
  const other = computeRecall(state, { input: '今晚有雨吗' })
  assert.equal(other.text, '')
})

function recallBaselines() {
  return [{
    id: 'base_1',
    activeRev: 2,
    at: '2027-01-01T00:00:00.000Z',
    parsed: {
      entities: [
        { key: 'person:艾琳', name: '艾琳', aliases: ['小艾'] },
        { key: 'place:霜降城', name: '霜降城', aliases: ['北城'] },
      ],
      facts: [
        { id: 'fact_gate', category: 'fact', title: '北门宵禁', text: '戌时后北门关闭', entityRefs: ['place:霜降城'] },
        { id: 'fact_base', category: 'base', title: '魔力来源', text: '来自古神遗骸', entityRefs: [] },
      ],
      events: [{ id: 'event_fire', title: '北门旧事', text: '北门曾失火', placeRef: 'place:霜降城' }],
      roleViews: [{ id: 'view_1', ownerRef: 'person:艾琳', about: '北门宵禁' }],
      latentSettings: [{ id: 'latent_blood', title: '血月', text: '血月升起时北门会打开', condition: '血月升起', entityRefs: ['place:霜降城'] }],
      presetNodes: [{ id: 'preset_fire', title: '北门失火', text: '三天后北门会失火', timeAnchor: '三天后', trigger: '第三天夜里' }],
      conditionGroups: [{ id: 'group_mayor', title: '城主的选择', cases: [{ id: 'case_a', text: '城主下令开门' }, { id: 'case_b', text: '城主封城' }] }],
    },
    rules: [{ id: 'rule:entry:entry:0', title: '守夜规则', kind: 'entry', text: '入夜后不得靠近北门' }],
  }]
}

test('§59 召回以记忆页数据为准：世界书基线实体、事实与结构化记录参与召回', () => {
  const baselines = recallBaselines()
  const result = computeRecall(createEmptyStore(), { input: '我去北城找小艾', baselines })
  assert.match(result.text, /【世界事实／设定】/)
  assert.match(result.text, /北门宵禁：戌时后北门关闭/)
  assert.doesNotMatch(result.text, /魔力来源|北门旧事|北门失火|城主的选择/)
  assert.equal(result.receipt.unlinkedFacts, 1)
  assert.equal(result.receipt.matchedEntities.length, 2)

  const structured = computeRecall(createEmptyStore(), { input: '血月升起时怎么办，守夜规则是什么', baselines })
  assert.match(structured.text, /条件设定·血月：血月升起时北门会打开/)
  assert.match(structured.text, /规则·守夜规则：入夜后不得靠近北门/)
  assert.equal(structured.receipt.included.every(item => item.reason === 'phrase'), true)

  // 不传基线时行为与原来一致（只按本局记录召回）。
  assert.equal(computeRecall(createEmptyStore(), { input: '北城小艾' }).text, '')
})

test('§59 召回：本局覆盖替换基线记录内容，隐藏的基线记录与实体不再参与召回', () => {
  const baselines = recallBaselines()
  const state = createEmptyStore()
  addRecord(state, 'baselineOverride', {
    baselineId: 'base_1', kind: 'fact', recordId: 'fact_gate', action: 'update',
    data: { category: 'fact', title: '北门新宵禁', text: '亥时后北门关闭', entityRefs: ['place:霜降城'] },
  }, AT, 'ovr_fact')
  addRecord(state, 'baselineOverride', {
    baselineId: 'base_1', kind: 'rule', recordId: 'rule:entry:entry:0', action: 'delete', data: {},
  }, AT, 'ovr_rule')
  addRecord(state, 'baselineOverride', {
    baselineId: 'base_1', kind: 'entity', recordId: 'person:艾琳', action: 'delete', data: {},
  }, AT, 'ovr_entity')

  const result = computeRecall(state, { input: '小艾去北城，守夜规则是什么', baselines })
  assert.match(result.text, /北门新宵禁：亥时后北门关闭/)
  assert.doesNotMatch(result.text, /北门宵禁：戌时后北门关闭|守夜规则/)
  assert.equal(result.receipt.matchedEntities.some(entity => entity.name === '艾琳'), false)
  assert.equal(result.receipt.matchedEntities.some(entity => entity.name === '霜降城'), true)

  // 覆盖与隐藏只作用于召回投影，不改世界书基线数据本身。
  assert.equal(baselines[0].parsed.facts[0].title, '北门宵禁')
  assert.equal(baselines[0].parsed.entities[0].name, '艾琳')
  assert.equal(baselines[0].rules[0].text, '入夜后不得靠近北门')

  // 隐藏关联实体后，只引用该实体的基线事实也不再参与召回。
  addRecord(state, 'baselineOverride', {
    baselineId: 'base_1', kind: 'entity', recordId: 'place:霜降城', action: 'delete', data: {},
  }, AT, 'ovr_place')
  const hidden = computeRecall(state, { input: '北城', baselines })
  assert.doesNotMatch(hidden.text, /北门新宵禁/)
  assert.deepEqual(hidden.receipt.matchedEntities, [])
})
