import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addRecord,
  byteLength,
  collectActiveRecords,
  createEmptyStore,
  editRecord,
  normalizeEntityData,
  normalizeFactData,
  normalizeProfileData,
  normalizeStore,
  restoreRecord,
  retireRecord,
} from '../lib/store.mjs'

function baseStore() {
  let state = createEmptyStore()
  state = addRecord(state, 'entity', { entityType: 'place', name: '霜降城', aliases: ['北城'] }, '2026-12-29T01:00:00.000Z', 'ent_city').store
  state = addRecord(state, 'entity', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, '2026-12-29T01:01:00.000Z', 'ent_ailin').store
  return state
}

test('实体、事实、人物档案的版本操作：新增、修改、删除、恢复都保留旧版本与操作记录', () => {
  let state = baseStore()
  const fact = addRecord(state, 'fact', { title: '北门宵禁', text: '戌时关闭', entityRefs: ['ent_city'] }, '2026-12-29T01:02:00.000Z', 'fact_1')
  state = fact.store
  assert.equal(fact.revision, 1)
  const profile = addRecord(state, 'profileVariable', { entityId: 'ent_ailin', category: '倾向', text: '先敲门' }, '2026-12-29T01:03:00.000Z', 'pv_1')
  state = profile.store

  const edited = editRecord(state, 'fact_1', { title: '北门宵禁', text: '戌时关门', entityRefs: ['ent_city'] }, 1, '2026-12-29T01:04:00.000Z')
  state = edited.store
  assert.equal(edited.revision, 2)
  assert.equal(state.manual.records.fact_1.versions.length, 2)
  assert.equal(state.manual.records.fact_1.versions[0].data.text, '戌时关闭')
  assert.equal(state.manual.records.fact_1.versions[1].data.text, '戌时关门')

  const retired = retireRecord(state, 'fact_1', 2, '2026-12-29T01:05:00.000Z')
  state = retired.store
  assert.equal(state.manual.records.fact_1.activeRev, null)
  assert.equal(state.manual.records.fact_1.versions.length, 2)

  const restored = restoreRecord(state, 'fact_1', 1, '2026-12-29T01:06:00.000Z')
  state = restored.store
  assert.equal(state.manual.records.fact_1.activeRev, 1)
  assert.deepEqual(state.manual.operations.map(item => item.action), ['add', 'add', 'add', 'add', 'edit', 'retire', 'restore'])
  assert.equal(collectActiveRecords(state).find(item => item.id === 'fact_1').data.text, '戌时关闭')
})

test('编辑或删除时 baseRev 不一致会拒绝，旧版本不变', () => {
  let state = baseStore()
  state = addRecord(state, 'fact', { title: '风向', text: '今日北风', entityRefs: [] }, '2026-12-29T01:02:00.000Z', 'fact_1').store
  const edited = editRecord(state, 'fact_1', { title: '风向', text: '今日南风', entityRefs: [] }, 1, '2026-12-29T01:03:00.000Z')
  assert.throws(
    () => editRecord(edited.store, 'fact_1', { title: '风向', text: '今日东风', entityRefs: [] }, 1, '2026-12-29T01:04:00.000Z'),
    error => error.code === 'REVISION_CONFLICT',
  )
  assert.equal(edited.store.manual.records.fact_1.versions.length, 2)
})

test('重复恢复当前版本被拒绝，删除后可恢复多个历史版本中的任意一个', () => {
  let state = baseStore()
  state = addRecord(state, 'fact', { title: 'A', text: '一', entityRefs: [] }, '2026-12-29T01:02:00.000Z', 'fact_1').store
  state = editRecord(state, 'fact_1', { title: 'A', text: '二', entityRefs: [] }, 1, '2026-12-29T01:03:00.000Z').store
  state = editRecord(state, 'fact_1', { title: 'A', text: '三', entityRefs: [] }, 2, '2026-12-29T01:04:00.000Z').store
  assert.throws(() => restoreRecord(state, 'fact_1', 3), error => error.code === 'ALREADY_ACTIVE')
  state = retireRecord(state, 'fact_1', 3, '2026-12-29T01:05:00.000Z').store
  state = restoreRecord(state, 'fact_1', 2, '2026-12-29T01:06:00.000Z').store
  assert.equal(state.manual.records.fact_1.versions[1].data.text, '二')
})

test('字段校验：实体类型、人物档案类别、引用存在性', () => {
  assert.deepEqual(normalizeEntityData({ entityType: 'person', name: ' 艾琳 ', aliases: '小艾, 阿艾', note: 'x' }), {
    entityType: 'person', name: '艾琳', aliases: ['小艾', '阿艾'], note: 'x',
  })
  assert.deepEqual(normalizeFactData({ title: '城', text: '内容', entityRefs: ['ent_1', 'ent_1'], note: 'x' }), {
    title: '城', text: '内容', entityRefs: ['ent_1'], validFrom: '', validTo: '', note: 'x',
  })
  assert.deepEqual(normalizeProfileData({ entityId: 'ent_1', category: '倾向', text: '护短' }), {
    entityId: 'ent_1', category: '倾向', text: '护短',
  })
  assert.throws(() => normalizeEntityData({ entityType: 'thing', name: 'x' }), error => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => normalizeProfileData({ entityId: 'ent_1', category: '不存在', text: 'x' }), error => error.code === 'INVALID_ARGUMENT')

  let state = baseStore()
  assert.throws(
    () => addRecord(state, 'fact', { title: 'x', text: 'y', entityRefs: ['ent_missing'] }, '2026-12-29T01:02:00.000Z'),
    error => error.code === 'INVALID_ARGUMENT',
  )
  assert.throws(
    () => addRecord(state, 'profileVariable', { entityId: 'ent_city', category: '倾向', text: 'x' }, '2026-12-29T01:02:00.000Z'),
    error => error.code === 'INVALID_ARGUMENT',
  )
})

test('事实可以没有关联实体；整局数据结构与字节统计', () => {
  const state = createEmptyStore()
  const added = addRecord(state, 'fact', { title: '世界规则', text: '此界没有神', entityRefs: [] }, '2026-12-29T01:00:00.000Z')
  assert.equal(added.store.manual.records[added.id].versions[0].data.entityRefs.length, 0)
  assert.equal(normalizeStore(null).schema, 'dsh-tavern-sandbox/game@2')
  assert.throws(() => normalizeStore({ schema: 'other' }), error => error.code === 'INVALID_STORE')
  assert.ok(byteLength({ text: 'x'.repeat(300 * 1024) }) > 256 * 1024)
})
