import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryService } from '../lib/service.mjs'

function fakeHost(overrides = {}) {
  const data = new Map()
  const history = new Map()
  const host = {
    readGameData: async ({ gameId }) => {
      const value = data.get(gameId)
      return value ? JSON.parse(value) : null
    },
    saveGameData: async ({ gameId, data: value }) => {
      data.set(gameId, JSON.stringify(value))
    },
    getTurnState: async () => ({ turn: 1 }),
    getHistory: async ({ gameId }) => history.get(gameId) || [],
    turnSection: () => {},
    ...overrides,
  }
  return { host, data, history }
}

test('按对局读写实体与人工条目，数据只在各自对局可见', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({
    gameId: 'game-a',
    data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] },
  })
  assert.equal(entity.id.startsWith('ent_'), true)
  assert.equal(entity.revision, 1)
  const fact = await service.saveFact({
    gameId: 'game-a',
    data: { title: '北门', text: '戌时关闭', entityRefs: [entity.id] },
  })
  assert.equal(fact.id.startsWith('fact_'), true)

  const a = await service.read({ gameId: 'game-a' })
  assert.equal(a.store.manual.records[entity.id].versions[0].data.name, '艾琳')
  assert.deepEqual(a.store.manual.records[fact.id].versions[0].data.entityRefs, [entity.id])
  const b = await service.read({ gameId: 'game-b' })
  assert.deepEqual(b.store.manual.records, {})
})

test('人工修改、删除、恢复走同一版本链', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({
    gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] },
  })
  const added = await service.saveProfile({
    gameId: 'game-a',
    data: { entityId: entity.id, category: '倾向', text: '先敲门' },
  })
  const edited = await service.saveProfile({
    gameId: 'game-a', id: added.id, baseRev: 1,
    data: { entityId: entity.id, category: '倾向', text: '开锁前先敲门' },
  })
  assert.equal(edited.revision, 2)
  await service.retire({ gameId: 'game-a', id: added.id, baseRev: 2 })
  let state = await service.read({ gameId: 'game-a' })
  assert.equal(state.store.manual.records[added.id].activeRev, null)
  await service.restore({ gameId: 'game-a', id: added.id, rev: 1 })
  state = await service.read({ gameId: 'game-a' })
  assert.equal(state.store.manual.records[added.id].activeRev, 1)
  assert.equal(state.store.manual.records[added.id].versions.length, 2)
})

test('召回按当前输入和最近楼层中的实体名／别名生成文本，并留下调试记录', async () => {
  const { host, history } = fakeHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({
    gameId: 'game-a', data: { entityType: 'place', name: '霜降城', aliases: ['北城'] },
  })
  await service.saveFact({
    gameId: 'game-a',
    data: { title: '北门', text: '戌时关闭', entityRefs: [entity.id] },
  })
  history.set('game-a', [{ turn: 1, input: '我去北城', text: '北城门口有人。' }])
  const text = await service.recallText({ gameId: 'game-a', turn: 2, input: '然后呢' })
  assert.match(text, /北门：戌时关闭/)
  const debug = service.recallDebug({ gameId: 'game-a' })
  assert.equal(debug.turn, 2)
  assert.equal(debug.included.length, 1)
  assert.equal(debug.historyTurns, 1)
  assert.equal(typeof debug.outputLength, 'number')
  assert.equal(debug.included[0].matchedEntities[0].matchedNames[0], '北城')
})

test('没有关联实体的事实不参与召回，但数据仍可读', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const fact = await service.saveFact({
    gameId: 'game-a', data: { title: '世界规则', text: '此界没有神', entityRefs: [] },
  })
  const text = await service.recallText({ gameId: 'game-a', input: '此界有没有神？' })
  assert.equal(text, '')
  const state = await service.read({ gameId: 'game-a' })
  assert.ok(state.store.manual.records[fact.id])
  const debug = service.recallDebug({ gameId: 'game-a' })
  assert.equal(debug.unlinkedFacts, 1)
})

test('整局数据不套 256 KB 上限', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const text = 'x'.repeat(300 * 1024)
  const saved = await service.saveFact({
    gameId: 'game-big',
    data: { title: '大文本', text, entityRefs: [] },
  })
  assert.ok(saved.meta.bytes > 256 * 1024)
  const read = await service.read({ gameId: 'game-big' })
  assert.equal(read.store.manual.records[saved.id].versions[0].data.text.length, text.length)
})

test('宿主缺少必要接口时状态为不通过，写入拒绝，召回返回空字符串', async () => {
  const { host } = fakeHost({ getHistory: undefined })
  const service = createMemoryService(host)
  const status = service.hostStatus()
  assert.equal(status.ok, false)
  assert.deepEqual(status.missing, ['getHistory'])
  await assert.rejects(
    () => service.saveFact({ gameId: 'game-a', data: { title: 'A', text: 'B' } }),
    error => error.code === 'HOST_MISSING',
  )
  assert.equal(await service.recallText({ gameId: 'game-a', input: 'A' }), '')
})

test('召回读取失败时跳过，不抛出到宿主', async () => {
  const { host } = fakeHost({ readGameData: async () => { throw new Error('read failed') } })
  const service = createMemoryService(host)
  assert.equal(await service.recallText({ gameId: 'game-a', input: 'x' }), '')
})
