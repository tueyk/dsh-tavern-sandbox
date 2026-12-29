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

test('按对局读写人工条目，数据只在各自对局可见', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const saved = await service.saveFact({
    gameId: 'game-a',
    data: { title: '北门', text: '戌时关闭', keys: ['北门'], constant: true },
  })
  assert.equal(saved.id.startsWith('fact_'), true)
  assert.equal(saved.revision, 1)
  assert.equal(typeof saved.meta.bytes, 'number')

  const a = await service.read({ gameId: 'game-a' })
  assert.equal(a.store.manual.records[saved.id].versions[0].data.title, '北门')
  const b = await service.read({ gameId: 'game-b' })
  assert.deepEqual(b.store.manual.records, {})
})

test('整局数据不套 256 KB 上限', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const text = 'x'.repeat(300 * 1024)
  const saved = await service.saveFact({
    gameId: 'game-big',
    data: { title: '大文本', text, keys: ['大文本'] },
  })
  assert.ok(saved.meta.bytes > 256 * 1024)
  const read = await service.read({ gameId: 'game-big' })
  assert.equal(read.store.manual.records[saved.id].versions[0].data.text.length, text.length)
})

test('人工修改、删除、恢复走同一版本链', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const added = await service.saveProfile({
    gameId: 'game-a',
    data: { character: { name: '艾琳', aliases: ['小艾'] }, category: '倾向', text: '先敲门', keys: ['礼数'], constant: false },
  })
  const edited = await service.saveProfile({
    gameId: 'game-a', id: added.id, baseRev: 1,
    data: { character: { name: '艾琳', aliases: ['小艾'] }, category: '倾向', text: '开锁前先敲门', keys: ['礼数'], constant: false },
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

test('召回按当前输入和最近楼层生成文本，并留下调试记录', async () => {
  const { host, history } = fakeHost()
  history.set('game-a', [{ turn: 1, input: '北门怎么走', text: '北门有巡夜司。' }])
  const service = createMemoryService(host)
  await service.saveFact({ gameId: 'game-a', data: { title: '北门', text: '戌时关闭', keys: ['北门'] } })
  const text = await service.recallText({ gameId: 'game-a', turn: 2, input: '我去北门' })
  assert.match(text, /北门：戌时关闭/)
  const debug = service.recallDebug({ gameId: 'game-a' })
  assert.equal(debug.turn, 2)
  assert.equal(debug.included.length, 1)
  assert.equal(debug.historyTurns, 1)
  assert.equal(typeof debug.outputLength, 'number')
})

test('宿主缺少必要接口时状态为不通过，召回返回空字符串且不写入', async () => {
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
