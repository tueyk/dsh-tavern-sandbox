import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryService } from '../lib/service.mjs'
import { TURN_SCHEMA, addRecord, createEmptyStore } from '../lib/store.mjs'
import { addWorldbookVersion } from '../lib/worldbook.mjs'
import { createEmptyPluginData } from '../lib/logs.mjs'

const clone = value => value == null ? value : JSON.parse(JSON.stringify(value))

function createHost(overrides = {}) {
  const gameData = new Map()
  const turns = new Map()
  const keys = new Map()
  const state = new Map()
  const history = new Map()
  const keyFor = (gameId, turn) => keys.get(gameId)?.get(turn) ?? null
  const host = {
    apiVersion: 2,
    capabilities: { turnDataPage: 1 },
    readGameData: async ({ gameId }) => gameData.has(gameId) ? JSON.parse(gameData.get(gameId)) : null,
    saveGameData: async ({ gameId, data }) => { gameData.set(gameId, JSON.stringify(data)) },
    getTurnState: async ({ gameId }) => {
      const st = state.get(gameId) || { turn: 0, settled: false, greeting: false }
      const generating = st.generating === true
      const settling = st.settling === true
      return {
        turn: st.turn, textVersion: keyFor(gameId, st.turn), settled: st.settled, greeting: st.greeting,
        generating, settling, busy: st.busy === true || generating || settling,
      }
    },
    saveTurnData: async ({ gameId, turn, textVersion, data }) => {
      const st = state.get(gameId)
      const key = keyFor(gameId, turn)
      if (!st || st.turn !== turn || !key) throw Object.assign(new Error('这一轮不存在'), { code: 'TAVERN_PLUGIN_TURN_UNAVAILABLE' })
      if (textVersion !== undefined && textVersion !== key) throw Object.assign(new Error('textVersion 不是这一轮当前显示的正文版本'), { code: 'TAVERN_PLUGIN_STALE_VERSION' })
      if (Buffer.byteLength(JSON.stringify(data)) > 64 * 1024) throw new Error('data 不能超过 64 KB')
      const list = turns.get(gameId) || []
      const existing = list.find(row => row.turn === turn && row.key === key)
      if (existing) existing.data = clone(data)
      else list.push({ turn, key, data: clone(data) })
      turns.set(gameId, list)
      return { turn, textVersion: key }
    },
    listTurnData: async ({ gameId, turn, textVersion, from = 1, to = turn, limit = 20, cursor }) => {
      const st = state.get(gameId)
      const key = keyFor(gameId, turn)
      if (!st || st.turn !== turn || key !== textVersion) {
        throw Object.assign(new Error('这一轮的正文版本已不是当前显示的版本'), { code: 'TAVERN_PLUGIN_STALE_VERSION' })
      }
      const through = st.settled ? turn : Math.max(0, turn - 1)
      const start = cursor ? cursor.offset : 0
      const all = (turns.get(gameId) || [])
        .filter(row => row.turn >= from && row.turn <= Math.min(to, through) && keyFor(gameId, row.turn) === row.key)
        .sort((a, b) => b.turn - a.turn)
      const page = all.slice(start, start + limit).map(row => ({ turn: row.turn, textVersion: row.key, data: clone(row.data) }))
      const next = start + limit < all.length ? { offset: start + limit } : null
      return { records: page, nextCursor: next }
    },
    getHistory: async ({ gameId, from, to }) => (history.get(gameId) || []).filter(row => row.turn >= from && row.turn <= to),
    turnSection: () => {},
    readPluginData: async () => pluginData.value == null ? null : JSON.parse(pluginData.value),
    savePluginData: async ({ data }) => { pluginData.value = data == null ? null : JSON.stringify(data) },
    onGameRemoved: handler => { removedHandlers.push(handler); return () => {} },
    ...overrides,
  }
  const pluginData = { value: null }
  const removedHandlers = []
  const setTurn = (gameId, turn, key, { settled = true, greeting = false } = {}) => {
    state.set(gameId, { turn, settled, greeting })
    if (!keys.has(gameId)) keys.set(gameId, new Map())
    keys.get(gameId).set(turn, key)
  }
  const goTurn = (gameId, turn, { settled = true } = {}) => {
    const st = state.get(gameId) || { turn: 0, settled: true, greeting: false }
    state.set(gameId, { ...st, turn, settled })
  }
  const fork = (gameId, newGameId, atTurn) => {
    gameData.set(newGameId, gameData.get(gameId))
    const srcKeys = keys.get(gameId) || new Map()
    const newKeys = new Map()
    for (const [turn, key] of srcKeys) if (turn <= atTurn) newKeys.set(turn, key)
    keys.set(newGameId, newKeys)
    const sourceRows = turns.get(gameId) || []
    turns.set(newGameId, sourceRows.filter(row => row.turn <= atTurn && newKeys.get(row.turn) === row.key).map(row => ({ ...row, data: clone(row.data) })))
    state.set(newGameId, { turn: atTurn, settled: true, greeting: false })
  }
  return { host, gameData, turns, keys, state, history, setTurn, goTurn, fork, pluginData, removedHandlers }
}

test('初始世界写入整局根：开局前的人工修改保存在整局数据，不同对局互不可见', async () => {
  const { host, gameData, turns } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({
    gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] },
  })
  assert.equal(entity.id.startsWith('ent_'), true)
  assert.equal(entity.revision, 1)
  const fact = await service.saveFact({
    gameId: 'game-a', data: { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [entity.id] },
  })
  assert.equal(fact.id.startsWith('fact_'), true)
  const root = JSON.parse(gameData.get('game-a'))
  assert.equal(root.schema, 'dsh-tavern-sandbox/game@4')
  assert.ok(root.manual.records[entity.id])
  assert.ok(root.manual.records[fact.id])
  assert.equal(turns.size, 0)

  const a = await service.read({ gameId: 'game-a' })
  assert.equal(a.store.manual.records[entity.id].versions[0].data.name, '艾琳')
  const b = await service.read({ gameId: 'game-b' })
  assert.deepEqual(b.store.manual.records, {})
})

test('开局后的修改写入当前轮增量，根不变；读取按轮重放', async () => {
  const { host, gameData, turns, setTurn } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'place', name: '霜降城', aliases: ['北城'] } })
  const rootBefore = gameData.get('game-a')
  setTurn('game-a', 1, 'v1-1')
  const fact = await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [entity.id] } })
  assert.equal(gameData.get('game-a'), rootBefore)
  const saved = turns.get('game-a')
  assert.equal(saved.length, 1)
  assert.equal(saved[0].turn, 1)
  assert.equal(saved[0].data.schema, TURN_SCHEMA)
  assert.equal(saved[0].data.ops.length, 1)
  assert.equal(saved[0].data.ops[0].action, 'add')

  const read = await service.read({ gameId: 'game-a' })
  assert.ok(read.store.manual.records[fact.id])
  assert.equal(read.meta.turnCount, 1)
  assert.ok(read.meta.bytes > read.meta.rootBytes)
})

test('回退与撤销回退：被回退轮次的增量读不到，回来后又生效', async () => {
  const { host, setTurn, goTurn } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] } })
  setTurn('game-a', 1, 'v1')
  const profile = await service.saveProfile({ gameId: 'game-a', data: { ownerId: entity.id, category: '倾向', text: '先敲门' } })
  setTurn('game-a', 2, 'v2')
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '夜巡', text: '艾琳夜里巡城', entityRefs: [entity.id] } })

  let read = await service.read({ gameId: 'game-a' })
  assert.ok(read.store.manual.records[profile.id])
  assert.equal(Object.values(read.store.manual.records).filter(r => r.kind === 'fact').length, 1)

  goTurn('game-a', 1)
  read = await service.read({ gameId: 'game-a' })
  assert.ok(read.store.manual.records[profile.id])
  assert.equal(Object.values(read.store.manual.records).filter(r => r.kind === 'fact').length, 0)
  assert.equal(read.meta.turnCount, 1)

  goTurn('game-a', 2)
  read = await service.read({ gameId: 'game-a' })
  assert.equal(Object.values(read.store.manual.records).filter(r => r.kind === 'fact').length, 1)
})

test('重新生成当前轮：新正文版本看不到旧版本增量，切回旧版本恢复', async () => {
  const { host, setTurn } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: [] } })
  setTurn('game-a', 1, 'v1')
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '旧事实', text: '旧正文里发生', entityRefs: [entity.id] } })
  setTurn('game-a', 1, 'v2')
  let read = await service.read({ gameId: 'game-a' })
  assert.equal(Object.values(read.store.manual.records).filter(r => r.kind === 'fact').length, 0)
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '新事实', text: '新正文里发生', entityRefs: [entity.id] } })
  read = await service.read({ gameId: 'game-a' })
  assert.ok(Object.values(read.store.manual.records).some(r => r.versions[0].data.title === '新事实'))
  assert.equal(Object.values(read.store.manual.records).some(r => r.versions[0].data.title === '旧事实'), false)

  setTurn('game-a', 1, 'v1')
  read = await service.read({ gameId: 'game-a' })
  assert.ok(Object.values(read.store.manual.records).some(r => r.versions[0].data.title === '旧事实'))
  assert.equal(Object.values(read.store.manual.records).some(r => r.versions[0].data.title === '新事实'), false)
})

test('分叉把分叉点及之前的数据带到新局，之后两边独立', async () => {
  const { host, setTurn, fork } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: [] } })
  setTurn('game-a', 1, 'a1')
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '第一轮', text: '甲', entityRefs: [entity.id] } })
  setTurn('game-a', 2, 'a2')
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '第二轮', text: '乙', entityRefs: [entity.id] } })

  fork('game-a', 'game-b', 1)
  let b = await service.read({ gameId: 'game-b' })
  assert.ok(Object.values(b.store.manual.records).some(r => r.versions[0].data.title === '第一轮'))
  assert.equal(Object.values(b.store.manual.records).some(r => r.versions[0].data.title === '第二轮'), false)

  setTurn('game-b', 2, 'b2')
  await service.saveFact({ gameId: 'game-b', data: { category: 'fact', title: '分支事实', text: '丙', entityRefs: [entity.id] } })
  b = await service.read({ gameId: 'game-b' })
  assert.ok(Object.values(b.store.manual.records).some(r => r.versions[0].data.title === '分支事实'))
  const a = await service.read({ gameId: 'game-a' })
  assert.equal(Object.values(a.store.manual.records).some(r => r.versions[0].data.title === '分支事实'), false)
})

test('跨轮先加后改、先删后恢复：宿主从新到旧返回也能按轮次正确重放', async () => {
  const { host, setTurn, goTurn } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  setTurn('game-a', 1, 'v1')
  const fact = await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '状态', text: '一', entityRefs: [entity.id] } })
  setTurn('game-a', 2, 'v2')
  await service.saveFact({ gameId: 'game-a', id: fact.id, baseRev: 1, data: { category: 'fact', title: '状态', text: '二', entityRefs: [entity.id] } })
  setTurn('game-a', 3, 'v3')
  await service.retire({ gameId: 'game-a', id: fact.id, baseRev: 2 })
  setTurn('game-a', 4, 'v4')
  await service.restore({ gameId: 'game-a', id: fact.id, rev: 1 })

  let read = await service.read({ gameId: 'game-a' })
  assert.equal(Object.values(read.store.manual.records).filter(r => r.kind === 'fact').length, 1)
  assert.equal(read.store.manual.records[fact.id].activeRev, 1)
  assert.equal(read.store.manual.records[fact.id].versions.length, 2)
  assert.equal(read.meta.turnCount, 4)

  goTurn('game-a', 2)
  read = await service.read({ gameId: 'game-a' })
  assert.equal(read.store.manual.records[fact.id].activeRev, 2)
  assert.equal(read.store.manual.records[fact.id].versions[1].data.text, '二')
  goTurn('game-a', 3)
  read = await service.read({ gameId: 'game-a' })
  assert.equal(read.store.manual.records[fact.id].activeRev, null)
})

test('宿主保存按轮数据返回的正文版本不匹配时拒绝当作成功', async () => {
  const { host, setTurn } = createHost({
    saveTurnData: async ({ gameId, turn, textVersion }) => ({ turn, textVersion: 'other-version' }),
  })
  const service = createMemoryService(host)
  setTurn('game-a', 1, 'v1')
  await assert.rejects(
    () => service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } }),
    error => error.code === 'TURN_VERSION_MISMATCH',
  )
})

test('本轮尚未结算时拒绝修改；根写入不受此限', async () => {
  const { host, setTurn } = createHost()
  const service = createMemoryService(host)
  setTurn('game-a', 1, 'v1', { settled: false })
  await assert.rejects(
    () => service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } }),
    error => error.code === 'TURN_NOT_SETTLED',
  )
  const fresh = createHost()
  const service2 = createMemoryService(fresh.host)
  fresh.setTurn('game-b', 1, 'g1', { settled: false, greeting: true })
  const saved = await service2.saveEntity({ gameId: 'game-b', data: { entityType: 'person', name: '艾琳' } })
  assert.ok(saved.id.startsWith('ent_'))
})

test('人工修改、删除、恢复走同一版本链并按轮保存', async () => {
  const { host, setTurn, turns } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] } })
  setTurn('game-a', 1, 'v1')
  const added = await service.saveProfile({ gameId: 'game-a', data: { ownerId: entity.id, category: '倾向', text: '先敲门' } })
  const edited = await service.saveProfile({ gameId: 'game-a', id: added.id, baseRev: 1, data: { ownerId: entity.id, category: '倾向', text: '开锁前先敲门' } })
  assert.equal(edited.revision, 2)
  await service.retire({ gameId: 'game-a', id: added.id, baseRev: 2 })
  let state = await service.read({ gameId: 'game-a' })
  assert.equal(state.store.manual.records[added.id].activeRev, null)
  await service.restore({ gameId: 'game-a', id: added.id, rev: 1 })
  state = await service.read({ gameId: 'game-a' })
  assert.equal(state.store.manual.records[added.id].activeRev, 1)
  assert.equal(state.store.manual.records[added.id].versions.length, 2)
  const turnData = turns.get('game-a')[0].data
  assert.equal(state.meta.incrementBytes, Buffer.byteLength(JSON.stringify(turnData)))
  assert.equal(state.meta.turnCount, 1)
})

test('召回按当前状态里的实体名／别名生成文本；回退隐藏后续增量', async () => {
  const { host, setTurn, goTurn, history } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'place', name: '霜降城', aliases: ['北城'] } })
  setTurn('game-a', 1, 'v1')
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [entity.id] } })
  history.set('game-a', [{ turn: 1, input: '我去北城', text: '北城门口有人。' }])
  setTurn('game-a', 2, 'v2')
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '夜市', text: '北城夜市开张', entityRefs: [entity.id] } })

  let text = await service.recallText({ gameId: 'game-a', turn: 2, input: '然后呢' })
  assert.match(text, /北门：戌时关闭/)
  assert.match(text, /夜市：北城夜市开张/)
  const debug = service.recallDebug({ gameId: 'game-a' })
  assert.equal(debug.turn, 2)
  assert.equal(debug.textVersion, 'v2')
  assert.equal(debug.historyTurns, 1)

  goTurn('game-a', 1)
  text = await service.recallText({ gameId: 'game-a', turn: 1, input: '然后呢' })
  assert.match(text, /北门：戌时关闭/)
  assert.doesNotMatch(text, /夜市/)
})

test('关系事实通过参与实体召回；世界基础设定只保存不召回', async () => {
  const { host, setTurn } = createHost()
  const service = createMemoryService(host)
  const a = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  const b = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '城主' } })
  const guild = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'organization', name: '守夜会' } })
  setTurn('game-a', 1, 'v1')
  await service.saveFact({
    gameId: 'game-a',
    data: { category: 'relation', title: '创办人', text: '守夜会由艾琳和城主创办', relationType: '创办人', participants: [{ entityId: guild.id, role: '组织' }, { entityId: a.id, role: '创办人' }, { entityId: b.id, role: '创办人' }] },
  })
  await service.saveFact({ gameId: 'game-a', data: { category: 'base', title: '魔力来源', text: '来自古神遗骸' } })
  const text = await service.recallText({ gameId: 'game-a', input: '守夜会的创办人是谁' })
  assert.match(text, /关系·创办人：守夜会由艾琳和城主创办/)
  const debug = service.recallDebug({ gameId: 'game-a' })
  assert.equal(debug.totalRelations, 1)
  assert.equal(debug.unlinkedFacts, 1)
})

test('普通物品可保存并升为关键物品实体，自动建立持有关系', async () => {
  const { host, setTurn } = createHost()
  const service = createMemoryService(host)
  const owner = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  setTurn('game-a', 1, 'v1')
  const item = await service.saveItem({ gameId: 'game-a', data: { ownerId: owner.id, name: '铜钥匙', quantity: '一把' } })
  assert.equal(item.id.startsWith('item_'), true)
  const promoted = await service.promote({ gameId: 'game-a', id: item.id, baseRev: 1 })
  assert.equal(promoted.revision, 2)
  assert.ok(promoted.relationId)
  const read = await service.read({ gameId: 'game-a' })
  const record = read.store.manual.records[item.id]
  assert.equal(record.kind, 'entity')
  assert.equal(record.versions[1].data.entityType, 'object')
  assert.equal(read.store.manual.records[promoted.relationId].versions[0].data.relationType, '持有')
  const text = await service.recallText({ gameId: 'game-a', input: '小艾的铜钥匙' })
  assert.match(text, /关系·持有：艾琳持有铜钥匙/)
})

test('事件与角色视角可保存，事件引用参与者与地点', async () => {
  const { host, setTurn } = createHost()
  const service = createMemoryService(host)
  const person = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  const place = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'place', name: '北门' } })
  setTurn('game-a', 1, 'v1')
  const event = await service.saveEvent({ gameId: 'game-a', data: { title: '夜探', text: '艾琳到北门', occurredAt: '子夜', placeId: place.id, participants: [{ entityId: person.id, role: '主体' }], result: '发现脚印' } })
  const view = await service.saveView({ gameId: 'game-a', data: { ownerId: person.id, about: '北门有鬼', awareness: '未听闻', attitude: '怀疑' } })
  assert.equal(event.id.startsWith('evt_'), true)
  assert.equal(view.id.startsWith('view_'), true)
  const read = await service.read({ gameId: 'game-a' })
  assert.equal(read.store.manual.records[event.id].versions[0].data.placeId, place.id)
  assert.equal(read.store.manual.records[view.id].versions[0].data.ownerId, person.id)
})

test('整局根数据不套 256 KB 上限；按轮增量超过 64 KB 被拒绝并提示', async () => {
  const { host, setTurn } = createHost()
  const service = createMemoryService(host)
  const text = 'x'.repeat(300 * 1024)
  const saved = await service.saveFact({ gameId: 'game-big', data: { category: 'fact', title: '大文本', text } })
  assert.ok(saved.meta.rootBytes > 256 * 1024)
  const read = await service.read({ gameId: 'game-big' })
  assert.equal(read.store.manual.records[saved.id].versions[0].data.text.length, text.length)

  setTurn('game-big', 1, 'v1')
  await assert.rejects(
    () => service.saveFact({ gameId: 'game-big', data: { category: 'fact', title: '过大', text } }),
    error => error.code === 'TURN_DATA_TOO_LARGE',
  )
  const after = await service.read({ gameId: 'game-big' })
  assert.equal(Object.values(after.store.manual.records).some(r => r.versions[0].data.title === '过大'), false)
})

test('大列表按轮分页读取也能重放出完整状态', async () => {
  const { host, setTurn } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  for (let turn = 1; turn <= 55; turn += 1) {
    setTurn('game-a', turn, `v${turn}`)
    await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: `第${turn}轮`, text: '事件', entityRefs: [entity.id] } })
  }
  const read = await service.read({ gameId: 'game-a' })
  assert.equal(read.meta.turnCount, 55)
  assert.equal(Object.values(read.store.manual.records).filter(r => r.kind === 'fact').length, 55)
})

test('宿主缺少必要接口时状态为不通过、写入拒绝、召回返回空字符串', async () => {
  const { host } = createHost({ listTurnData: undefined })
  const service = createMemoryService(host)
  const status = service.hostStatus()
  assert.equal(status.ok, false)
  assert.deepEqual(status.missing, ['listTurnData'])
  await assert.rejects(
    () => service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: 'A', text: 'B' } }),
    error => error.code === 'HOST_MISSING',
  )
  assert.equal(await service.recallText({ gameId: 'game-a', input: 'A' }), '')
})

test('宿主没有声明按轮分页能力时状态不通过', () => {
  const { host } = createHost({ capabilities: { turnDataPage: 0 } })
  const service = createMemoryService(host)
  const status = service.hostStatus()
  assert.equal(status.ok, false)
  assert.deepEqual(status.missing, ['turnDataPage'])
})

test('面板读取查不到当前轮次时报告错误，不静默只显示初始世界；召回仍降级', async () => {
  const { host, setTurn } = createHost({ getTurnState: async () => { throw new Error('state broken') } })
  const service = createMemoryService(host)
  setTurn('game-a', 2, 'v2')
  await assert.rejects(() => service.read({ gameId: 'game-a' }), /state broken/)
  assert.equal(await service.recallText({ gameId: 'game-a', input: '随便' }), '')
})

test('读取当前轮数据遇到正文版本变化时重试一次再写入', async () => {
  const fixture = createHost()
  const original = fixture.host.listTurnData
  let calls = 0
  fixture.host.listTurnData = async args => {
    calls += 1
    if (calls === 1) throw Object.assign(new Error('stale'), { code: 'TAVERN_PLUGIN_STALE_VERSION' })
    return original(args)
  }
  fixture.setTurn('game-a', 1, 'v1')
  const service = createMemoryService(fixture.host)
  const saved = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  assert.ok(saved.id.startsWith('ent_'))
  assert.ok(calls >= 2)
  const read = await service.read({ gameId: 'game-a' })
  assert.ok(read.store.manual.records[saved.id])
})

test('最近楼层只有正文、没有 input 字段时仍按正文匹配实体', async () => {
  const { host, setTurn, history } = createHost()
  const service = createMemoryService(host)
  const place = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'place', name: '霜降城', aliases: ['北城'] } })
  setTurn('game-a', 1, 'v1')
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [place.id] } })
  history.set('game-a', [{ turn: 1, text: '北城门口有人。' }])
  const text = await service.recallText({ gameId: 'game-a', input: '然后呢' })
  assert.match(text, /北门：戌时关闭/)
})

test('大状态读取走分页并能完整还原', async () => {
  const fixture = createHost()
  const root = createEmptyStore()
  const big = 'x'.repeat(4.2 * 1024 * 1024)
  addRecord(root, 'fact', { category: 'fact', title: '大文本', text: big }, '2026-12-30T00:00:00.000Z', 'fact_big')
  await fixture.host.saveGameData({ gameId: 'game-big', data: root })
  const service = createMemoryService(fixture.host)
  const first = await service.readTransport({ gameId: 'game-big' })
  assert.equal(typeof first.pageToken, 'string')
  assert.equal(first.store, undefined)
  const parts = []
  let offset = 0
  while (offset < first.length) {
    const part = service.readChunk({ gameId: 'game-big', pageToken: first.pageToken, offset })
    assert.ok(part.chunk.length > 0)
    parts.push(part.chunk)
    offset = part.nextOffset
  }
  assert.equal(service.readEnd({ gameId: 'game-big', pageToken: first.pageToken }).ended, true)
  const parsed = JSON.parse(parts.join(''))
  assert.equal(parsed.manual.records.fact_big.versions[0].data.text.length, big.length)
  await assert.rejects(
    async () => service.readChunk({ gameId: 'game-big', pageToken: first.pageToken, offset: 0 }),
    error => error.code === 'NOT_FOUND',
  )
})

test('召回读取失败时跳过，不抛出到宿主', async () => {
  const { host } = createHost({ readGameData: async () => { throw new Error('read failed') } })
  const service = createMemoryService(host)
  assert.equal(await service.recallText({ gameId: 'game-a', input: 'x' }), '')
  assert.match(service.recallDebug({ gameId: 'game-a' }).error, /read failed/)
})

test('大草稿分块提交可保存记录', async () => {
  const { host } = createHost()
  const service = createMemoryService(host)
  const started = service.beginWrite({ gameId: 'game-a' })
  const payload = JSON.stringify({ action: 'save-entity', args: { data: { entityType: 'person', name: '艾琳', note: 'x'.repeat(300) } } })
  for (let offset = 0; offset < payload.length; offset += 100) {
    service.appendWrite({ gameId: 'game-a', draftId: started.draftId, chunk: payload.slice(offset, offset + 100) })
  }
  const result = await service.commitWrite({ gameId: 'game-a', draftId: started.draftId })
  assert.ok(result.id.startsWith('ent_'))
  assert.equal(result.revision, 1)
})

test('导出导入：推进代次、旧增量不生效、回退仍见导入记忆、新写入带新代次', async () => {
  const { host, gameData, turns, setTurn, goTurn, pluginData } = createHost({
    getCard: async ({ gameId }) => ({ name: gameId === 'game-a' ? '艾琳卡' : '别的卡' }),
  })
  const service = createMemoryService(host)
  const aEntity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [aEntity.id] } })
  const exported = await service.exportMemory({ gameId: 'game-a' })
  assert.equal(typeof exported.text, 'string')
  assert.equal(exported.pageToken, undefined)
  const exportedDoc = JSON.parse(exported.text)
  assert.equal(exportedDoc.format, 'dsh-tavern-sandbox/memory-export')
  assert.equal(exportedDoc.dataSchema, 'dsh-tavern-sandbox/game@4')
  assert.equal(exportedDoc.stats.records, 2)
  assert.ok(exportedDoc.checksum.startsWith('sha256:'))
  assert.equal(exportedDoc.characterCardName, '艾琳卡')
  assert.equal(exported.meta.characterCardName, '艾琳卡')
  assert.match(exportedDoc.exportedAt, /[+-]\d{2}:\d{2}$/)
  assert.equal(exportedDoc.logs, undefined)
  assert.equal(exportedDoc.backups, undefined)

  const bEntity = await service.saveEntity({ gameId: 'game-b', data: { entityType: 'person', name: '城主' } })
  setTurn('game-b', 1, 'b-v1')
  const bFact1 = await service.saveFact({ gameId: 'game-b', data: { category: 'fact', title: '旧城一', text: '旧城在河边', entityRefs: [bEntity.id] } })
  setTurn('game-b', 2, 'b-v2')
  const bFact2 = await service.saveFact({ gameId: 'game-b', data: { category: 'fact', title: '旧城二', text: '旧城有码头', entityRefs: [bEntity.id] } })
  assert.equal(turns.get('game-b').length, 2)

  const imported = await service.importMemory({ gameId: 'game-b', text: exported.text })
  assert.equal(imported.epoch, 2)
  assert.equal(imported.records, 2)
  assert.equal(imported.backupId.startsWith('bak_'), true)
  const rootB = JSON.parse(gameData.get('game-b'))
  assert.equal(rootB.schema, 'dsh-tavern-sandbox/game@4')
  assert.equal(rootB.epoch, 2)
  assert.deepEqual(rootB.manual, exportedDoc.manual)
  assert.deepEqual(turns.get('game-b').map(row => row.data.epoch), [1, 1])

  let readB = await service.read({ gameId: 'game-b' })
  assert.deepEqual(readB.store.manual.records, exportedDoc.manual.records)
  assert.equal(readB.meta.epoch, 2)
  assert.equal(readB.meta.turnCount, 0)

  goTurn('game-b', 1)
  readB = await service.read({ gameId: 'game-b' })
  assert.deepEqual(readB.store.manual.records, exportedDoc.manual.records)

  goTurn('game-b', 2)
  const newFact = await service.saveFact({ gameId: 'game-b', data: { category: 'fact', title: '新城', text: '新城在山上', entityRefs: [aEntity.id] } })
  const rows = turns.get('game-b')
  assert.equal(rows.find(row => row.turn === 1).data.epoch, 1)
  const row2 = rows.find(row => row.turn === 2)
  assert.equal(row2.data.epoch, 2)
  assert.equal(row2.data.schema, TURN_SCHEMA)
  readB = await service.read({ gameId: 'game-b' })
  assert.ok(readB.store.manual.records[newFact.id])
  assert.equal(readB.store.manual.records[bFact1.id], undefined)
  assert.equal(readB.store.manual.records[bFact2.id], undefined)

  const backups = (await service.listBackups({ gameId: 'game-b' })).backups
  assert.equal(backups.length, 1)
  assert.equal(backups[0].records, 3)
  const plugin = JSON.parse(pluginData.value)
  assert.ok(plugin.games['game-a'].events.some(event => event.action === 'export' && event.ok === true))
  assert.ok(plugin.games['game-b'].events.some(event => event.action === 'backup' && event.ok === true))
  assert.ok(plugin.games['game-b'].events.some(event => event.action === 'import' && event.ok === true))
})

test('导入校验失败整包拒绝且不改目标；目标生成或结算中拒绝导入', async () => {
  const { host, gameData, state, pluginData, setTurn } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-t', data: { entityType: 'person', name: '甲' } })
  setTurn('game-t', 1, 't-v1')
  await service.saveFact({ gameId: 'game-t', data: { category: 'fact', title: '旧', text: '旧内容', entityRefs: [entity.id] } })
  const exported = await service.exportMemory({ gameId: 'game-t' })
  const beforeRoot = gameData.get('game-t')

  const tampered = JSON.parse(exported.text)
  tampered.checksum = 'sha256:deadbeef'
  await assert.rejects(
    () => service.importMemory({ gameId: 'game-t', text: JSON.stringify(tampered) }),
    error => error.code === 'INVALID_IMPORT',
  )
  assert.equal(gameData.get('game-t'), beforeRoot)
  await assert.rejects(() => service.importMemory({ gameId: 'game-t', text: 'not json' }), error => error.code === 'INVALID_IMPORT')
  let plugin = JSON.parse(pluginData.value)
  assert.ok(plugin.games['game-t'].events.some(event => event.action === 'import' && event.ok === false))
  assert.equal(plugin.games['game-t'].backups.length, 0)

  for (const flags of [{ generating: true }, { settling: true }, { busy: true }]) {
    state.set('game-t', {
      ...(state.get('game-t') || {}), turn: 1, settled: true, greeting: false,
      generating: false, settling: false, busy: false, ...flags,
    })
    await assert.rejects(
      () => service.importMemory({ gameId: 'game-t', text: exported.text }),
      error => error.code === 'TURN_BUSY',
    )
    assert.equal(gameData.get('game-t'), beforeRoot)
  }
  state.set('game-t', { ...(state.get('game-t') || {}), generating: false, settling: false, busy: false })
  plugin = JSON.parse(pluginData.value)
  assert.equal(plugin.games['game-t'].backups.length, 0)
})

test('自动备份保留最近 3 份；可从备份恢复且恢复前再次备份', async () => {
  const { host, setTurn, pluginData } = createHost()
  const service = createMemoryService(host)
  const srcEntity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  const exported = (await service.exportMemory({ gameId: 'game-a' })).text

  const bEntity = await service.saveEntity({ gameId: 'game-b', data: { entityType: 'person', name: '城主' } })
  setTurn('game-b', 1, 'b-v1')
  const bFact = await service.saveFact({ gameId: 'game-b', data: { category: 'fact', title: '旧城', text: '旧城在河边', entityRefs: [bEntity.id] } })

  const imported = await service.importMemory({ gameId: 'game-b', text: exported })
  assert.equal(imported.epoch, 2)
  let backups = (await service.listBackups({ gameId: 'game-b' })).backups
  assert.equal(backups.length, 1)
  const originalBackup = backups[0]
  let stateB = await service.read({ gameId: 'game-b' })
  assert.ok(stateB.store.manual.records[srcEntity.id])
  assert.equal(stateB.store.manual.records[bEntity.id], undefined)

  const restored = await service.restoreBackup({ gameId: 'game-b', id: originalBackup.id })
  assert.equal(restored.epoch, 3)
  stateB = await service.read({ gameId: 'game-b' })
  assert.ok(stateB.store.manual.records[bEntity.id])
  assert.ok(stateB.store.manual.records[bFact.id])
  assert.equal(stateB.store.manual.records[srcEntity.id], undefined)
  backups = (await service.listBackups({ gameId: 'game-b' })).backups
  assert.equal(backups.length, 2)
  const plugin = JSON.parse(pluginData.value)
  assert.ok(plugin.games['game-b'].events.some(event => event.action === 'restore' && event.ok === true))

  await service.importMemory({ gameId: 'game-b', text: exported })
  await service.importMemory({ gameId: 'game-b', text: exported })
  backups = (await service.listBackups({ gameId: 'game-b' })).backups
  assert.equal(backups.length, 3)
})

test('召回审计同轮多条不覆盖、重启后仍在、导出不含日志；删局清日志与备份', async () => {
  const { host, setTurn, pluginData } = createHost()
  let service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-a', data: { entityType: 'person', name: '艾琳' } })
  setTurn('game-a', 1, 'v1')
  await service.saveFact({ gameId: 'game-a', data: { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [entity.id] } })
  await service.recallText({ gameId: 'game-a', turn: 1, input: '艾琳' })
  setTurn('game-a', 1, 'v2')
  await service.recallText({ gameId: 'game-a', turn: 1, input: '艾琳' })

  let logs = await service.readLogs({ gameId: 'game-a' })
  assert.equal(logs.recalls.length, 2)
  assert.deepEqual(logs.recalls.map(item => item.turn), [1, 1])
  assert.deepEqual(logs.recalls.map(item => item.textVersion), ['v1', 'v2'])
  assert.equal(logs.recalls[0].matchedEntities[0].name, '艾琳')
  assert.ok(Array.isArray(logs.recalls[0].included))

  service = createMemoryService(host)
  logs = await service.readLogs({ gameId: 'game-a' })
  assert.equal(logs.recalls.length, 2)

  const exported = JSON.parse((await service.exportMemory({ gameId: 'game-a' })).text)
  assert.equal(exported.logs, undefined)
  assert.equal(exported.manual.recalls, undefined)
  assert.equal((await host.readGameData({ gameId: 'game-a' })).logs, undefined)

  assert.ok(JSON.parse(pluginData.value).games['game-a'])
  await service.forgetGame('game-a')
  logs = await service.readLogs({ gameId: 'game-a' })
  assert.deepEqual(logs, { recalls: [], events: [], logs: [] })
  assert.equal(JSON.parse(pluginData.value).games['game-a'], undefined)
})

test('通过草稿分块提交 import-memory 可导入', async () => {
  const { host } = createHost()
  const service = createMemoryService(host)
  const entity = await service.saveEntity({ gameId: 'game-src', data: { entityType: 'person', name: '甲' } })
  const exported = await service.exportMemory({ gameId: 'game-src' })
  const started = service.beginWrite({ gameId: 'game-dst' })
  const payload = JSON.stringify({ action: 'import-memory', args: { gameId: 'game-dst', text: exported.text } })
  for (let offset = 0; offset < payload.length; offset += 40) {
    service.appendWrite({ gameId: 'game-dst', draftId: started.draftId, chunk: payload.slice(offset, offset + 40) })
  }
  const result = await service.commitWrite({ gameId: 'game-dst', draftId: started.draftId })
  assert.equal(result.epoch, 2)
  const read = await service.read({ gameId: 'game-dst' })
  assert.ok(read.store.manual.records[entity.id])
})

test('自动备份写入失败时中止导入，目标记忆不变', async () => {
  const { host, gameData, setTurn } = createHost()
  const service = createMemoryService(host)
  await service.saveEntity({ gameId: 'game-src', data: { entityType: 'person', name: '艾琳' } })
  const exported = (await service.exportMemory({ gameId: 'game-src' })).text
  const target = await service.saveEntity({ gameId: 'game-dst', data: { entityType: 'person', name: '城主' } })
  setTurn('game-dst', 1, 'dst-v1')
  await service.saveFact({ gameId: 'game-dst', data: { category: 'fact', title: '旧城', text: '旧城在河边', entityRefs: [target.id] } })
  const beforeRoot = gameData.get('game-dst')
  const originalSavePluginData = host.savePluginData
  host.savePluginData = async () => { throw new Error('disk full') }
  await assert.rejects(
    () => service.importMemory({ gameId: 'game-dst', text: exported }),
    error => error.code === 'BACKUP_FAILED',
  )
  assert.equal(gameData.get('game-dst'), beforeRoot)
  host.savePluginData = originalSavePluginData
  const read = await service.read({ gameId: 'game-dst' })
  assert.equal(read.meta.epoch, 1)
  assert.ok(read.store.manual.records[target.id])
})

test('导出内容超过返回值上限时走分页并能完整还原', async () => {
  const fixture = createHost()
  const root = createEmptyStore()
  const big = 'x'.repeat(4.2 * 1024 * 1024)
  addRecord(root, 'fact', { category: 'base', title: '大文本', text: big }, '2026-12-30T00:00:00.000Z', 'fact_big')
  await fixture.host.saveGameData({ gameId: 'game-big', data: root })
  const service = createMemoryService(fixture.host)
  const first = await service.exportMemory({ gameId: 'game-big' })
  assert.equal(typeof first.pageToken, 'string')
  assert.equal(first.text, undefined)
  const parts = []
  let offset = 0
  while (offset < first.length) {
    const part = service.readChunk({ gameId: 'game-big', pageToken: first.pageToken, offset })
    parts.push(part.chunk)
    offset = part.nextOffset
  }
  assert.equal(service.readEnd({ gameId: 'game-big', pageToken: first.pageToken }).ended, true)
  const doc = JSON.parse(parts.join(''))
  assert.equal(doc.format, 'dsh-tavern-sandbox/memory-export')
  assert.equal(doc.manual.records.fact_big.versions[0].data.text.length, big.length)
})

test('导出内联阈值按宿主信封长度判断，转义放大时改走分页', async () => {
  const fixture = createHost()
  const root = createEmptyStore()
  const note = '\\'.repeat(1.9 * 1024 * 1024)
  addRecord(root, 'fact', { category: 'base', title: '转义', text: 'x', note }, '2026-12-30T00:00:00.000Z', 'fact_esc')
  await fixture.host.saveGameData({ gameId: 'game-esc', data: root })
  const service = createMemoryService(fixture.host)
  const result = await service.exportMemory({ gameId: 'game-esc' })
  assert.equal(result.text, undefined)
  assert.equal(typeof result.pageToken, 'string')
  const parts = []
  let offset = 0
  while (offset < result.length) {
    const part = service.readChunk({ gameId: 'game-esc', pageToken: result.pageToken, offset })
    parts.push(part.chunk)
    offset = part.nextOffset
  }
  const text = parts.join('')
  assert.ok(text.length < 4 * 1024 * 1024)
  const doc = JSON.parse(text)
  assert.equal(doc.manual.records.fact_esc.versions[0].data.note.length, note.length)
  const logs = await service.readLogs({ gameId: 'game-esc' })
  assert.ok(logs.events.some(event => event.action === 'export' && event.ok === true))
})

test('召回失败同时写带原因的召回审计与 error 级运行日志；导出失败写操作事件', async () => {
  const { host, pluginData } = createHost({ readGameData: async () => { throw new Error('read failed') } })
  const service = createMemoryService(host)
  assert.equal(await service.recallText({ gameId: 'game-a', turn: 2, input: 'x' }), '')
  const logs = await service.readLogs({ gameId: 'game-a' })
  assert.ok(logs.recalls.some(item => item.turn === 2 && /read failed/.test(item.error)))
  assert.ok(logs.logs.some(item => item.level === 'error' && item.category === 'recall' && /read failed/.test(item.message)))
  assert.ok(pluginData.value)
  await assert.rejects(() => service.exportMemory({ gameId: 'game-a' }), /read failed/)
  const plugin = JSON.parse(pluginData.value)
  assert.ok(plugin.games['game-a'].events.some(event => event.action === 'export' && event.ok === false && /read failed/.test(event.error)))
})

test('服务：运行日志区分 debug/info/warn/error 四级，未知等级降为 info', async () => {
  const { host } = createHost()
  const service = createMemoryService(host)
  for (const level of ['debug', 'info', 'warn', 'error']) {
    assert.equal(await service.recordLog('game-a', level, 'test', `${level} 消息`), true)
  }
  assert.equal(await service.recordLog('game-a', 'verbose', 'test', '未知等级'), true)
  const logs = await service.readLogs({ gameId: 'game-a' })
  assert.deepEqual(logs.logs.map(item => [item.level, item.message]), [
    ['debug', 'debug 消息'],
    ['info', 'info 消息'],
    ['warn', 'warn 消息'],
    ['error', 'error 消息'],
    ['info', '未知等级'],
  ])
})

test('日志结果超过返回值上限时走分页返回完整日志', async () => {
  const fixture = createHost()
  const service = createMemoryService(fixture.host)
  const big = 'x'.repeat(4.2 * 1024 * 1024)
  fixture.pluginData.value = JSON.stringify({
    schema: 'dsh-tavern-sandbox/plugin@1',
    games: {
      'game-a': {
        recalls: [{ at: '2026-12-30T00:00:00.000Z', turn: 1, textVersion: 'v1', included: [{ id: 'fact_big', note: big }] }],
        events: [],
        logs: [],
        backups: [],
      },
    },
  })
  const first = await service.readLogsTransport({ gameId: 'game-a' })
  assert.equal(typeof first.pageToken, 'string')
  assert.equal(first.logs, undefined)
  const parts = []
  let offset = 0
  while (offset < first.length) {
    const part = service.readChunk({ gameId: 'game-a', pageToken: first.pageToken, offset })
    parts.push(part.chunk)
    offset = part.nextOffset
  }
  const payload = JSON.parse(parts.join(''))
  assert.equal(payload.recalls[0].included[0].note.length, big.length)
})

test('导出导入覆盖七类记录、关系、物品升级与已删除记录', async () => {
  const { host, setTurn } = createHost()
  const service = createMemoryService(host)
  const person = await service.saveEntity({ gameId: 'game-src', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] } })
  const place = await service.saveEntity({ gameId: 'game-src', data: { entityType: 'place', name: '霜降城' } })
  const org = await service.saveEntity({ gameId: 'game-src', data: { entityType: 'organization', name: '守夜会' } })
  await service.saveProfile({ gameId: 'game-src', data: { ownerId: person.id, category: '倾向', text: '先敲门' } })
  await service.saveView({ gameId: 'game-src', data: { ownerId: person.id, about: '北门宵禁', awareness: '知道', attitude: '相信' } })
  await service.saveRule({ gameId: 'game-src', data: { ownerId: place.id, title: '宵禁', text: '戌时关闭' } })
  const item = await service.saveItem({ gameId: 'game-src', data: { ownerId: person.id, name: '铜钥匙', quantity: '一把' } })
  await service.promote({ gameId: 'game-src', id: item.id, baseRev: 1 })
  setTurn('game-src', 1, 'v1')
  await service.saveFact({ gameId: 'game-src', data: { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [place.id] } })
  await service.saveFact({
    gameId: 'game-src',
    data: {
      category: 'relation', title: '守夜', text: '艾琳守护霜降城', relationType: '守护',
      participants: [{ entityId: person.id, role: '守护者' }, { entityId: place.id, role: '地点' }],
    },
  })
  await service.saveFact({ gameId: 'game-src', data: { category: 'base', title: '魔力来源', text: '来自古神遗骸' } })
  await service.saveEvent({
    gameId: 'game-src',
    data: { title: '夜巡', text: '艾琳夜巡北门', occurredAt: '子夜', placeId: place.id, participants: [{ entityId: person.id, role: '主体' }] },
  })
  await service.retire({ gameId: 'game-src', id: org.id, baseRev: 1 })
  const exported = await service.exportMemory({ gameId: 'game-src' })
  const exportedDoc = JSON.parse(exported.text)
  const result = await service.importMemory({ gameId: 'game-dst', text: exported.text })
  assert.equal(result.epoch, 2)
  const read = await service.read({ gameId: 'game-dst' })
  assert.deepEqual(read.store.manual.records, exportedDoc.manual.records)
  assert.equal(read.store.manual.operations.length, exportedDoc.manual.operations.length)
  assert.equal(read.store.manual.records[org.id].activeRev, null)
  assert.equal(read.store.manual.records[item.id].kind, 'entity')
})

test('§59 本局待保存修改：批量新增四类、修改、删除与临时标识映射', async () => {
  const { host } = createHost()
  const service = createMemoryService(host)
  const result = await service.localEditApply({
    gameId: 'game-a',
    operations: [
      { op: 'add', kind: 'entity', tempId: 'tmp_e', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] } },
      { op: 'add', kind: 'storyRule', tempId: 'tmp_r', data: { title: '宵禁', kind: 'runtime', text: '入夜后不能出门', trigger: '宵禁' } },
      { op: 'add', kind: 'latentSetting', data: { title: '城门戒严', text: '北门关闭', condition: '战事' } },
      { op: 'add', kind: 'presetNode', data: { title: '北门大火', text: '第三夜北门失火', timeAnchor: '第三夜', trigger: '失火' } },
      { op: 'update', kind: 'entity', id: 'tmp_e', data: { entityType: 'person', name: '艾琳·改', aliases: [] } },
    ],
  })
  assert.equal(result.applied, 5)
  assert.ok(result.ids.tmp_e.startsWith('ent_'))
  assert.ok(result.ids.tmp_r.startsWith('wrule_'))
  assert.equal(Object.keys(result.ids).length, 2)
  const state = (await service.read({ gameId: 'game-a' })).store
  const records = state.manual.records
  const entity = records[result.ids.tmp_e]
  assert.equal(entity.versions.length, 2)
  assert.equal(entity.versions.at(-1).data.name, '艾琳·改')
  const rule = records[result.ids.tmp_r]
  assert.equal(rule.kind, 'storyRule')
  assert.equal(rule.versions[0].data.kind, 'runtime')
  const latent = Object.values(records).find(record => record.kind === 'latentSetting')
  assert.equal(latent.versions[0].data.condition, '战事')
  const preset = Object.values(records).find(record => record.kind === 'presetNode')
  assert.equal(preset.versions[0].data.timeAnchor, '第三夜')
  assert.ok(state.manual.operations.some(op => op.action === 'edit' && op.targetId === result.ids.tmp_e))

  // 删除与再次新增：删除真实记录、删除同批新增后的临时记录、没有可保存变更时拒绝。
  const second = await service.localEditApply({
    gameId: 'game-a',
    operations: [
      { op: 'delete', kind: 'entity', id: result.ids.tmp_e },
      { op: 'add', kind: 'fact', tempId: 'tmp_f', data: { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [] } },
      { op: 'delete', kind: 'fact', id: 'tmp_f' },
    ],
  })
  assert.equal(second.applied, 3)
  const after = (await service.read({ gameId: 'game-a' })).store
  assert.equal(after.manual.records[result.ids.tmp_e].activeRev, null)
  assert.equal(after.manual.records[second.ids.tmp_f].activeRev, null)
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
})

test('§59 本局待保存修改：条件变体组不能新增删除，覆盖记录不能走本局新增，参数校验', async () => {
  const { host, gameData } = createHost()
  const service = createMemoryService(host)
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [{ op: 'add', kind: 'conditionGroup', data: { title: '组', cases: [] } }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [{ op: 'delete', kind: 'conditionGroup', id: 'cgroup_1' }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [{ op: 'add', kind: 'baselineOverride', data: { baselineId: 'b', kind: 'entity', recordId: 'e1', action: 'delete', data: {} } }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [{ op: 'override', kind: 'nope', baselineId: 'b', id: 'e1', data: {} }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [{ op: 'nuke', kind: 'fact', id: 'fact_1' }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )

  // 手工构造一条本局条件组（本局接口不开放新增），验证与世界书一致的字段限制。
  const root = createEmptyStore()
  addRecord(root, 'conditionGroup', {
    title: '天气', uncertain: false,
    cases: [{ id: 'case_a', text: '下雨' }, { id: 'case_b', text: '晴天' }],
  }, '2027-01-02T10:00:00.000Z', 'cgroup_local')
  gameData.set('game-a', JSON.stringify(root))
  const updated = await service.localEditApply({
    gameId: 'game-a',
    operations: [{ op: 'update', kind: 'conditionGroup', id: 'cgroup_local', data: { title: '天气改', cases: [{ id: 'case_b', text: '转晴' }] } }],
  })
  assert.equal(updated.applied, 1)
  const after = (await service.read({ gameId: 'game-a' })).store
  const group = after.manual.records.cgroup_local.versions.at(-1).data
  assert.equal(group.title, '天气改')
  assert.equal(group.cases.find(item => item.id === 'case_a').text, '下雨')
  assert.equal(group.cases.find(item => item.id === 'case_b').text, '转晴')
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [{ op: 'update', kind: 'conditionGroup', id: 'cgroup_local', data: { cases: [{ id: 'case_x', text: '新分支' }] } }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [{ op: 'update', kind: 'conditionGroup', id: 'cgroup_local', data: { cases: [{ id: 'case_a', text: '改', extra: 1 }] } }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => service.localEditApply({ gameId: 'game-a', operations: [{ op: 'update', kind: 'conditionGroup', id: 'cgroup_local', data: { text: '不允许' } }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
})

test('§59 本局覆盖与隐藏世界书基线记录：同键覆盖只留一条，可还原且不影响基线', async () => {
  const { host } = createHost()
  const service = createMemoryService(host)
  const baselineId = 'standalone:worldbooks/demo.json'
  const first = await service.localEditApply({
    gameId: 'game-a',
    operations: [
      { op: 'override', kind: 'entity', baselineId, id: 'entity_1', data: { key: 'entity_1', name: '本局改名', types: ['person'] } },
      { op: 'hide', kind: 'fact', baselineId, id: 'fact_1' },
    ],
  })
  assert.equal(first.applied, 2)
  let state = (await service.read({ gameId: 'game-a' })).store
  let overrides = Object.values(state.manual.records).filter(record => record.kind === 'baselineOverride' && record.activeRev !== null)
  assert.equal(overrides.length, 2)
  const entityOverrideEntry = Object.entries(state.manual.records)
    .find(([, record]) => record.kind === 'baselineOverride' && record.activeRev !== null && record.versions.at(-1).data.kind === 'entity')
  const entityOverride = { id: entityOverrideEntry[0], ...entityOverrideEntry[1] }
  assert.equal(entityOverride.versions.at(-1).data.recordId, 'entity_1')
  assert.equal(entityOverride.versions.at(-1).data.action, 'update')
  assert.equal(entityOverride.versions.at(-1).data.data.name, '本局改名')
  const factOverride = overrides.find(record => record.versions.at(-1).data.kind === 'fact')
  assert.equal(factOverride.versions.at(-1).data.action, 'delete')

  // 再次覆盖同一基线记录：更新同一条覆盖记录，不新增第二条。
  await service.localEditApply({
    gameId: 'game-a',
    operations: [{ op: 'override', kind: 'entity', baselineId, id: 'entity_1', data: { key: 'entity_1', name: '本局再改', types: ['person'] } }],
  })
  state = (await service.read({ gameId: 'game-a' })).store
  overrides = Object.values(state.manual.records).filter(record => record.kind === 'baselineOverride' && record.activeRev !== null)
  assert.equal(overrides.length, 2)
  const again = state.manual.records[entityOverride.id]
  assert.equal(again.versions.length, 2)
  assert.equal(again.versions.at(-1).data.data.name, '本局再改')

  // 还原基线：移除本局覆盖记录；隐藏项也可被还原成显示。
  await service.localEditApply({
    gameId: 'game-a',
    operations: [
      { op: 'restore-baseline', kind: 'entity', baselineId, id: 'entity_1' },
      { op: 'restore-baseline', kind: 'fact', baselineId, id: 'fact_1' },
      { op: 'restore-baseline', kind: 'fact', baselineId, id: 'missing' },
    ],
  })
  state = (await service.read({ gameId: 'game-a' })).store
  overrides = Object.values(state.manual.records).filter(record => record.kind === 'baselineOverride' && record.activeRev !== null)
  assert.equal(overrides.length, 0)

  // 覆盖记录随本局导出并可在另一对局导入。
  const exported = await service.exportMemory({ gameId: 'game-a' })
  const exportedDoc = JSON.parse(exported.text)
  assert.ok(Object.values(exportedDoc.manual.records).some(record => record.kind === 'baselineOverride'))
})

test('§59 本局待保存修改：同批新增的临时标识可被后续记录引用', async () => {
  const { host } = createHost()
  const service = createMemoryService(host)
  const result = await service.localEditApply({
    gameId: 'game-a',
    operations: [
      { op: 'add', kind: 'entity', tempId: 'tmp_place', data: { entityType: 'place', name: '北门', aliases: [] } },
      { op: 'add', kind: 'fact', tempId: 'tmp_fact', data: { category: 'fact', title: '宵禁', text: '戌时关闭', entityRefs: ['tmp_place'] } },
      { op: 'add', kind: 'event', data: { title: '关门', text: '戌时关门', placeId: 'tmp_place', participants: [{ entityId: 'tmp_place', role: '地点' }] } },
    ],
  })
  const state = (await service.read({ gameId: 'game-a' })).store
  const fact = state.manual.records[result.ids.tmp_fact].versions.at(-1).data
  assert.deepEqual(fact.entityRefs, [result.ids.tmp_place])
  const event = Object.values(state.manual.records).find(record => record.kind === 'event')
  assert.equal(event.versions.at(-1).data.placeId, result.ids.tmp_place)
  assert.equal(event.versions.at(-1).data.participants[0].entityId, result.ids.tmp_place)
})

test('§59 本局待保存修改临时槽：重启后恢复，确认保存、清空与删局后清理', async () => {
  const { host, pluginData, setTurn } = createHost()
  const service = createMemoryService(host)
  const operations = [
    { op: 'add', kind: 'storyRule', tempId: 'local_1', data: { title: '宵禁', kind: 'runtime', text: '入夜后不得出门', trigger: '宵禁' } },
    { op: 'update', kind: 'fact', id: 'fact_1', data: { category: 'fact', title: '改', text: '改', entityRefs: [] } },
    { op: 'override', kind: 'fact', baselineId: 'base_1', id: 'fact_1', data: { title: '覆盖' } },
    { op: 'hide', kind: 'rule', baselineId: 'base_1', id: 'rule:entry:entry:0' },
  ]
  const saved = await service.localEditPendingSave({ gameId: 'game-a', operations })
  assert.equal(saved.saved, true)
  assert.equal(saved.count, 4)
  const slot = JSON.parse(pluginData.value).localEditPending
  assert.equal(slot.gameId, 'game-a')
  assert.equal(slot.operations.length, 4)

  // 模拟重启：新服务实例仍能从插件临时槽读到当前对局的待保存修改。
  const restarted = createMemoryService(host)
  const read = await restarted.localEditPendingRead({ gameId: 'game-a' })
  assert.deepEqual(read.pending.operations, operations)
  assert.equal((await restarted.localEditPendingRead({ gameId: 'game-b' })).pending, null)

  // 格式校验：空列表、非法的动作/类型/缺少字段都拒绝。
  await assert.rejects(
    () => restarted.localEditPendingSave({ gameId: 'game-a', operations: [] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => restarted.localEditPendingSave({ gameId: 'game-a', operations: [{ op: 'add', kind: 'conditionGroup', data: { title: '组', cases: [] } }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => restarted.localEditPendingSave({ gameId: 'game-a', operations: [{ op: 'delete', kind: 'conditionGroup', id: 'cgroup_1' }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  await assert.rejects(
    () => restarted.localEditPendingSave({ gameId: 'game-a', operations: [{ op: 'override', kind: 'fact', baselineId: '', id: 'fact_1', data: {} }] }),
    error => error.code === 'INVALID_ARGUMENT',
  )

  // 清空接口只清当前对局的槽。
  assert.equal((await restarted.localEditPendingClear({ gameId: 'game-b' })).cleared, false)
  assert.equal((await restarted.localEditPendingClear({ gameId: 'game-a' })).cleared, true)
  assert.equal((await restarted.localEditPendingRead({ gameId: 'game-a' })).pending, null)

  // 确认保存（local-edit-apply）成功后清槽。
  setTurn('game-a', 1, 'v1')
  await restarted.localEditPendingSave({ gameId: 'game-a', operations })
  await restarted.localEditApply({ gameId: 'game-a', operations: [{ op: 'add', kind: 'storyRule', data: { title: '规则', kind: 'runtime', text: '正文' } }] })
  assert.equal((await restarted.localEditPendingRead({ gameId: 'game-a' })).pending, null)

  // 删局时清理临时槽。
  await restarted.localEditPendingSave({ gameId: 'game-a', operations })
  await restarted.forgetGame('game-a')
  assert.equal(JSON.parse(pluginData.value).localEditPending, null)
})

test('§59 召回以记忆页数据为准：世界书基线参与召回并随本局覆盖与隐藏变化', async () => {
  const { host, pluginData, setTurn } = createHost()
  const plugin = createEmptyPluginData()
  const source = { kind: 'standalone', path: 'worldbooks/recall.json' }
  const parsed = {
    entities: [
      { key: 'person:艾琳', entityType: 'person', name: '艾琳', aliases: ['小艾'], note: '', sources: ['entry:0'], uncertain: false },
      { key: 'place:霜降城', entityType: 'place', name: '霜降城', aliases: ['北城'], note: '', sources: ['entry:0'], uncertain: false },
    ],
    facts: [
      { id: 'fact_gate', category: 'fact', title: '北门宵禁', text: '戌时后北门关闭', entityRefs: ['place:霜降城'], participants: [], sources: ['entry:0'], uncertain: false },
    ],
    events: [], roleViews: [], latentSettings: [], presetNodes: [], conditionGroups: [],
  }
  const { baseline } = addWorldbookVersion(plugin.worldbooks, {
    source,
    name: '召回书',
    book: { name: '召回书', source, entries: [] },
    parsed,
    report: { counts: { entities: 2, facts: 1 }, unresolved: [], uncertain: [], conditionalUntriggered: [] },
    rules: [{ id: 'rule:entry:entry:0', title: '守夜规则', kind: 'entry', text: '入夜后不得靠近北门', trigger: '' }],
    at: '2027-01-01T00:00:00.000Z',
  })
  pluginData.value = JSON.stringify(plugin)
  const service = createMemoryService(host)
  setTurn('game-a', 1, 'v1')

  let text = await service.recallText({ gameId: 'game-a', input: '我去北城' })
  assert.match(text, /北门宵禁：戌时后北门关闭/)
  assert.doesNotMatch(text, /守夜规则/)

  // 隐藏北门宵禁、覆盖守夜规则：召回以本局最新记忆为准。
  await service.localEditApply({
    gameId: 'game-a',
    operations: [
      { op: 'hide', kind: 'fact', baselineId: baseline.id, id: 'fact_gate' },
      {
        op: 'override', kind: 'rule', baselineId: baseline.id, id: 'rule:entry:entry:0',
        data: { id: 'rule:entry:entry:0', title: '守夜规则', kind: 'entry', text: '入夜后不得靠近北门（本局修订）', trigger: '', sources: [] },
      },
    ],
  })
  text = await service.recallText({ gameId: 'game-a', input: '我去北城，守夜规则是什么' })
  assert.doesNotMatch(text, /北门宵禁/)
  assert.match(text, /规则·守夜规则：入夜后不得靠近北门（本局修订）/)

  // 还原基线后恢复原内容。
  await service.localEditApply({
    gameId: 'game-a',
    operations: [
      { op: 'restore-baseline', kind: 'fact', baselineId: baseline.id, id: 'fact_gate' },
      { op: 'restore-baseline', kind: 'rule', baselineId: baseline.id, id: 'rule:entry:entry:0' },
    ],
  })
  text = await service.recallText({ gameId: 'game-a', input: '我去北城' })
  assert.match(text, /北门宵禁：戌时后北门关闭/)
  // 世界书基线本身未被本局覆盖改动。
  const stored = JSON.parse(pluginData.value).worldbooks.baselines[baseline.id].versions[0]
  assert.equal(stored.parsed.facts[0].title, '北门宵禁')
  assert.equal(stored.rules[0].text, '入夜后不得靠近北门')
})
