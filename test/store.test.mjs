import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TURN_SCHEMA,
  addRecord,
  applyTurnIncrement,
  byteLength,
  collectActiveRecords,
  createEmptyStore,
  editRecord,
  normalizeEntityData,
  normalizeEventData,
  normalizeFactData,
  normalizeItemData,
  normalizePlaceRuleData,
  normalizeProfileData,
  normalizeRoleViewData,
  normalizeStore,
  promoteItem,
  restoreRecord,
  retireRecord,
} from '../lib/store.mjs'

const AT = '2026-12-30T00:00:00.000Z'

function baseStore() {
  const state = createEmptyStore()
  addRecord(state, 'entity', { entityType: 'place', name: '霜降城', aliases: ['北城'] }, AT, 'ent_city')
  addRecord(state, 'entity', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, AT, 'ent_ailin')
  addRecord(state, 'entity', { entityType: 'person', name: '城主', aliases: [] }, AT, 'ent_lord')
  return state
}

test('实体、事实、人物档案、视角、规则、物品、事件的版本操作都保留旧版本与操作记录', () => {
  const state = baseStore()
  const fact = addRecord(state, 'fact', { category: 'fact', title: '北门宵禁', text: '戌时关闭', entityRefs: ['ent_city'] }, AT, 'fact_1')
  assert.equal(fact.revision, 1)
  addRecord(state, 'profileVariable', { ownerId: 'ent_ailin', category: '倾向', text: '先敲门' }, AT, 'pv_1')
  addRecord(state, 'roleView', { ownerId: 'ent_ailin', about: '北门宵禁', awareness: '知道', attitude: '相信' }, AT, 'view_1')
  addRecord(state, 'placeRule', { ownerId: 'ent_city', title: '宵禁', text: '戌时关闭' }, AT, 'rule_1')
  addRecord(state, 'item', { ownerId: 'ent_ailin', name: '铜钥匙', quantity: '一把' }, AT, 'item_1')
  addRecord(state, 'event', { title: '夜探北门', text: '艾琳去北门', placeId: 'ent_city', participants: [{ entityId: 'ent_ailin', role: '主体' }] }, AT, 'evt_1')

  const edited = editRecord(state, 'fact_1', { category: 'fact', title: '北门宵禁', text: '戌时关门', entityRefs: ['ent_city'] }, 1, AT)
  assert.equal(edited.revision, 2)
  assert.equal(state.manual.records.fact_1.versions.length, 2)
  assert.equal(state.manual.records.fact_1.versions[0].data.text, '戌时关闭')
  assert.equal(state.manual.records.fact_1.versions[1].data.text, '戌时关门')

  const retired = retireRecord(state, 'fact_1', 2, AT)
  assert.equal(retired.revision, null)
  assert.equal(state.manual.records.fact_1.activeRev, null)
  assert.equal(state.manual.records.fact_1.versions.length, 2)

  const restored = restoreRecord(state, 'fact_1', 1, AT)
  assert.equal(restored.revision, 1)
  assert.equal(collectActiveRecords(state).find(item => item.id === 'fact_1').data.text, '戌时关闭')
  assert.deepEqual(state.manual.operations.map(item => item.action).slice(-3), ['edit', 'retire', 'restore'])
})

test('编辑或删除时 baseRev 不一致会拒绝，旧版本不变', () => {
  const state = baseStore()
  addRecord(state, 'fact', { title: '风向', text: '今日北风' }, AT, 'fact_1')
  editRecord(state, 'fact_1', { title: '风向', text: '今日南风' }, 1, AT)
  assert.throws(
    () => editRecord(state, 'fact_1', { title: '风向', text: '今日东风' }, 1, AT),
    error => error.code === 'REVISION_CONFLICT',
  )
  assert.throws(
    () => retireRecord(state, 'fact_1', 1, AT),
    error => error.code === 'REVISION_CONFLICT',
  )
  assert.equal(state.manual.records.fact_1.versions.length, 2)
  assert.equal(state.manual.records.fact_1.activeRev, 2)
})

test('重复恢复当前版本被拒绝，删除后可恢复历史版本；携带过期版本号会拒绝', () => {
  const state = baseStore()
  addRecord(state, 'fact', { title: 'A', text: '一' }, AT, 'fact_1')
  editRecord(state, 'fact_1', { title: 'A', text: '二' }, 1, AT)
  editRecord(state, 'fact_1', { title: 'A', text: '三' }, 2, AT)
  assert.throws(() => restoreRecord(state, 'fact_1', 3, AT), error => error.code === 'ALREADY_ACTIVE')
  assert.throws(
    () => restoreRecord(state, 'fact_1', 1, AT, 2),
    error => error.code === 'REVISION_CONFLICT',
  )
  retireRecord(state, 'fact_1', 3, AT)
  restoreRecord(state, 'fact_1', 2, AT, null)
  assert.equal(state.manual.records.fact_1.activeRev, 2)
})

test('字段校验：实体类型、事实类别与关系参与、各类归属', () => {
  assert.deepEqual(normalizeEntityData({ entityType: 'person', name: ' 艾琳 ', aliases: '小艾, 阿艾', note: 'x' }), {
    entityType: 'person', types: ['person'], name: '艾琳', aliases: ['小艾', '阿艾'], note: 'x',
  })
  assert.deepEqual(normalizeEntityData({ entityType: 'person', types: ['organization', 'person'], name: '双面人' }).types, ['organization', 'person'])
  assert.deepEqual(normalizeFactData({ category: 'relation', title: '创办人', text: '某组织由甲、乙创办', relationType: '创办人', participants: [{ entityId: 'ent_org', role: '组织' }, { entityId: 'ent_a', role: '创办人' }, { entityId: 'ent_b', role: '创办人' }] }), {
    category: 'relation', title: '创办人', text: '某组织由甲、乙创办',
    entityRefs: ['ent_org', 'ent_a', 'ent_b'], relationType: '创办人',
    participants: [{ entityId: 'ent_org', role: '组织' }, { entityId: 'ent_a', role: '创办人' }, { entityId: 'ent_b', role: '创办人' }],
    validFrom: '', validTo: '', note: '', uncertain: false,
  })
  assert.throws(
    () => normalizeFactData({ category: 'relation', title: '关系', text: '不足两项', relationType: '亲属', participants: [{ entityId: 'ent_a', role: '主体' }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  assert.deepEqual(normalizeFactData({
    category: 'fact', title: '甲持有钥匙', text: '甲持有铜钥匙。',
    entityRefs: ['ent_a'],
    participants: [{ entityId: 'ent_obj', role: '持有物' }, { entityId: 'ent_a', role: '持有者' }],
  }), {
    category: 'fact', title: '甲持有钥匙', text: '甲持有铜钥匙。',
    entityRefs: ['ent_a', 'ent_obj'], relationType: '',
    participants: [{ entityId: 'ent_obj', role: '持有物' }, { entityId: 'ent_a', role: '持有者' }],
    validFrom: '', validTo: '', note: '', uncertain: false,
  })
  assert.equal(normalizeFactData({ category: 'fact', title: '存疑事实', text: '不确定。', uncertain: true }).uncertain, true)
  assert.deepEqual(normalizeProfileData({ ownerId: 'ent_1', category: '倾向', text: '护短' }), {
    ownerId: 'ent_1', category: '倾向', text: '护短',
  })
  assert.equal(normalizeProfileData({ entityId: 'ent_1', category: '倾向', text: '旧字段' }).ownerId, 'ent_1')
  assert.throws(() => normalizeProfileData({ ownerId: 'ent_1', category: '不存在', text: 'x' }), error => error.code === 'INVALID_ARGUMENT')
  assert.deepEqual(normalizeRoleViewData({ ownerId: 'ent_1', about: '北门宵禁', sourceRefs: ['fact_1', 'fact_1'] }).sourceRefs, ['fact_1'])
  assert.deepEqual(normalizePlaceRuleData({ ownerId: 'ent_city', title: '宵禁', text: '戌时关闭' }).title, '宵禁')
  assert.deepEqual(normalizeItemData({ ownerId: 'ent_1', name: '铜钥匙', quantity: '一把' }).quantity, '一把')
  assert.deepEqual(normalizeEventData({ title: '夜探', text: '去北门', placeId: 'ent_city', participants: [{ entityId: 'ent_1', role: '主体' }, { entityId: 'ent_1', role: '重复' }] }).participants, [{ entityId: 'ent_1', role: '主体' }])

  const state = baseStore()
  assert.throws(() => addRecord(state, 'fact', { title: 'x', text: 'y', entityRefs: ['ent_missing'] }, AT), error => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => addRecord(state, 'profileVariable', { ownerId: 'ent_city', category: '倾向', text: 'x' }, AT), error => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => addRecord(state, 'item', { ownerId: 'ent_city', name: 'x' }, AT), error => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => addRecord(state, 'placeRule', { ownerId: 'ent_ailin', title: 'x', text: 'y' }, AT), error => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => addRecord(state, 'event', { title: 'x', text: 'y', placeId: 'ent_ailin' }, AT), error => error.code === 'INVALID_ARGUMENT')
})

test('世界事实统一写入 fact，可不关联实体；旧 base 作为兼容别名', () => {
  const state = createEmptyStore()
  const added = addRecord(state, 'fact', { category: 'base', title: '魔力来源', text: '来自古神遗骸' }, AT)
  assert.equal(added.store.manual.records[added.id].versions[0].data.category, 'fact')
  assert.equal(added.store.manual.records[added.id].versions[0].data.entityRefs.length, 0)
  assert.equal(normalizeStore(null).schema, 'dsh-tavern-sandbox/game@4')
  assert.equal(normalizeStore(null).epoch, 1)
  assert.throws(() => normalizeStore({ schema: 'other' }), error => error.code === 'INVALID_STORE')
  assert.ok(byteLength({ text: 'x'.repeat(300 * 1024) }) > 256 * 1024)
})

test('旧 v2 数据可以读入：人物档案 entityId 改为 ownerId，事实补类别', () => {
  const raw = {
    schema: 'dsh-tavern-sandbox/game@2',
    manual: {
      records: {
        pv_1: { kind: 'profileVariable', versions: [{ id: 'pv_1', rev: 1, kind: 'profileVariable', data: { entityId: 'ent_1', category: '倾向', text: '先敲门' }, createdAt: AT }], activeRev: 1 },
        fact_1: { kind: 'fact', versions: [{ id: 'fact_1', rev: 1, kind: 'fact', data: { title: '北门', text: '戌时关闭', entityRefs: [] }, createdAt: AT }], activeRev: 1 },
      },
      operations: [],
      nextSeq: 1,
    },
  }
  const store = normalizeStore(raw)
  assert.equal(store.schema, 'dsh-tavern-sandbox/game@4')
  assert.equal(store.epoch, 1)
  assert.equal(store.manual.records.pv_1.versions[0].data.ownerId, 'ent_1')
  assert.equal(store.manual.records.fact_1.versions[0].data.category, 'fact')
  assert.deepEqual(collectActiveRecords(store).map(item => item.id).sort(), ['fact_1', 'pv_1'])
})

test('旧 v2 的事件与角色视角按实体名解析迁移，不静默丢内容', () => {
  const raw = {
    schema: 'dsh-tavern-sandbox/game@2',
    manual: {
      records: {
        ent_city: { kind: 'entity', versions: [{ id: 'ent_city', rev: 1, kind: 'entity', data: { entityType: 'place', name: '霜降城', aliases: ['北城'] }, createdAt: AT }], activeRev: 1 },
        ent_ailin: { kind: 'entity', versions: [{ id: 'ent_ailin', rev: 1, kind: 'entity', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, createdAt: AT }], activeRev: 1 },
        evt_1: { kind: 'event', versions: [{ id: 'evt_1', rev: 1, kind: 'event', data: { title: '夜探', text: '去北门', occurredAt: '', place: '北城', participants: ['小艾', '无名氏'], result: '', source: '旁白' }, createdAt: AT }], activeRev: 1 },
        view_1: { kind: 'roleView', versions: [{ id: 'view_1', rev: 1, kind: 'roleView', data: { character: '艾琳', about: '北门有鬼', awareness: '未听闻', attitude: '怀疑', sourceRefs: ['evt_1'] }, createdAt: AT }], activeRev: 1 },
      },
      operations: [],
      nextSeq: 1,
    },
  }
  const store = normalizeStore(raw)
  const event = store.manual.records.evt_1.versions[0].data
  assert.equal(event.placeId, 'ent_city')
  assert.deepEqual(event.participants, [{ entityId: 'ent_ailin', role: '' }])
  assert.match(event.note, /原参与：无名氏/)
  assert.match(event.note, /原来源：旁白/)
  assert.equal(store.manual.records.view_1.versions[0].data.ownerId, 'ent_ailin')
  assert.equal(store.manual.records.view_1.versions[0].data.note, '')
})

test('实体的修改、删除、恢复同样保留版本与操作记录；删除不级联', () => {
  const state = baseStore()
  addRecord(state, 'profileVariable', { ownerId: 'ent_ailin', category: '倾向', text: '先敲门' }, AT, 'pv_1')
  const edited = editRecord(state, 'ent_ailin', { entityType: 'person', name: '艾琳', aliases: ['小艾', '阿艾'] }, 1, AT)
  assert.equal(edited.revision, 2)
  retireRecord(state, 'ent_ailin', 2, AT)
  assert.equal(state.manual.records.ent_ailin.activeRev, null)
  assert.equal(state.manual.records.pv_1.activeRev, 1)
  assert.equal(collectActiveRecords(state).some(item => item.id === 'ent_ailin'), false)
  restoreRecord(state, 'ent_ailin', 1, AT)
  assert.equal(state.manual.records.ent_ailin.activeRev, 1)
})

test('实体类型变更受子记录约束，恢复与类型校验一致', () => {
  const state = baseStore()
  addRecord(state, 'profileVariable', { ownerId: 'ent_ailin', category: '倾向', text: '先敲门' }, AT, 'pv_1')
  assert.throws(
    () => editRecord(state, 'ent_ailin', { entityType: 'place', name: '艾琳', aliases: [] }, 1, AT),
    error => error.code === 'INVALID_ARGUMENT',
  )
  retireRecord(state, 'pv_1', 1, AT)
  editRecord(state, 'ent_ailin', { entityType: 'place', name: '艾琳', aliases: [] }, 1, AT)
  assert.throws(
    () => restoreRecord(state, 'pv_1', 1, AT),
    error => error.code === 'INVALID_ARGUMENT',
  )
  restoreRecord(state, 'ent_ailin', 1, AT)
  restoreRecord(state, 'pv_1', 1, AT)
  assert.equal(state.manual.records.pv_1.activeRev, 1)
})

test('地点被事件引用时不能改为非地点类型', () => {
  const state = baseStore()
  addRecord(state, 'event', { title: '夜探', text: '去北门', placeId: 'ent_city', participants: [{ entityId: 'ent_ailin', role: '主体' }] }, AT, 'evt_1')
  assert.throws(
    () => editRecord(state, 'ent_city', { entityType: 'person', name: '霜降城', aliases: [] }, 1, AT),
    error => error.code === 'INVALID_ARGUMENT',
  )
  editRecord(state, 'ent_city', { entityType: 'place', name: '霜降城', aliases: ['北城', '雪城'] }, 1, AT)
})

test('恢复版本时引用记录存在即可：已删除实体可等待恢复；指向非实体记录则拒绝', () => {
  const state = baseStore()
  addRecord(state, 'fact', { title: '北门', text: '戌时关闭', entityRefs: ['ent_city'] }, AT, 'fact_1')
  retireRecord(state, 'fact_1', 1, AT)
  retireRecord(state, 'ent_city', 1, AT)
  restoreRecord(state, 'fact_1', 1, AT)
  assert.equal(state.manual.records.fact_1.activeRev, 1)

  const broken = baseStore()
  addRecord(broken, 'fact', { title: 'A', text: '甲' }, AT, 'fact_a')
  addRecord(broken, 'fact', { title: 'B', text: '乙', entityRefs: ['ent_city'] }, AT, 'fact_b')
  broken.manual.records.fact_b.versions[0].data.entityRefs = ['fact_a']
  broken.manual.records.fact_b.activeRev = null
  assert.throws(() => restoreRecord(broken, 'fact_b', 1, AT), error => error.code === 'INVALID_ARGUMENT')
})

test('人物子记录可在所属人物隐藏时恢复，人物恢复后一并恢复', () => {
  const state = baseStore()
  addRecord(state, 'profileVariable', { ownerId: 'ent_ailin', category: '倾向', text: '先敲门' }, AT, 'pv_1')
  addRecord(state, 'roleView', { ownerId: 'ent_ailin', about: '北门宵禁', awareness: '知道', attitude: '相信' }, AT, 'view_1')
  retireRecord(state, 'pv_1', 1, AT)
  retireRecord(state, 'view_1', 1, AT)
  retireRecord(state, 'ent_ailin', 1, AT)
  restoreRecord(state, 'pv_1', 1, AT)
  restoreRecord(state, 'view_1', 1, AT)
  assert.equal(state.manual.records.pv_1.activeRev, 1)
  assert.equal(state.manual.records.view_1.activeRev, 1)
  restoreRecord(state, 'ent_ailin', 1, AT)
  assert.equal(state.manual.records.ent_ailin.activeRev, 1)
  assert.equal(collectActiveRecords(state).filter(item => item.kind === 'profileVariable' || item.kind === 'roleView').length, 2)
})

test('普通物品升为关键物品：保留 id 与版本历史，自动建立持有关系并记录转换操作', () => {
  const state = baseStore()
  addRecord(state, 'item', { ownerId: 'ent_ailin', name: '铜钥匙', quantity: '一把', note: '旧钥匙' }, AT, 'item_key')
  editRecord(state, 'item_key', { ownerId: 'ent_ailin', name: '铜钥匙', quantity: '两把', note: '旧钥匙' }, 1, AT)
  const result = promoteItem(state, 'item_key', 2, AT)
  assert.equal(result.id, 'item_key')
  assert.equal(result.revision, 3)
  assert.ok(result.relationId)
  const record = state.manual.records.item_key
  assert.equal(record.kind, 'entity')
  assert.equal(record.versions.length, 3)
  assert.equal(record.versions[0].kind, 'item')
  assert.equal(record.versions[2].kind, 'entity')
  assert.equal(record.versions[2].data.entityType, 'object')
  assert.equal(record.versions[2].data.name, '铜钥匙')
  const relationRecord = state.manual.records[result.relationId]
  const relation = relationRecord.versions[0].data
  assert.equal(relation.category, 'relation')
  assert.equal(relation.relationType, '持有')
  assert.deepEqual(relation.participants.map(item => item.entityId).sort(), ['ent_ailin', 'item_key'])
  assert.equal(state.manual.operations.at(-2).action, 'convert')
  assert.equal(state.manual.operations.at(-1).action, 'add')
  assert.throws(() => restoreRecord(state, 'item_key', 2, AT), error => error.code === 'INVALID_ARGUMENT')
  assert.throws(() => promoteItem(state, 'item_key', 3, AT), error => error.code === 'INVALID_ARGUMENT')
})

test('按轮增量重放与直接执行的结果一致，并延续操作序号', () => {
  const empty = createEmptyStore()
  const added = addRecord(empty, 'entity', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, AT, 'ent_ailin')
  const edited = editRecord(empty, 'ent_ailin', { entityType: 'person', name: '艾琳', aliases: ['小艾', '阿艾'] }, 1, AT)
  const replay = createEmptyStore()
  applyTurnIncrement(replay, { schema: TURN_SCHEMA, epoch: 1, ops: [added.op, edited.op] })
  assert.deepEqual(replay.manual.records.ent_ailin, empty.manual.records.ent_ailin)
  assert.deepEqual(replay.manual.operations, empty.manual.operations)
  assert.equal(replay.manual.nextSeq, empty.manual.nextSeq)
})

test('按轮增量重放拒绝不连续的操作序号、重复操作与跳号版本', () => {
  const state = createEmptyStore()
  const added = addRecord(state, 'entity', { entityType: 'person', name: '艾琳' }, AT, 'ent_a')
  assert.throws(
    () => applyTurnIncrement(createEmptyStore(), { schema: TURN_SCHEMA, epoch: 1, ops: [{ ...added.op, seq: 2 }] }),
    error => error.code === 'INVALID_STORE',
  )
  assert.throws(
    () => applyTurnIncrement(createEmptyStore(), { schema: TURN_SCHEMA, epoch: 1, ops: [added.op, added.op] }),
    error => error.code === 'INVALID_STORE',
  )
  const edited = editRecord(state, 'ent_a', { entityType: 'person', name: '艾琳', aliases: ['小艾'] }, 1, AT)
  const jumped = { ...edited.op, version: { ...edited.op.version, rev: 5 } }
  assert.throws(
    () => applyTurnIncrement(createEmptyStore(), { schema: TURN_SCHEMA, epoch: 1, ops: [added.op, jumped] }),
    error => error.code === 'INVALID_STORE',
  )
  const restoreBad = {
    seq: 2, at: AT, action: 'restore', targetId: 'ent_a', fromRev: 1, toRev: 99,
  }
  assert.throws(
    () => applyTurnIncrement(createEmptyStore(), { schema: TURN_SCHEMA, epoch: 1, ops: [added.op, restoreBad] }),
    error => error.code === 'INVALID_STORE',
  )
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

test('手工记录：实体多类型编辑保留子记录约束，事实可标记存疑', () => {
  const state = createEmptyStore()
  const added = addRecord(state, 'entity', { types: ['person', 'organization'], name: '双面人' }, AT, 'ent_multi')
  assert.deepEqual(added.store.manual.records.ent_multi.versions[0].data.types, ['person', 'organization'])
  const profile = addRecord(added.store, 'profileVariable', { ownerId: 'ent_multi', category: '倾向', text: '护短' }, AT, 'pv_1')
  assert.equal(profile.id, 'pv_1')
  assert.throws(
    () => editRecord(profile.store, 'ent_multi', { types: ['organization'], name: '双面人' }, 1, AT, 'entity'),
    /不能改为该类型/,
  )
  const edited = editRecord(profile.store, 'ent_multi', { types: ['person', 'place', 'organization'], name: '双面人' }, 1, AT, 'entity')
  assert.deepEqual(edited.store.manual.records.ent_multi.versions.at(-1).data.types, ['person', 'place', 'organization'])
  const fact = addRecord(edited.store, 'fact', { category: 'fact', title: '存疑', text: '不确定', uncertain: true }, AT, 'fact_u')
  assert.equal(fact.store.manual.records.fact_u.versions.at(-1).data.uncertain, true)
})
