import test from 'node:test'
import assert from 'node:assert/strict'
import {
  addRecord,
  byteLength,
  collectActiveRecords,
  createEmptyStore,
  editRecord,
  normalizeEventData,
  normalizeEntityData,
  normalizeFactData,
  normalizeProfileData,
  normalizeRoleViewData,
  normalizeStore,
  RECORD_SHAPES,
  restoreRecord,
  retireRecord,
  WRITABLE_KINDS,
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
  assert.throws(
    () => retireRecord(edited.store, 'fact_1', 1, '2026-12-29T01:04:00.000Z'),
    error => error.code === 'REVISION_CONFLICT',
  )
  assert.equal(edited.store.manual.records.fact_1.versions.length, 2)
  assert.equal(edited.store.manual.records.fact_1.activeRev, 2)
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

test('恢复时携带过期的当前版本号会拒绝，避免覆盖别人刚写入的新版本', () => {
  let state = baseStore()
  state = addRecord(state, 'fact', { title: 'A', text: '一', entityRefs: [] }, '2026-12-29T01:02:00.000Z', 'fact_1').store
  state = editRecord(state, 'fact_1', { title: 'A', text: '二', entityRefs: [] }, 1, '2026-12-29T01:03:00.000Z').store
  assert.throws(
    () => restoreRecord(state, 'fact_1', 1, '2026-12-29T01:04:00.000Z', 1),
    error => error.code === 'REVISION_CONFLICT',
  )
  state = restoreRecord(state, 'fact_1', 1, '2026-12-29T01:05:00.000Z', 2).store
  assert.equal(state.manual.records.fact_1.activeRev, 1)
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

test('实体的修改、删除、恢复同样保留版本与操作记录', () => {
  let state = baseStore()
  const edited = editRecord(state, 'ent_city', { entityType: 'place', name: '霜降城', aliases: ['北城', '雪城'] }, 1, '2026-12-29T01:02:00.000Z')
  state = edited.store
  assert.equal(edited.revision, 2)
  assert.equal(state.manual.records.ent_city.versions.length, 2)
  assert.deepEqual(state.manual.records.ent_city.versions[1].data.aliases, ['北城', '雪城'])

  const retired = retireRecord(state, 'ent_city', 2, '2026-12-29T01:03:00.000Z')
  state = retired.store
  assert.equal(state.manual.records.ent_city.activeRev, null)
  assert.equal(collectActiveRecords(state).some(item => item.id === 'ent_city'), false)

  state = restoreRecord(state, 'ent_city', 1, '2026-12-29T01:04:00.000Z').store
  assert.equal(state.manual.records.ent_city.activeRev, 1)
  assert.deepEqual(state.manual.records.ent_city.versions[0].data.aliases, ['北城'])
  assert.deepEqual(state.manual.operations.slice(-3).map(item => item.action), ['edit', 'retire', 'restore'])
})

test('人物实体被人物档案引用时不能改为非人物，恢复也要保持类型校验', () => {
  let state = baseStore()
  state = addRecord(state, 'profileVariable', { entityId: 'ent_ailin', category: '倾向', text: '先敲门' }, '2026-12-29T01:02:00.000Z', 'pv_1').store
  assert.throws(
    () => editRecord(state, 'ent_ailin', { entityType: 'place', name: '艾琳', aliases: [] }, 1, '2026-12-29T01:03:00.000Z'),
    error => error.code === 'INVALID_ARGUMENT',
  )
  state = retireRecord(state, 'pv_1', 1, '2026-12-29T01:03:00.000Z').store
  state = editRecord(state, 'ent_ailin', { entityType: 'place', name: '艾琳', aliases: [] }, 1, '2026-12-29T01:04:00.000Z').store
  assert.throws(
    () => restoreRecord(state, 'pv_1', 1, '2026-12-29T01:05:00.000Z'),
    error => error.code === 'INVALID_ARGUMENT',
  )
  state = restoreRecord(state, 'ent_ailin', 1, '2026-12-29T01:06:00.000Z').store
  state = restoreRecord(state, 'pv_1', 1, '2026-12-29T01:07:00.000Z').store
  assert.equal(state.manual.records.pv_1.activeRev, 1)

  let legacy = createEmptyStore()
  legacy = addRecord(legacy, 'entity', { entityType: 'place', name: '旧码头' }, '2026-12-29T01:00:00.000Z', 'ent_dock').store
  legacy = editRecord(legacy, 'ent_dock', { entityType: 'person', name: '旧码头', aliases: [] }, 1, '2026-12-29T01:01:00.000Z').store
  legacy = addRecord(legacy, 'profileVariable', { entityId: 'ent_dock', category: '底线', text: '守夜' }, '2026-12-29T01:02:00.000Z', 'pv_dock').store
  assert.throws(
    () => restoreRecord(legacy, 'ent_dock', 1, '2026-12-29T01:03:00.000Z'),
    error => error.code === 'INVALID_ARGUMENT',
  )
})

test('恢复事实版本要求引用记录存在且是实体，已删除的实体仍可等待恢复', () => {
  let state = baseStore()
  state = addRecord(state, 'fact', { title: '北门', text: '戌时关闭', entityRefs: ['ent_city'] }, '2026-12-29T01:02:00.000Z', 'fact_1').store
  state = retireRecord(state, 'fact_1', 1, '2026-12-29T01:03:00.000Z').store
  state = retireRecord(state, 'ent_city', 1, '2026-12-29T01:04:00.000Z').store
  state = restoreRecord(state, 'fact_1', 1, '2026-12-29T01:05:00.000Z').store
  assert.equal(state.manual.records.fact_1.activeRev, 1)

  let broken = baseStore()
  broken = addRecord(broken, 'fact', { title: 'A', text: '甲', entityRefs: [] }, '2026-12-29T01:02:00.000Z', 'fact_a').store
  broken = addRecord(broken, 'fact', { title: 'B', text: '乙', entityRefs: ['ent_city'] }, '2026-12-29T01:03:00.000Z', 'fact_b').store
  broken = JSON.parse(JSON.stringify(broken))
  broken.manual.records.fact_b.versions[0].data.entityRefs = ['fact_a']
  broken.manual.records.fact_b.activeRev = null
  assert.throws(
    () => restoreRecord(broken, 'fact_b', 1, '2026-12-29T01:04:00.000Z'),
    error => error.code === 'INVALID_ARGUMENT',
  )
})

test('事件与角色视角保留最小形状和空容器，可构造但不在人工可写类型内', () => {
  assert.deepEqual(RECORD_SHAPES.event, ['title', 'text', 'occurredAt', 'place', 'participants', 'result', 'source'])
  assert.deepEqual(RECORD_SHAPES.roleView, ['character', 'about', 'awareness', 'attitude', 'sourceRefs'])
  assert.deepEqual(normalizeEventData({
    title: ' 夜袭 ', text: ' 火起 ', participants: ['ent_1', 'ent_1'], source: '旁白',
  }), {
    title: '夜袭', text: '火起', occurredAt: '', place: '', participants: ['ent_1'], result: '', source: '旁白',
  })
  assert.deepEqual(normalizeRoleViewData({
    character: '艾琳', about: '北门宵禁', awareness: '知道', attitude: '相信', sourceRefs: ['fact_1', 'fact_1'],
  }), {
    character: '艾琳', about: '北门宵禁', awareness: '知道', attitude: '相信', sourceRefs: ['fact_1'],
  })

  const empty = createEmptyStore()
  assert.deepEqual(empty.manual.records, {})
  let state = addRecord(empty, 'event', { title: '夜袭', text: '火起' }, '2026-12-29T01:00:00.000Z').store
  const eventId = Object.keys(state.manual.records)[0]
  assert.ok(eventId.startsWith('evt_'))
  assert.throws(
    () => editRecord(state, eventId, { title: '夜袭', text: '火灭' }, 1, '2026-12-29T01:01:00.000Z'),
    error => error.code === 'INVALID_ARGUMENT',
  )
  state = addRecord(state, 'roleView', { character: '艾琳', about: '北门宵禁', awareness: '知道', attitude: '相信' }, '2026-12-29T01:02:00.000Z').store
  assert.ok(Object.keys(state.manual.records).some(id => id.startsWith('view_')))
  assert.deepEqual([...WRITABLE_KINDS], ['entity', 'fact', 'profileVariable'])
})

test('损坏的记录与操作序号不会阻断归一化', () => {
  const raw = {
    schema: 'dsh-tavern-sandbox/game@2',
    manual: {
      records: {
        bad: { kind: 'entity', versions: [null, { rev: 2 }], activeRev: 1 },
        bogus: null,
      },
      operations: [null, { seq: 4 }],
      nextSeq: 0,
    },
  }
  const store = normalizeStore(raw)
  assert.equal(store.manual.nextSeq, 5)
  assert.doesNotThrow(() => collectActiveRecords(store))
  assert.deepEqual(collectActiveRecords(store), [])
})
