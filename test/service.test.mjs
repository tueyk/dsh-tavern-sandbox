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
  assert.equal('store' in saved, false)
  assert.ok(JSON.stringify(saved).length < 1024)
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
  assert.match(service.recallDebug({ gameId: 'game-a' }).error, /read failed/)
})

test('最近两轮已完成楼层在最新轮未完成时仍取满两轮，并随查询变化', async () => {
  const calls = []
  const rows = [
    { turn: 1, input: '我去北城', text: '北城门口有人。' },
    { turn: 2, input: '先住店', text: '店里很安静。' },
    { turn: 3, input: '还在生成', text: '未完成旧稿。' },
  ]
  const { host } = fakeHost({
    getTurnState: async () => ({ turn: 3, textVersion: 'v3', settled: false }),
    getHistory: async ({ gameId, from, to }) => {
      calls.push({ gameId, from, to })
      const cap = 2
      return rows.filter(row => row.turn >= from && row.turn <= Math.min(to, cap))
    },
  })
  const service = createMemoryService(host)
  const entity = await service.saveEntity({
    gameId: 'game-a', data: { entityType: 'place', name: '霜降城', aliases: ['北城'] },
  })
  await service.saveFact({
    gameId: 'game-a', data: { title: '北门', text: '戌时关闭', entityRefs: [entity.id] },
  })
  assert.equal(await service.recallText({ gameId: 'game-a', turn: 3, input: '然后呢' }), '<沙盒记忆>\n【世界事实／设定】\n- 北门：戌时关闭\n</沙盒记忆>')
  assert.deepEqual(calls, [{ gameId: 'game-a', from: 1, to: 3 }])
  const debug = service.recallDebug({ gameId: 'game-a' })
  assert.equal(debug.historyTurns, 2)
  assert.equal(debug.textVersion, 'v3')
  assert.equal(debug.included[0].matchedEntities[0].matchedNames[0], '北城')
})

test('读取最近楼层失败时只用当前输入继续召回', async () => {
  const { host } = fakeHost({ getHistory: async () => { throw new Error('history failed') } })
  const service = createMemoryService(host)
  const entity = await service.saveEntity({
    gameId: 'game-a', data: { entityType: 'place', name: '霜降城', aliases: ['北城'] },
  })
  await service.saveFact({
    gameId: 'game-a', data: { title: '北门', text: '戌时关闭', entityRefs: [entity.id] },
  })
  const text = await service.recallText({ gameId: 'game-a', input: '我去北城' })
  assert.match(text, /北门：戌时关闭/)
  assert.equal(service.recallDebug({ gameId: 'game-a' }).historyTurns, 0)
})

test('同一局的并发写入串行排队，不互相覆盖', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const [a, b] = await Promise.all([
    service.saveEntity({ gameId: 'game-a', data: { entityType: 'place', name: '甲地', aliases: [] } }),
    service.saveEntity({ gameId: 'game-a', data: { entityType: 'place', name: '乙地', aliases: [] } }),
  ])
  assert.notEqual(a.id, b.id)
  const state = await service.read({ gameId: 'game-a' })
  assert.equal(Object.keys(state.store.manual.records).length, 2)
  assert.equal(state.store.manual.operations.length, 2)
})

test('并发基于同一 baseRev 的编辑只有一个成功，另一个判冲突', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const fact = await service.saveFact({
    gameId: 'game-a', data: { title: '风向', text: '北风', entityRefs: [] },
  })
  const settled = await Promise.allSettled([
    service.saveFact({ gameId: 'game-a', id: fact.id, baseRev: 1, data: { title: '风向', text: '南风', entityRefs: [] } }),
    service.saveFact({ gameId: 'game-a', id: fact.id, baseRev: 1, data: { title: '风向', text: '东风', entityRefs: [] } }),
  ])
  assert.equal(settled.filter(item => item.status === 'fulfilled').length, 1)
  const rejected = settled.find(item => item.status === 'rejected')
  assert.equal(rejected.reason.code, 'REVISION_CONFLICT')
  const state = await service.read({ gameId: 'game-a' })
  assert.equal(state.store.manual.records[fact.id].versions.length, 2)
})

test('宿主写入失败时拒绝并保留旧数据', async () => {
  const data = new Map()
  let failSaves = false
  const host = {
    readGameData: async ({ gameId }) => data.has(gameId) ? JSON.parse(data.get(gameId)) : null,
    saveGameData: async ({ gameId, data: value }) => {
      if (failSaves) throw new Error('disk full')
      data.set(gameId, JSON.stringify(value))
    },
    getTurnState: async () => ({ turn: 1 }),
    getHistory: async () => [],
    turnSection: () => {},
  }
  const service = createMemoryService(host)
  const fact = await service.saveFact({ gameId: 'game-a', data: { title: '风向', text: '北风', entityRefs: [] } })
  failSaves = true
  await assert.rejects(
    () => service.saveFact({ gameId: 'game-a', id: fact.id, baseRev: 1, data: { title: '风向', text: '南风', entityRefs: [] } }),
    /disk full/,
  )
  failSaves = false
  const state = await service.read({ gameId: 'game-a' })
  assert.equal(state.store.manual.records[fact.id].versions.length, 1)
  assert.equal(state.store.manual.records[fact.id].versions[0].data.text, '北风')
})

test('大记录可通过分块草稿写入，草稿绑定对局且提交后清除', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const text = '长'.repeat(300 * 1024)
  const staged = JSON.stringify({
    action: 'save-fact',
    args: { gameId: 'game-a', data: { title: '大文本', text, entityRefs: [] } },
  })
  const { draftId } = service.beginWrite({ gameId: 'game-a' })
  assert.match(draftId, /^draft_/)
  await assert.rejects(
    async () => service.appendWrite({ gameId: 'game-b', draftId, chunk: 'x' }),
    error => error.code === 'NOT_FOUND',
  )
  await assert.rejects(
    async () => service.appendWrite({ gameId: 'game-a', draftId, chunk: 123 }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  for (let offset = 0; offset < staged.length; offset += 64 * 1024) {
    service.appendWrite({ gameId: 'game-a', draftId, chunk: staged.slice(offset, offset + 64 * 1024) })
  }
  const saved = await service.commitWrite({ gameId: 'game-a', draftId })
  assert.ok(saved.id.startsWith('fact_'))
  assert.equal('store' in saved, false)
  const state = await service.read({ gameId: 'game-a' })
  assert.equal(state.store.manual.records[saved.id].versions[0].data.text.length, text.length)
  await assert.rejects(
    async () => service.commitWrite({ gameId: 'game-a', draftId }),
    error => error.code === 'NOT_FOUND',
  )
})

test('无效草稿内容提交失败且不写入数据', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const { draftId } = service.beginWrite({ gameId: 'game-a' })
  service.appendWrite({ gameId: 'game-a', draftId, chunk: '{bad json' })
  await assert.rejects(
    async () => service.commitWrite({ gameId: 'game-a', draftId }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  const state = await service.read({ gameId: 'game-a' })
  assert.deepEqual(state.store.manual.records, {})

  const second = service.beginWrite({ gameId: 'game-a' })
  service.appendWrite({ gameId: 'game-a', draftId: second.draftId, chunk: JSON.stringify({ action: 'save-event', args: {} }) })
  await assert.rejects(
    async () => service.commitWrite({ gameId: 'game-a', draftId: second.draftId }),
    error => error.code === 'INVALID_ARGUMENT',
  )
})

test('不同保存入口不能借记录 id 改写其它类型记录', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({
    gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] },
  })
  await assert.rejects(
    async () => service.saveFact({
      gameId: 'game-a', id: entity.id, baseRev: 1,
      data: { entityType: 'place', name: '北城', aliases: [] },
    }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  const state = await service.read({ gameId: 'game-a' })
  assert.equal(state.store.manual.records[entity.id].versions.length, 1)
  assert.equal(state.store.manual.records[entity.id].versions[0].data.entityType, 'person')
})

test('超过宿主返回值上限的整局数据通过分页读回', async () => {
  const { host } = fakeHost()
  const service = createMemoryService(host)
  const text = 'x'.repeat(4 * 1024 * 1024 + 100 * 1024)
  const saved = await service.saveFact({
    gameId: 'game-a', data: { title: '超大文本', text, entityRefs: [] },
  })
  const first = await service.readTransport({ gameId: 'game-a' })
  assert.equal(first.store, undefined)
  assert.match(first.pageToken, /^read_/)
  assert.ok(first.length > 4 * 1024 * 1024)
  assert.ok(first.meta.bytes > 4 * 1024 * 1024)
  await assert.rejects(
    async () => service.readChunk({ gameId: 'game-b', pageToken: first.pageToken, offset: 0 }),
    error => error.code === 'NOT_FOUND',
  )
  const chunks = []
  let offset = 0
  while (offset < first.length) {
    const part = service.readChunk({ gameId: 'game-a', pageToken: first.pageToken, offset })
    assert.ok(part.chunk.length <= 512 * 1024)
    chunks.push(part.chunk)
    offset = part.nextOffset
  }
  const store = JSON.parse(chunks.join(''))
  assert.equal(store.manual.records[saved.id].versions[0].data.text.length, text.length)
  assert.equal(service.readEnd({ gameId: 'game-a', pageToken: first.pageToken }).ended, true)
  assert.throws(
    () => service.readChunk({ gameId: 'game-a', pageToken: first.pageToken, offset: 0 }),
    error => error.code === 'NOT_FOUND',
  )
})
