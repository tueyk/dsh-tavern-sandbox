import test from 'node:test'
import assert from 'node:assert/strict'
import {
  MAX_GAME_BYTES,
  addRecord,
  byteLength,
  collectActiveRecords,
  createEmptyStore,
  editRecord,
  normalizeFactData,
  normalizeProfileData,
  normalizeStore,
  restoreRecord,
  retireRecord,
} from '../lib/store.mjs'

const fact = (title, text, keys = [], constant = false) => ({ title, text, keys, constant })

test('版本操作：新增、修改、删除、恢复都保留旧版本与操作记录', () => {
  let state = createEmptyStore()
  const added = addRecord(state, 'fact', fact('霜降城', '北门入夜关门', ['北门']), '2026-12-29T01:00:00.000Z', 'fact_1')
  state = added.store
  assert.equal(added.id, 'fact_1')
  assert.equal(added.revision, 1)

  const edited = editRecord(state, 'fact_1', fact('霜降城', '北门戌时关闭', ['北门']), 1, '2026-12-29T01:01:00.000Z')
  state = edited.store
  assert.equal(edited.revision, 2)
  assert.equal(state.manual.records.fact_1.versions.length, 2)
  assert.equal(state.manual.records.fact_1.versions[0].data.text, '北门入夜关门')
  assert.equal(state.manual.records.fact_1.versions[1].data.text, '北门戌时关闭')

  const retired = retireRecord(state, 'fact_1', 2, '2026-12-29T01:02:00.000Z')
  state = retired.store
  assert.equal(state.manual.records.fact_1.activeRev, null)
  assert.equal(state.manual.records.fact_1.versions.length, 2)

  const restored = restoreRecord(state, 'fact_1', 1, '2026-12-29T01:03:00.000Z')
  state = restored.store
  assert.equal(state.manual.records.fact_1.activeRev, 1)
  assert.deepEqual(state.manual.operations.map(item => item.action), ['add', 'edit', 'retire', 'restore'])
  assert.equal(collectActiveRecords(state)[0].data.text, '北门入夜关门')
})

test('编辑或删除时 baseRev 不一致会拒绝，旧版本不变', () => {
  const added = addRecord(createEmptyStore(), 'fact', fact('风向', '今日北风'), '2026-12-29T01:00:00.000Z', 'fact_1')
  const edited = editRecord(added.store, 'fact_1', fact('风向', '今日南风'), 1, '2026-12-29T01:01:00.000Z')
  assert.throws(
    () => editRecord(edited.store, 'fact_1', fact('风向', '今日东风'), 1, '2026-12-29T01:02:00.000Z'),
    error => error.code === 'REVISION_CONFLICT',
  )
  assert.equal(edited.store.manual.records.fact_1.versions.length, 2)
})

test('重复恢复当前版本被拒绝，删除后可恢复多个历史版本中的任意一个', () => {
  let state = createEmptyStore()
  state = addRecord(state, 'fact', fact('A', '一'), '2026-12-29T01:00:00.000Z', 'fact_1').store
  state = editRecord(state, 'fact_1', fact('A', '二'), 1, '2026-12-29T01:01:00.000Z').store
  state = editRecord(state, 'fact_1', fact('A', '三'), 2, '2026-12-29T01:02:00.000Z').store
  assert.throws(() => restoreRecord(state, 'fact_1', 3), error => error.code === 'ALREADY_ACTIVE')
  state = retireRecord(state, 'fact_1', 3, '2026-12-29T01:03:00.000Z').store
  state = restoreRecord(state, 'fact_1', 2, '2026-12-29T01:04:00.000Z').store
  assert.equal(state.manual.records.fact_1.versions[1].data.title, 'A')
  assert.equal(state.manual.records.fact_1.versions[1].data.text, '二')
})

test('字段校验与去重', () => {
  assert.deepEqual(normalizeFactData({ title: ' 城 ', text: ' 内容 ', keys: ['a', 'a', ' b '], constant: 1, note: 'x' }), {
    title: '城', text: '内容', keys: ['a', 'b'], constant: false, validFrom: '', validTo: '', note: 'x',
  })
  assert.throws(() => normalizeFactData({ title: '', text: 'x' }), error => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => normalizeProfileData({ character: { name: '甲' }, category: '不存在', text: 'x' }), error => error.code === 'INVALID_ARGUMENT')
  assert.deepEqual(normalizeProfileData({
    character: { name: '甲', aliases: '阿甲, 甲兄' }, category: '倾向', text: '护短', keys: ['亲族'], constant: true,
  }), {
    character: { name: '甲', aliases: ['阿甲', '甲兄'] },
    category: '倾向', text: '护短', keys: ['亲族'], constant: true,
  })
})

test('整局数据结构与字节上限', () => {
  assert.equal(normalizeStore(null).schema, 'dsh-tavern-sandbox/game@1')
  assert.throws(() => normalizeStore({ schema: 'other' }), error => error.code === 'INVALID_STORE')
  assert.ok(byteLength({ text: '一'.repeat(Math.floor(MAX_GAME_BYTES / 3) - 100) }) < MAX_GAME_BYTES)
  assert.ok(byteLength({ text: 'x'.repeat(MAX_GAME_BYTES + 1) }) > MAX_GAME_BYTES)
})
