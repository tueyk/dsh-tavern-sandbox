import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, name } from '../index.mjs'

function createHost(overrides = {}) {
  const gameData = new Map()
  const turns = new Map()
  const keys = new Map()
  const state = new Map()
  const keyFor = (gameId, turn) => keys.get(gameId)?.get(turn) ?? null
  const host = {
    apiVersion: 2,
    capabilities: { turnDataPage: 1 },
    handle: () => {},
    turnSection: () => {},
    promptSection: () => { throw new Error('不应注册 promptSection') },
    readGameData: async ({ gameId }) => gameData.has(gameId) ? JSON.parse(gameData.get(gameId)) : null,
    saveGameData: async ({ gameId, data }) => { gameData.set(gameId, JSON.stringify(data)) },
    getTurnState: async ({ gameId }) => {
      const st = state.get(gameId) || { turn: 0, settled: false, greeting: false }
      return { turn: st.turn, textVersion: keyFor(gameId, st.turn), settled: st.settled, greeting: st.greeting }
    },
    saveTurnData: async ({ gameId, turn, textVersion, data }) => {
      if (Buffer.byteLength(JSON.stringify(data)) > 64 * 1024) throw new Error('data 不能超过 64 KB')
      const list = turns.get(gameId) || []
      const key = keyFor(gameId, turn)
      const existing = list.find(row => row.turn === turn && row.key === key)
      if (existing) existing.data = JSON.parse(JSON.stringify(data))
      else list.push({ turn, key, data: JSON.parse(JSON.stringify(data)) })
      turns.set(gameId, list)
      return { turn, textVersion }
    },
    listTurnData: async ({ gameId, turn, textVersion, from = 1, to = turn, limit = 20, cursor }) => {
      const st = state.get(gameId)
      if (!st || st.turn !== turn || keyFor(gameId, turn) !== textVersion) {
        throw Object.assign(new Error('stale'), { code: 'TAVERN_PLUGIN_STALE_VERSION' })
      }
      const through = st.settled ? turn : Math.max(0, turn - 1)
      const start = cursor ? cursor.offset : 0
      const all = (turns.get(gameId) || [])
        .filter(row => row.turn >= from && row.turn <= Math.min(to, through) && keyFor(gameId, row.turn) === row.key)
        .sort((a, b) => b.turn - a.turn)
      return {
        records: all.slice(start, start + limit).map(row => ({ turn: row.turn, textVersion: row.key, data: JSON.parse(JSON.stringify(row.data)) })),
        nextCursor: start + limit < all.length ? { offset: start + limit } : null,
      }
    },
    getHistory: async () => [{ turn: 1, input: '小艾来敲门', text: '小艾站在门口。' }],
    ...overrides,
  }
  const setTurn = (gameId, turn, key, { settled = true, greeting = false } = {}) => {
    state.set(gameId, { turn, settled, greeting })
    if (!keys.has(gameId)) keys.set(gameId, new Map())
    keys.get(gameId).set(turn, key)
  }
  return { host, setTurn }
}

test('宿主入口注册处理器与轮次注入，不注册 promptSection', () => {
  assert.equal(name, 'dsh-tavern-sandbox')
  const handles = new Map()
  const sections = []
  const promptSections = []
  const { host } = createHost({
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    promptSection: options => promptSections.push(options),
  })
  apply({ tavern: host })
  assert.deepEqual([...handles.keys()].sort(), [
    'dsh-tavern-sandbox/draft-begin',
    'dsh-tavern-sandbox/draft-cancel',
    'dsh-tavern-sandbox/draft-chunk',
    'dsh-tavern-sandbox/draft-commit',
    'dsh-tavern-sandbox/promote-item',
    'dsh-tavern-sandbox/read',
    'dsh-tavern-sandbox/read-chunk',
    'dsh-tavern-sandbox/read-end',
    'dsh-tavern-sandbox/recall-debug',
    'dsh-tavern-sandbox/restore',
    'dsh-tavern-sandbox/retire',
    'dsh-tavern-sandbox/save-entity',
    'dsh-tavern-sandbox/save-event',
    'dsh-tavern-sandbox/save-fact',
    'dsh-tavern-sandbox/save-item',
    'dsh-tavern-sandbox/save-profile',
    'dsh-tavern-sandbox/save-rule',
    'dsh-tavern-sandbox/save-view',
    'dsh-tavern-sandbox/status',
  ])
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'sandbox-memory')
  assert.equal(typeof sections[0].text, 'function')
  assert.equal(promptSections.length, 0)
})

test('宿主能力不全时 status 可读，但不注册轮次注入', async () => {
  const handles = new Map()
  const sections = []
  const { host } = createHost({
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    getTurnState: undefined,
  })
  apply({ tavern: host })
  assert.equal(sections.length, 0)
  const status = await handles.get('dsh-tavern-sandbox/status')({})
  assert.equal(status.ok, false)
  assert.deepEqual(status.missing, ['getTurnState'])
})

test('轮次注入回调读取当前输入与最近楼层并返回召回文本，记录随调试可查', async () => {
  const handles = new Map()
  const sections = []
  const { host, setTurn } = createHost({
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
  })
  apply({ tavern: host })
  const entity = await handles.get('dsh-tavern-sandbox/save-entity')({
    gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] },
  })
  await handles.get('dsh-tavern-sandbox/save-fact')({
    gameId: 'game-a', data: { category: 'fact', title: '敲门', text: '开锁前先敲门', entityRefs: [entity.id] },
  })
  setTurn('game-a', 2, 'v2')
  assert.equal(sections.length, 1)
  const text = await sections[0].text({ gameId: 'game-a', turn: 2, input: '然后呢' })
  assert.equal(text, '<沙盒记忆>\n【世界事实／设定】\n- 敲门：开锁前先敲门\n</沙盒记忆>')
  const debug = await handles.get('dsh-tavern-sandbox/recall-debug')({ gameId: 'game-a' })
  assert.equal(debug.turn, 2)
  assert.equal(debug.textVersion, 'v2')
  assert.equal(debug.historyTurns, 1)
})

test('轮次注入回调失败时返回空字符串，不影响正文', async () => {
  const handles = new Map()
  const sections = []
  const { host } = createHost({
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    readGameData: async () => { throw new Error('broken store') },
  })
  apply({ tavern: host })
  assert.equal(await sections[0].text({ gameId: 'game-a', input: '随便' }), '')
  const debug = await handles.get('dsh-tavern-sandbox/recall-debug')({ gameId: 'game-a' })
  assert.match(debug.error, /broken store/)
})
