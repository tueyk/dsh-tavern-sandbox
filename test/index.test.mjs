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
      const generating = st.generating === true
      const settling = st.settling === true
      return {
        turn: st.turn, textVersion: keyFor(gameId, st.turn), settled: st.settled, greeting: st.greeting,
        generating, settling, busy: st.busy === true || generating || settling,
      }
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
  return { host, setTurn, pluginData, removedHandlers }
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
    'dsh-tavern-sandbox/export-memory',
    'dsh-tavern-sandbox/import-memory',
    'dsh-tavern-sandbox/list-backups',
    'dsh-tavern-sandbox/local-edit-apply',
    'dsh-tavern-sandbox/local-edit-pending-clear',
    'dsh-tavern-sandbox/local-edit-pending-read',
    'dsh-tavern-sandbox/local-edit-pending-save',
    'dsh-tavern-sandbox/promote-item',
    'dsh-tavern-sandbox/read',
    'dsh-tavern-sandbox/read-chunk',
    'dsh-tavern-sandbox/read-end',
    'dsh-tavern-sandbox/read-logs',
    'dsh-tavern-sandbox/recall-debug',
    'dsh-tavern-sandbox/report-error',
    'dsh-tavern-sandbox/restore',
    'dsh-tavern-sandbox/restore-backup',
    'dsh-tavern-sandbox/retire',
    'dsh-tavern-sandbox/save-entity',
    'dsh-tavern-sandbox/save-event',
    'dsh-tavern-sandbox/save-fact',
    'dsh-tavern-sandbox/save-item',
    'dsh-tavern-sandbox/save-profile',
    'dsh-tavern-sandbox/save-rule',
    'dsh-tavern-sandbox/save-view',
    'dsh-tavern-sandbox/status',
    'dsh-tavern-sandbox/worldbook-active',
    'dsh-tavern-sandbox/worldbook-agent-apply',
    'dsh-tavern-sandbox/worldbook-agent-cancel',
    'dsh-tavern-sandbox/worldbook-agent-current',
    'dsh-tavern-sandbox/worldbook-agent-discard',
    'dsh-tavern-sandbox/worldbook-agent-draft',
    'dsh-tavern-sandbox/worldbook-agent-start',
    'dsh-tavern-sandbox/worldbook-agent-status',
    'dsh-tavern-sandbox/worldbook-cancel',
    'dsh-tavern-sandbox/worldbook-catalog',
    'dsh-tavern-sandbox/worldbook-commit',
    'dsh-tavern-sandbox/worldbook-diff',
    'dsh-tavern-sandbox/worldbook-direct',
    'dsh-tavern-sandbox/worldbook-draft-current',
    'dsh-tavern-sandbox/worldbook-edit-apply',
    'dsh-tavern-sandbox/worldbook-edit-pending-clear',
    'dsh-tavern-sandbox/worldbook-edit-pending-read',
    'dsh-tavern-sandbox/worldbook-edit-pending-save',
    'dsh-tavern-sandbox/worldbook-edit-preview',
    'dsh-tavern-sandbox/worldbook-inject-rule',
    'dsh-tavern-sandbox/worldbook-issue-review',
    'dsh-tavern-sandbox/worldbook-list',
    'dsh-tavern-sandbox/worldbook-model-check-current',
    'dsh-tavern-sandbox/worldbook-model-check-start',
    'dsh-tavern-sandbox/worldbook-model-check-status',
    'dsh-tavern-sandbox/worldbook-model-repair-apply',
    'dsh-tavern-sandbox/worldbook-model-repair-plan',
    'dsh-tavern-sandbox/worldbook-parse',
    'dsh-tavern-sandbox/worldbook-parse-result',
    'dsh-tavern-sandbox/worldbook-parse-start',
    'dsh-tavern-sandbox/worldbook-parse-status',
    'dsh-tavern-sandbox/worldbook-prepare',
    'dsh-tavern-sandbox/worldbook-prepare-missing',
    'dsh-tavern-sandbox/worldbook-quality',
    'dsh-tavern-sandbox/worldbook-read',
    'dsh-tavern-sandbox/worldbook-repair-dedupe',
    'dsh-tavern-sandbox/worldbook-repair-link-roleviews',
    'dsh-tavern-sandbox/worldbook-repair-merge-entities',
    'dsh-tavern-sandbox/worldbook-repair-reclassify',
    'dsh-tavern-sandbox/worldbook-restore',
    'dsh-tavern-sandbox/worldbook-save-settings',
    'dsh-tavern-sandbox/worldbook-settings',
  ])
  assert.equal(sections.length, 9)
  const memorySection = sections.find(section => section.name === 'sandbox-memory')
  assert.ok(memorySection)
  assert.equal(memorySection.writingReference, true)
  assert.equal(typeof memorySection.text, 'function')
  const ruleSections = sections.filter(section => section.name.startsWith('sandbox-worldbook-rules-'))
  assert.equal(ruleSections.length, 8)
  assert.ok(ruleSections.every(section => section.position === 'last'
    && section.writingReference === true
    && typeof section.text === 'function'))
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
  assert.equal(sections.length, 9)
  const memorySection = sections.find(section => section.name === 'sandbox-memory')
  const text = await memorySection.text({ gameId: 'game-a', turn: 2, input: '然后呢' })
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
  const memorySection = sections.find(section => section.name === 'sandbox-memory')
  assert.equal(await memorySection.text({ gameId: 'game-a', input: '随便' }), '')
  const debug = await handles.get('dsh-tavern-sandbox/recall-debug')({ gameId: 'game-a' })
  assert.match(debug.error, /broken store/)
})

test('入口处理器失败写入 error 级运行日志（含玩家侧校验失败）', async () => {
  const handles = new Map()
  const { host, pluginData } = createHost({
    handle: (route, handler) => handles.set(route, handler),
    turnSection: () => {},
  })
  apply({ tavern: host })
  await assert.rejects(
    () => handles.get('dsh-tavern-sandbox/save-entity')({ gameId: 'game-a', data: { entityType: 'person', name: '' } }),
    error => error.code === 'INVALID_ARGUMENT',
  )
  const plugin = JSON.parse(pluginData.value)
  assert.equal(plugin.games['game-a'].logs.length, 1)
  assert.equal(plugin.games['game-a'].logs[0].level, 'error')
  assert.equal(plugin.games['game-a'].logs[0].category, 'save-entity')
  assert.match(plugin.games['game-a'].logs[0].message, /不能为空/)
  assert.ok(plugin.games['game-a'].logs[0].at)
  const recorded = await handles.get('dsh-tavern-sandbox/report-error')({
    gameId: 'game-a', category: 'page-chunk', message: '读取分页数据不完整',
  })
  assert.equal(recorded.recorded, true)
  const after = JSON.parse(pluginData.value)
  assert.equal(after.games['game-a'].logs.length, 2)
  assert.equal(after.games['game-a'].logs[1].level, 'error')
  assert.equal(after.games['game-a'].logs[1].category, 'page-chunk')
})

test('宿主缺插件数据或删局接口时阻塞；删局通知会清理日志与备份', async () => {
  const handles = new Map()
  const { host, pluginData, removedHandlers } = createHost({
    handle: (route, handler) => handles.set(route, handler),
    turnSection: () => {},
  })
  apply({ tavern: host })
  const exported = await handles.get('dsh-tavern-sandbox/export-memory')({ gameId: 'game-a' })
  assert.equal(typeof exported.text, 'string')
  const imported = await handles.get('dsh-tavern-sandbox/import-memory')({ gameId: 'game-a', text: exported.text })
  assert.equal(imported.epoch, 2)
  let plugin = JSON.parse(pluginData.value)
  assert.equal(plugin.games['game-a'].backups.length, 1)
  assert.ok(plugin.games['game-a'].events.some(event => event.action === 'export' && event.ok === true))
  assert.ok(plugin.games['game-a'].events.some(event => event.action === 'import' && event.ok === true))
  assert.equal(removedHandlers.length, 1)
  await removedHandlers[0]({ gameId: 'game-a' })
  plugin = JSON.parse(pluginData.value)
  assert.equal(plugin.games['game-a'], undefined)

  const missing = createHost({
    handle: () => {},
    readPluginData: undefined,
    savePluginData: undefined,
    onGameRemoved: undefined,
  })
  const missingHandles = new Map()
  apply({ tavern: { ...missing.host, handle: (route, handler) => missingHandles.set(route, handler) } })
  const status = await missingHandles.get('dsh-tavern-sandbox/status')({})
  assert.equal(status.ok, false)
  assert.ok(status.missing.includes('readPluginData'))
  assert.ok(status.missing.includes('savePluginData'))
  assert.ok(status.missing.includes('onGameRemoved'))
})

test('llm 只通过动态 inject 获取；opencode 会话头只补世界书自己的请求', async () => {
  const handles = new Map()
  const { host } = createHost({
    handle: (route, handler) => handles.set(route, handler),
    turnSection: () => {},
  })
  const injectCalls = []
  const listeners = []
  const target = {
    tavern: host,
    inject(deps, callback) {
      injectCalls.push({ deps, callback })
      return () => {}
    },
    on(event, listener, options) {
      listeners.push({ event, listener, options })
    },
  }
  const ctx = new Proxy(target, {
    get(object, prop, receiver) {
      if (prop in object) return Reflect.get(object, prop, receiver)
      if (prop === 'then') return undefined
      throw new Error(`cannot get property "${String(prop)}" without inject`)
    },
  })
  assert.doesNotThrow(() => apply(ctx))
  assert.deepEqual(injectCalls[0]?.deps, ['llm'])
  const status = await handles.get('dsh-tavern-sandbox/status')({})
  assert.equal(status.ok, true)
  assert.equal(status.worldbook.model, false)
  const fakeLlm = { stream() {} }
  const dispose = injectCalls[0].callback({ llm: fakeLlm })
  assert.equal(typeof dispose, 'function')
  dispose()

  const requestListener = listeners.find(row => row.event === 'llm-pi-ai/request-headers')
  assert.equal(typeof requestListener?.listener, 'function')
  assert.equal(requestListener?.options?.global, true)
  const request = {
    sessionId: 'tavern-sandbox-worldbook:game-a:run-1',
    provider: 'opencode-joueyk',
    baseURL: 'https://opencode.ai/zen/go/v1',
  }
  const headers = new Headers()
  const returned = requestListener.listener(request, headers, () => headers)
  assert.equal(returned.get('x-opencode-session'), request.sessionId)
  const providerOnlyHeaders = new Headers()
  requestListener.listener({ ...request, baseURL: 'http://127.0.0.1:9' }, providerOnlyHeaders, () => providerOnlyHeaders)
  assert.equal(providerOnlyHeaders.get('x-opencode-session'), request.sessionId)
  const otherHeaders = new Headers()
  requestListener.listener({ ...request, sessionId: 'some-other-session' }, otherHeaders, () => otherHeaders)
  assert.equal(otherHeaders.get('x-opencode-session'), null)
  const existingHeaders = new Headers({ 'x-opencode-session': 'existing' })
  requestListener.listener(request, existingHeaders, () => existingHeaders)
  assert.equal(existingHeaders.get('x-opencode-session'), 'existing')
  for (const prefix of [
    'tavern-sandbox-worldbook-check:game-a:run-1',
    'tavern-sandbox-worldbook-repair:game-a:run-1',
    'tavern-sandbox-worldbook-reconcile:game-a:run-1',
  ]) {
    const headers = new Headers()
    requestListener.listener({ ...request, sessionId: prefix }, headers, () => headers)
    assert.equal(headers.get('x-opencode-session'), prefix)
  }
})
