import test from 'node:test'
import assert from 'node:assert/strict'
import { addRecord, createEmptyStore, editRecord, restoreRecord, retireRecord } from '../lib/store.mjs'
import { buildQueryText, computeRecall } from '../lib/recall.mjs'

function baseStore() {
  let state = createEmptyStore()
  state = addRecord(state, 'entity', { entityType: 'place', name: '霜降城', aliases: ['北城'] }, '2026-12-29T01:00:00.000Z', 'ent_city').store
  state = addRecord(state, 'entity', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, '2026-12-29T01:01:00.000Z', 'ent_ailin').store
  state = addRecord(state, 'entity', { entityType: 'person', name: '城主', aliases: [] }, '2026-12-29T01:02:00.000Z', 'ent_lord').store
  state = addRecord(state, 'fact', { title: '霜降城北门', text: '戌时后关闭', entityRefs: ['ent_city'] }, '2026-12-29T01:03:00.000Z', 'fact_city').store
  state = addRecord(state, 'fact', { title: '世界规则', text: '此界没有神', entityRefs: [] }, '2026-12-29T01:04:00.000Z', 'fact_unlinked').store
  state = addRecord(state, 'fact', { title: '城主底线', text: '不放弃霜降城', entityRefs: ['ent_lord'] }, '2026-12-29T01:05:00.000Z', 'fact_lord').store
  state = addRecord(state, 'profileVariable', { entityId: 'ent_ailin', category: '倾向', text: '开锁前先敲门' }, '2026-12-29T01:06:00.000Z', 'pv_ailin').store
  state = addRecord(state, 'profileVariable', { entityId: 'ent_lord', category: '底线', text: '不放弃霜降城' }, '2026-12-29T01:07:00.000Z', 'pv_lord').store
  return state
}

test('按实体名和别名召回关联事实与人物档案，不按关键词或常驻', () => {
  const result = computeRecall(baseStore(), { input: '我让小艾去北城打听' })
  assert.match(result.text, /【世界事实／设定】/)
  assert.match(result.text, /霜降城北门：戌时后关闭/)
  assert.match(result.text, /【人物档案】/)
  assert.match(result.text, /艾琳（倾向）：开锁前先敲门/)
  assert.doesNotMatch(result.text, /城主|世界规则/)
  const included = result.receipt.included.find(item => item.id === 'fact_city')
  assert.equal(included.reason, 'entity')
  assert.deepEqual(included.matchedEntities, [{ id: 'ent_city', name: '霜降城', matchedNames: ['北城'] }])
  assert.deepEqual(result.receipt.matchedEntities, [
    { id: 'ent_ailin', name: '艾琳', matchedNames: ['小艾'] },
    { id: 'ent_city', name: '霜降城', matchedNames: ['北城'] },
  ])
})

test('只提到事实标题里的词、没有提到实体时不会命中', () => {
  const result = computeRecall(baseStore(), { input: '北门什么时候关？' })
  assert.equal(result.text, '')
  assert.equal(result.receipt.included.length, 0)
})

test('没有关联实体的事实可以保存，但不参与召回', () => {
  const result = computeRecall(baseStore(), { input: '此界有没有神？' })
  assert.doesNotMatch(result.text, /世界规则/)
  assert.equal(result.receipt.unlinkedFacts, 1)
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
  let state = createEmptyStore()
  state = addRecord(state, 'entity', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, '2026-12-29T01:00:00.000Z', 'ent_ailin').store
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

test('实体删除后关联事实和人物档案不召回，恢复实体后按新名称／别名重新参与', () => {
  let state = baseStore()
  state = retireRecord(state, 'ent_city', 1, '2026-12-29T01:10:00.000Z').store
  state = retireRecord(state, 'ent_ailin', 1, '2026-12-29T01:11:00.000Z').store
  let result = computeRecall(state, { input: '小艾去北城' })
  assert.doesNotMatch(result.text, /霜降城北门|艾琳/)
  assert.equal(result.receipt.included.length, 0)

  state = restoreRecord(state, 'ent_city', 1, '2026-12-29T01:12:00.000Z').store
  state = editRecord(state, 'ent_city', { entityType: 'place', name: '北城', aliases: [] }, 1, '2026-12-29T01:13:00.000Z').store
  state = restoreRecord(state, 'ent_ailin', 1, '2026-12-29T01:14:00.000Z').store
  result = computeRecall(state, { input: '小艾去北城' })
  assert.match(result.text, /霜降城北门：戌时后关闭/)
  assert.match(result.text, /艾琳（倾向）：开锁前先敲门/)
})

test('实体改名或改别名后旧名称不再命中、新名称开始命中', () => {
  let state = baseStore()
  state = editRecord(state, 'ent_city', { entityType: 'place', name: '雪城', aliases: ['白城'] }, 1, '2026-12-29T01:03:00.000Z').store
  const old = computeRecall(state, { input: '小艾去北城' })
  assert.doesNotMatch(old.text, /霜降城北门/)
  assert.equal(old.receipt.included.some(item => item.id === 'fact_city'), false)
  const result = computeRecall(state, { input: '小艾去白城' })
  assert.match(result.text, /霜降城北门：戌时后关闭/)
})

test('实体名和别名匹配规范大小写，命中记录保留原样表面词', () => {
  let state = createEmptyStore()
  state = addRecord(state, 'entity', { entityType: 'person', name: 'Alice', aliases: ['Alicia'] }, '2026-12-29T01:00:00.000Z', 'ent_alice').store
  state = addRecord(state, 'fact', { title: '旧约', text: '她住在城西', entityRefs: ['ent_alice'] }, '2026-12-29T01:01:00.000Z', 'fact_alice').store
  const result = computeRecall(state, { input: 'ALICE 在哪' })
  assert.match(result.text, /旧约：她住在城西/)
  assert.deepEqual(result.receipt.included[0].matchedEntities, [{ id: 'ent_alice', name: 'Alice', matchedNames: ['Alice'] }])
  const byAlias = computeRecall(state, { input: 'who is ALICIA' })
  assert.deepEqual(byAlias.receipt.included[0].matchedEntities, [{ id: 'ent_alice', name: 'Alice', matchedNames: ['Alicia'] }])
})

test('排序按命中实体数降序、写入时间降序、记录 id 升序', () => {
  let state = createEmptyStore()
  state = addRecord(state, 'entity', { entityType: 'place', name: '甲地', aliases: [] }, '2026-12-29T01:00:00.000Z', 'ent_a').store
  state = addRecord(state, 'entity', { entityType: 'place', name: '乙地', aliases: [] }, '2026-12-29T01:00:00.000Z', 'ent_b').store
  state = addRecord(state, 'fact', { title: '两处', text: '关联两地', entityRefs: ['ent_a', 'ent_b'] }, '2026-12-29T01:00:00.000Z', 'fact_two').store
  state = addRecord(state, 'fact', { title: '旧', text: '较早', entityRefs: ['ent_a'] }, '2026-12-29T01:01:00.000Z', 'fact_old').store
  state = addRecord(state, 'fact', { title: '新', text: '最新', entityRefs: ['ent_a'] }, '2026-12-29T01:05:00.000Z', 'fact_new').store
  state = addRecord(state, 'fact', { title: 'Z', text: '同刻 Z', entityRefs: ['ent_a'] }, '2026-12-29T01:03:00.000Z', 'fact_z').store
  state = addRecord(state, 'fact', { title: 'A', text: '同刻 A', entityRefs: ['ent_a'] }, '2026-12-29T01:03:00.000Z', 'fact_a').store
  const result = computeRecall(state, { input: '甲地乙地' })
  assert.deepEqual(result.receipt.included.map(item => item.id), ['fact_two', 'fact_new', 'fact_a', 'fact_z', 'fact_old'])
})

test('单条超出预算时整条省略，不截断也不输出空壳', () => {
  const result = computeRecall(baseStore(), { input: '北城', budget: 30 })
  assert.equal(result.text, '')
  assert.equal(result.receipt.included.length, 0)
  assert.deepEqual(result.receipt.omitted.map(item => item.id), ['fact_city'])
  assert.equal(result.receipt.omitted[0].reason, 'budget')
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
