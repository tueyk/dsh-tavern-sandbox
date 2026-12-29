import test from 'node:test'
import assert from 'node:assert/strict'
import { addRecord, createEmptyStore } from '../lib/store.mjs'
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

test('构建查询包含输入与历史正文', () => {
  const text = buildQueryText('当前', [{ input: '过去输入', text: '过去正文' }])
  assert.match(text, /当前/)
  assert.match(text, /过去输入/)
  assert.match(text, /过去正文/)
})
