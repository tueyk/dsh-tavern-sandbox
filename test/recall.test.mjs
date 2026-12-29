import test from 'node:test'
import assert from 'node:assert/strict'
import { addRecord, createEmptyStore } from '../lib/store.mjs'
import { buildQueryText, computeRecall, keysForRecord } from '../lib/recall.mjs'

function baseStore() {
  let state = createEmptyStore()
  state = addRecord(state, 'fact', {
    title: '霜降城北门', text: '戌时后关闭', keys: ['北门', '宵禁'], constant: true,
  }, '2026-12-29T01:00:00.000Z', 'fact_const').store
  state = addRecord(state, 'fact', {
    title: '城防', text: '由巡夜司负责', keys: ['城防', '巡夜司'], constant: false,
  }, '2026-12-29T01:01:00.000Z', 'fact_match').store
  state = addRecord(state, 'fact', {
    title: '粮价', text: '城南低于城北', keys: ['粮价'], constant: false,
  }, '2026-12-29T01:02:00.000Z', 'fact_other').store
  state = addRecord(state, 'profileVariable', {
    character: { name: '艾琳', aliases: ['小艾'] }, category: '倾向', text: '开锁前先敲门', keys: ['礼数'], constant: false,
  }, '2026-12-29T01:03:00.000Z', 'pv_match').store
  state = addRecord(state, 'profileVariable', {
    character: { name: '城主', aliases: [] }, category: '底线', text: '不放弃霜降城', keys: [], constant: true,
  }, '2026-12-29T01:04:00.000Z', 'pv_const').store
  return state
}

test('常驻与关键词命中：人物名、别名、补充关键词都可用', () => {
  const result = computeRecall(baseStore(), { input: '我让小艾去北门打听城防，巡夜司的人在哪？' })
  assert.match(result.text, /【常驻事实／设定】/)
  assert.match(result.text, /霜降城北门：戌时后关闭/)
  assert.match(result.text, /【相关事实／设定】/)
  assert.match(result.text, /城防：由巡夜司负责/)
  assert.match(result.text, /【相关人物档案】/)
  assert.match(result.text, /艾琳（倾向）：开锁前先敲门/)
  assert.match(result.text, /【常驻人物档案】/)
  assert.match(result.text, /城主（底线）：不放弃霜降城/)
  assert.doesNotMatch(result.text, /粮价/)
  assert.equal(result.receipt.included.find(item => item.id === 'pv_match').reason, 'keyword')
  assert.deepEqual(result.receipt.included.find(item => item.id === 'pv_match').matchedKeys, ['小艾'])
})

test('仅命中的名称或关键词才进入，空输入只保留常驻', () => {
  const store = baseStore()
  const empty = computeRecall(store, { input: '' })
  assert.match(empty.text, /霜降城北门/)
  assert.match(empty.text, /城主/)
  assert.doesNotMatch(empty.text, /城防|艾琳|粮价/)
  const unrelated = computeRecall(store, { input: '今天天气不错' })
  assert.equal(unrelated.receipt.included.some(item => item.id === 'fact_match'), false)
  assert.equal(unrelated.receipt.included.some(item => item.id === 'pv_const'), true)
})

test('最近楼层的历史输入和正文也参与关键词匹配', () => {
  const history = [{ turn: 3, input: '我想起巡夜司', text: '巡夜司负责宵禁。' }]
  const result = computeRecall(baseStore(), { input: '然后呢', history })
  assert.match(result.text, /城防：由巡夜司负责/)
  assert.equal(result.receipt.historyTurns, 1)
})

test('预算不足时完整省略条目并记录原因', () => {
  const store = baseStore()
  const result = computeRecall(store, { input: '小艾和北门还有城防和粮价', budget: 80 })
  assert.ok(result.text.length <= 80)
  assert.ok(result.receipt.omitted.some(item => item.reason === 'budget'))
  assert.ok(result.receipt.omitted.length >= 1)
  assert.equal(result.receipt.outputLength, result.text.length)
  assert.ok(!result.text.includes('粮价'))
})

test('无任何可注入内容时返回空字符串，不输出空标题', () => {
  const empty = computeRecall(createEmptyStore(), { input: '随便说什么' })
  assert.equal(empty.text, '')
  assert.equal(empty.receipt.included.length, 0)
})

test('人物键包含姓名、别名和补充关键词；构建查询包含输入与历史', () => {
  const store = baseStore()
  const record = {
    id: 'x', kind: 'profileVariable', revision: 1, data: {
      character: { name: '甲', aliases: ['阿甲'] }, keys: ['亲族'], category: '倾向', text: 'x',
    },
  }
  assert.deepEqual(keysForRecord(record), ['甲', '阿甲', '亲族'])
  assert.match(buildQueryText('当前', [{ input: '过去输入', text: '过去正文' }]), /当前/)
  assert.match(buildQueryText('当前', [{ input: '过去输入', text: '过去正文' }]), /过去正文/)
})
