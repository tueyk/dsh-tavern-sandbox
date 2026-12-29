import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, name } from '../index.mjs'

test('宿主入口注册处理器与轮次注入，不注册 promptSection', () => {
  assert.equal(name, 'dsh-tavern-sandbox')
  const handles = new Map()
  const sections = []
  const promptSections = []
  const tavern = {
    apiVersion: 2,
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    promptSection: options => promptSections.push(options),
    readGameData: async () => null,
    saveGameData: async () => {},
    getHistory: async () => [],
    getTurnState: async () => ({ turn: 0 }),
  }
  apply({ tavern })
  assert.deepEqual([...handles.keys()].sort(), [
    'dsh-tavern-sandbox/draft-begin',
    'dsh-tavern-sandbox/draft-cancel',
    'dsh-tavern-sandbox/draft-chunk',
    'dsh-tavern-sandbox/draft-commit',
    'dsh-tavern-sandbox/read',
    'dsh-tavern-sandbox/read-chunk',
    'dsh-tavern-sandbox/read-end',
    'dsh-tavern-sandbox/recall-debug',
    'dsh-tavern-sandbox/restore',
    'dsh-tavern-sandbox/retire',
    'dsh-tavern-sandbox/save-entity',
    'dsh-tavern-sandbox/save-fact',
    'dsh-tavern-sandbox/save-profile',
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
  const tavern = {
    apiVersion: 2,
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    readGameData: async () => null,
    saveGameData: async () => {},
    getHistory: async () => [],
    // getTurnState 缺失
  }
  apply({ tavern })
  assert.equal(sections.length, 0)
  const status = await handles.get('dsh-tavern-sandbox/status')({})
  assert.equal(status.ok, false)
  assert.deepEqual(status.missing, ['getTurnState'])
})

test('轮次注入回调读取当前输入与最近楼层并返回召回文本，记录随调试可查', async () => {
  const handles = new Map()
  const sections = []
  const data = new Map()
  const tavern = {
    apiVersion: 2,
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    readGameData: async ({ gameId }) => data.has(gameId) ? JSON.parse(data.get(gameId)) : null,
    saveGameData: async ({ gameId, data: value }) => { data.set(gameId, JSON.stringify(value)) },
    getHistory: async () => [{ turn: 1, input: '小艾来敲门', text: '小艾站在门口。' }],
    getTurnState: async () => ({ turn: 2, textVersion: 'v2', settled: true }),
  }
  apply({ tavern })
  const entity = await handles.get('dsh-tavern-sandbox/save-entity')({
    gameId: 'game-a', data: { entityType: 'person', name: '艾琳', aliases: ['小艾'] },
  })
  await handles.get('dsh-tavern-sandbox/save-fact')({
    gameId: 'game-a', data: { title: '敲门', text: '开锁前先敲门', entityRefs: [entity.id] },
  })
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
  const tavern = {
    apiVersion: 2,
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    readGameData: async () => { throw new Error('broken store') },
    saveGameData: async () => {},
    getHistory: async () => [],
    getTurnState: async () => ({ turn: 1 }),
  }
  apply({ tavern })
  assert.equal(await sections[0].text({ gameId: 'game-a', input: '随便' }), '')
  const debug = await handles.get('dsh-tavern-sandbox/recall-debug')({ gameId: 'game-a' })
  assert.match(debug.error, /broken store/)
})
