import test from 'node:test'
import assert from 'node:assert/strict'
import { createMemoryService } from '../lib/service.mjs'
import { normalizeWorldbooks } from '../lib/worldbook.mjs'

const EXTRA_SOURCE = { kind: 'standalone', path: 'worldbooks/logs.json' }

const waitFor = async (check, timeout = 5000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    const value = await check()
    if (value) return value
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('waitFor 超时')
}

function entry(ref, content, extra = {}) {
  return {
    uid: ref,
    ref,
    title: extra.title || '条目',
    comment: extra.title || '条目',
    enabled: extra.enabled !== false,
    constant: false,
    content,
    primaryKeys: extra.keys || [],
    secondaryKeys: [],
    order: 100,
    position: 'before_char',
    depth: 4,
    role: 'system',
    source: EXTRA_SOURCE,
    revision: 'r1',
  }
}

function createLogHost(entries) {
  const pluginData = { value: null }
  const noop = async () => {}
  const host = {
    apiVersion: 2,
    capabilities: { turnDataPage: 1, boundWorldbookEntries: 1 },
    async listWorldbooks() { return { standalone: [], embedded: [] } },
    async readWorldbook(query = {}) {
      if (query.path === EXTRA_SOURCE.path) {
        return { source: EXTRA_SOURCE, name: '日志书', revision: 'r1', globalEnabled: false, entries }
      }
      throw Object.assign(new Error('not found'), { code: 'TAVERN_PLUGIN_NOT_FOUND' })
    },
    async getGameCardId() { return '' },
    async getCard() { return {} },
    worldbook: { async listEntries() { return [] } },
    async backgroundModel() { return { provider: 'test-provider', model: 'test-model' } },
    async readPluginData() { return pluginData.value == null ? null : JSON.parse(pluginData.value) },
    async savePluginData({ data }) { pluginData.value = data == null ? null : JSON.stringify(data) },
    readGameData: noop,
    saveGameData: noop,
    saveTurnData: noop,
    listTurnData: noop,
    turnSection() { return () => {} },
    getHistory: async () => [],
    getTurnState: async () => null,
    onGameRemoved() { return () => {} },
  }
  const state = { mode: 'parse', calls: 0 }
  async function* stream(request) {
    state.calls += 1
    if (state.mode === 'check' || state.mode === 'repair-empty') {
      yield { type: 'text-delta', text: '{}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const prompt = request.messages?.[0]?.content?.[0]?.text || ''
    if (String(request.system || '').includes('跨批汇总核对')) {
      yield { type: 'text-delta', text: JSON.stringify({ entityMerges: [], recordMerges: [], conflicts: [] }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const match = prompt.match(/entry:(\d+)/)
    const ref = match ? `entry:${match[1]}` : 'entry:0'
    yield {
      type: 'text-delta',
      text: JSON.stringify({
        facts: [{ category: 'fact', title: '模型标题', text: '模型正文不应进日志', sources: [ref] }],
      }),
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  return { host, pluginData, llm: { stream }, state }
}

const messagesOf = async (service, gameId = 'game-a') => {
  const payload = await service.readLogs({ gameId })
  return payload.logs.map(item => item.message)
}

test('世界书解析日志：批次、阶段切换、跨批核对、收尾、完成、确认导入都有进度数字', async () => {
  const entries = Array.from({ length: 41 }, (_, index) =>
    entry(`entry:${index}`, `第 ${index} 条并发原文，不应进日志。`, { title: `条目 ${index}` }))
  const { host, pluginData, llm } = createLogHost(entries)
  llm.stream = async function* (request) {
    const prompt = request.messages?.[0]?.content?.[0]?.text || ''
    if (String(request.system || '').includes('跨批汇总核对')) {
      yield { type: 'text-delta', text: JSON.stringify({ entityMerges: [], recordMerges: [], conflicts: [] }) }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    const match = prompt.match(/entry:(\d+)/)
    const ref = match ? `entry:${match[1]}` : 'entry:0'
    const facts = Array.from({ length: 25 }, (_, index) => ({
      category: 'fact',
      title: `模型标题${ref}-${index}`,
      text: `模型正文不应进日志${ref}-${index}。`.repeat(8),
      sources: [ref],
    }))
    yield { type: 'text-delta', text: JSON.stringify({ facts }) }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  const service = createMemoryService(host, { getLlm: () => llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  const messages = await messagesOf(service)
  assert.ok(messages.some(text => /^准备世界书「日志书」：41 条，启用 41 条，额外导入$/.test(text)))
  assert.ok(messages.some(text => /^开始解析世界书「日志书」：41 条，3 批，并发 2，输入预算 \d+K token$/.test(text)))
  assert.ok(messages.some(text => /^批次 1\/3 完成（已 1\/3 批，20\/41 条，本批 20 条）：实体 0，事实 25，事件 0，规则 0，未解析 0$/.test(text)))
  assert.ok(messages.some(text => /^批次 3\/3 完成（已 3\/3 批，41\/41 条，本批 1 条）：/.test(text)))
  assert.ok(messages.some(text => /^阶段切换：世界书「日志书」批次解析完成（3\/3 批，41\/41 条），进入跨批核对$/.test(text)))
  assert.ok(messages.some(text => /^开始跨批核对「日志书」：候选 75 条（实体 0、事实 75、事件 0、条件设定 0、预设节点 0、角色视角 0），分 \d+ 块$/.test(text)))
  assert.ok(messages.some(text => /^跨批核对 1\/\d+ 开始：调用模型核对本块候选$/.test(text)))
  assert.ok(messages.some(text => /^跨批核对 1\/\d+ 完成（已 1\/\d+ 块）：实体合并建议 0，记录合并建议 0，冲突 0$/.test(text)))
  assert.ok(messages.some(text => /^跨批核对 2\/\d+ 开始：调用模型核对本块候选$/.test(text)))
  assert.ok(messages.some(text => /^跨批核对 2\/\d+ 完成（已 2\/\d+ 块）：实体合并建议 0，记录合并建议 0，冲突 0$/.test(text)))
  assert.ok(messages.some(text => /^跨批核对完成「日志书」：\d+\/\d+ 块，进入收尾合并$/.test(text)))
  assert.ok(messages.some(text => /^收尾合并「日志书」：应用 \d+ 块跨批核对；实体 \d+→\d+，事实 \d+→\d+，事件 \d+→\d+，未解析 \d+→\d+$/.test(text)))
  assert.ok(messages.some(text => /^世界书解析完成「日志书」：实体 0，事实 75，事件 0，规则\/机制 0，未解析 75；批次 3\/3，跨批核对 \d+ 块，Agent 整理 \d+ 条（待人工 \d+），耗时 \d+\.\d 秒$/.test(text)))
  assert.equal(parsed.report.counts.facts, 75)
  // 日志只含计数与阶段，不输出模型原文或候选内容。
  assert.ok(!messages.some(text => text.includes('不应进日志') || text.includes('模型正文') || text.includes('模型标题')))

  await service.worldbookCommit({ gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: parsed.parsed } })
  const afterCommit = await messagesOf(service)
  assert.ok(afterCommit.some(text => /^确认导入世界书「日志书」：版本 v1，条目 41 条，实体 0，事实 75，事件 0，规则\/机制 0，未解析 75$/.test(text)))
  assert.ok(afterCommit.some(text => /^恢复世界书/.test(text)) === false)
  const stored = normalizeWorldbooks(JSON.parse(pluginData.value).worldbooks, { strict: true })
  assert.equal(stored.baselines['standalone:worldbooks/logs.json'].versions.length, 1)
})

test('世界书解析日志：取消与失败带阶段和进度，检查点恢复日志可读', async () => {
  const entries = Array.from({ length: 41 }, (_, index) =>
    entry(`entry:${index}`, `第 ${index} 条取消原文。`, { title: `条目 ${index}` }))
  const { host, llm } = createLogHost(entries)
  let releaseHanging
  const originalStream = llm.stream
  let calls = 0
  llm.stream = async function* (request) {
    calls += 1
    if (calls === 2) {
      await new Promise(resolve => { releaseHanging = resolve })
      yield { type: 'text-delta', text: '{}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield* originalStream(request)
  }
  const service = createMemoryService(host, { getLlm: () => llm })
  await service.worldbookSaveSettings({ gameId: 'game-a', parseConcurrency: 1 })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await service.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  await waitFor(async () => (await service.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })).batchesDone >= 1)
  await service.worldbookCancel({ gameId: 'game-a', draftId: prepared.draftId })
  const messages = await messagesOf(service)
  assert.ok(messages.some(text => /^取消世界书解析「日志书」：停在批次解析阶段，已放弃 1\/3 批进度，正在进行的模型调用将停止$/.test(text)))
  releaseHanging()
  await new Promise(resolve => setTimeout(resolve, 30))
})

test('世界书解析日志：检查点恢复与继续解析带已完成批次', async () => {
  const entries = Array.from({ length: 41 }, (_, index) =>
    entry(`entry:${index}`, `第 ${index} 条恢复原文。`, { title: `条目 ${index}` }))
  const { host, llm, state } = createLogHost(entries)
  let releaseHanging
  const originalStream = llm.stream
  let calls = 0
  llm.stream = async function* (request) {
    calls += 1
    if (calls === 1) {
      const prompt = request.messages?.[0]?.content?.[0]?.text || ''
      const match = prompt.match(/entry:(\d+)/)
      yield {
        type: 'text-delta',
        text: JSON.stringify({
          facts: [{ category: 'fact', title: '模型标题', text: '模型正文', sources: [match ? `entry:${match[1]}` : 'entry:0'] }],
        }),
      }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    if (calls === 2) {
      await new Promise(resolve => { releaseHanging = resolve })
      yield { type: 'text-delta', text: '{}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield* originalStream(request)
  }
  const first = createMemoryService(host, { getLlm: () => llm })
  await first.worldbookSaveSettings({ gameId: 'game-a', parseConcurrency: 1 })
  const prepared = await first.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await first.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  await waitFor(async () => (await first.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })).batchesDone >= 1)
  // 模拟插件重启：新服务实例从已保存检查点恢复草稿。
  const second = createMemoryService(host, { getLlm: () => llm })
  const current = await second.worldbookDraftCurrent({ gameId: 'game-a' })
  assert.equal(current.parse?.status, 'paused')
  assert.equal(current.parse?.batchesDone, 1)
  const resumeMessages = await messagesOf(second)
  assert.ok(resumeMessages.some(text => /^从检查点恢复世界书解析「日志书」：已暂停于批次解析阶段，已完成 1\/3 批、核对结果 0 块，待继续$/.test(text)))
  await second.worldbookParseStart({ gameId: 'game-a', draftId: prepared.draftId })
  const continueMessages = await messagesOf(second)
  assert.ok(continueMessages.some(text => /^继续解析世界书「日志书」：阶段 批次解析，已完成 1\/3 批（20\/41 条），继续剩余步骤$/.test(text)))
  releaseHanging()
  await waitFor(async () => (await second.worldbookParseStatus({ gameId: 'game-a', draftId: prepared.draftId })).status === 'succeeded')
})

test('世界书模型检查与修复日志：阶段批次与结果计数', async () => {
  const entries = [
    entry('entry:0', '旧城在河边。守夜会守北门。', { title: '旧城' }),
  ]
  const { host, llm, state } = createLogHost(entries)
  const service = createMemoryService(host, { getLlm: () => llm })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  const parsed = await service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId })
  await service.worldbookCommit({ gameId: 'game-a', draftId: prepared.draftId, preview: { parsed: parsed.parsed } })
  const id = 'standalone:worldbooks/logs.json'

  state.mode = 'check'
  const started = await service.worldbookModelCheckStart({ gameId: 'game-a', id })
  await waitFor(async () => (await service.worldbookModelCheckStatus({ gameId: 'game-a', taskId: started.taskId })).status === 'succeeded')
  const checkMessages = await messagesOf(service)
  assert.ok(checkMessages.some(text => /^模型检查「日志书」v1 候选检查：候选 \d+ 条，分 \d+ 批（最多并发 \d+）$/.test(text)))
  assert.ok(checkMessages.some(text => /^模型检查「日志书」v1 候选检查完成：\d+\/\d+ 批，有判断的候选 0\/\d+ 条，问题线索 0 条$/.test(text)))
  assert.ok(checkMessages.some(text => /^模型检查「日志书」v1 目录扫描完成：\d+ 批、\d+ 条目录记录，跨批聚类 0 组$/.test(text)))
  assert.ok(checkMessages.some(text => /^模型检查「日志书」v1 聚类核验完成：\d+ 批、0 组$/.test(text)))
  assert.ok(checkMessages.some(text => /^模型检查「日志书」v1 语义扫描完成：\d+ 批、\d+ 条记录$/.test(text)))
  assert.ok(checkMessages.some(text => /^模型检查世界书「日志书」v1 完成：问题 0 条（高 0），候选判断 0 条，跨批聚类 0 组，耗时 \d+\.\d 秒$/.test(text)))

  state.mode = 'repair-empty'
  await assert.rejects(
    () => service.worldbookModelRepairPlan({ gameId: 'game-a', id }),
    error => error.code === 'MODEL_OUTPUT_INVALID',
  )
  const repairMessages = await messagesOf(service)
  assert.ok(repairMessages.some(text => /^开始生成世界书「日志书」v1 模型修复预览：参考已有模型检查（判断 0 条、问题 0 条）；程序候选：同名实体 \d+ 组、共享别名 \d+ 组、人物档案事实 \d+ 条、重复记录 \d+ 组、条件组 \d+ 个$/.test(text)))
  assert.ok(repairMessages.some(text => /^模型修复预览未生成「日志书」v1：模型返回 0 项，均未通过校验；返回概览 /.test(text)))
})

test('世界书解析日志：失败带阶段与进度，且只记一条错误日志', async () => {
  const entries = [entry('entry:0', '第 0 条失败原文。', { title: '条目 0' })]
  const { host, llm } = createLogHost(entries)
  const service = createMemoryService(host, {
    getLlm: () => llm,
    generateWorldbookProposal: async () => { throw Object.assign(new Error('模型停了'), { code: 'MODEL_CALL_FAILED' }) },
  })
  const prepared = await service.worldbookPrepare({ gameId: 'game-a', source: EXTRA_SOURCE })
  await assert.rejects(
    () => service.worldbookParse({ gameId: 'game-a', draftId: prepared.draftId }),
    error => error.code === 'MODEL_CALL_FAILED',
  )
  const payload = await service.readLogs({ gameId: 'game-a' })
  const errors = payload.logs.filter(item => item.level === 'error')
  assert.equal(errors.length, 1)
  assert.equal(errors[0].message, '世界书解析失败「日志书」（阶段：批次解析，已完成 0/1 批、0/1 条，跨批核对 0/0 块）：模型停了')
  assert.ok(!payload.logs.some(item => item.message.includes('失败原文')))
})
