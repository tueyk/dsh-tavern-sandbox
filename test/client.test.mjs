import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

function loadClient() {
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  let spec = null
  const window = { __ModuleLoader__: { load(value) { spec = value } } }
  vm.runInNewContext(source, { window, console })
  assert.equal(spec?.id, 'dsh-tavern-sandbox')
  const React = { createElement: (type, props, ...children) => ({ type, props, children }) }
  const plugin = spec.factory(name => {
    assert.equal(name, 'react')
    return React
  })
  return { plugin, source }
}

test('浏览器入口加载并注册沙盒记忆面板，带兼容模式提示与新页签', () => {
  const { plugin, source } = loadClient()
  assert.equal(plugin.name, 'dsh-tavern-sandbox')
  assert.deepEqual([...plugin.inject], ['tavernUi'])
  let registered = null
  plugin.apply({
    tavernUi: {
      apiVersion: 2,
      callHost: async () => null,
      registerPanel: input => { registered = input },
    },
  })
  assert.equal(registered?.id, 'sandbox-memory')
  assert.equal(registered?.title, '沙盒记忆')
  const element = registered.render({ gameId: 'game-a' })
  assert.equal(typeof element.type, 'function')
  assert.doesNotMatch(source, /SillyTavern 兼容请求模式/)
  assert.doesNotMatch(source, /查看和编辑当前剧情线的实体/)
  assert.doesNotMatch(source, /轮 · 正文版本|召回预算/)
  assert.match(source, /split\(\/\[[^\]]*、[^\]]*\]\//)
  assert.match(source, /\['facts', '事实'\]/)
  assert.match(source, /角色视角/)
  assert.match(source, /地点规则/)
  assert.match(source, /普通物品/)
  assert.match(source, /升为关键物品/)
  assert.match(source, /\.sbs-root \{[^}]*overflow-y: auto/)
  assert.match(source, /\[data-sidebar-right-panel="fullscreen"\]\[data-sidebar-right-open\]:has\(\.sbs-root\) \{[^}]*var\(--fk-s-base-bgSolid, Canvas\)/)
  assert.match(source, /\[data-sidebar-right-panel="fullscreen"\]\[data-sidebar-right-open\] \.sbs-root \{[^}]*var\(--fk-s-base-bgSolid, Canvas\)/)
  assert.match(source, /\.sbs-progress \{[^}]*height: 8px/)
  assert.match(source, /className: 'sbs-root sbs-panel'/)
  assert.match(source, /const visibleEntities = activeEntities/)
  assert.match(source, /if \(entityDraft\?\.id === row\.id\)/)
  assert.match(source, /if \(factDraft\?\.id === row\.id\)/)
  assert.match(source, /if \(eventDraft\?\.id === row\.id\)/)
  for (const label of ['导入与备份', '日志', '导出当前对话的记忆', '导入并覆盖', '自动备份', '召回审计', '操作事件', '运行日志', '调试', '信息', '警告', '错误']) {
    assert.match(source, new RegExp(label))
  }
  for (const route of ['export-memory', 'import-memory', 'list-backups', 'restore-backup', 'read-logs', 'report-error']) {
    assert.match(source, new RegExp(route))
  }
  for (const label of ['世界书', '导入与版本', '基线编辑', '读取并解析', '解析导入', '确认导入', '世界书基线', '已导入的世界书基线版本', '非当前版本（', '当前版本 ·', '原条目', '解析预览', '回退到此基线版本', '当前基线版本', '这里管理人工记录的单条版本', '规则与机制', '条件与分支', '条件变体组', '条件分支引用', '注入下一轮', '正在解析', '解析完成', '解析失败', '解析并发数', '第一页', '上一页', '下一页', '最后一页', '跳转', '检查与修复', '程序检查', '解析设置', '模型检查', '模型检查中', '模型修复', '模型修复预览', '修复操作', '确认应用所选修复', '取消预览', '补解析缺失条目', '人物信息归入人物档案', '合并同名重复项', '人物档案（', '人物经历（指向事实', '查看事实', '清除搜索', '同名多类型', '共享别名', '同名跨类型实体', '合并此组', '导入其他世界书', '收起其他世界书', '历史与日志', '人工记录版本', '操作历史', '操作事件', '运行日志', '召回审计', '最近一次召回（调试）']) {
    assert.match(source, new RegExp(label))
  }
  assert.match(source, /SBS_LIST_PAGE_SIZE = 30/)
  assert.match(source, /function PagedList/)
  assert.match(source, /entry\.kind === 'manual'/)
  assert.match(source, /const entitySection =/)
  assert.match(source, /wbRoleViewsByOwner/)
  assert.match(source, /wbActiveConditionGroups/)
  assert.match(source, /wbConditionCasesByEntity/)
  assert.match(source, /renderConditionGroupContent/)
  assert.match(source, /className: 'sbs-entry'/)
  assert.match(source, /className: 'sbs-pagination'/)
  for (const route of [
    'worldbook-catalog', 'worldbook-direct', 'worldbook-prepare', 'worldbook-parse',
    'worldbook-parse-start', 'worldbook-parse-status', 'worldbook-parse-result', 'worldbook-commit',
    'worldbook-cancel', 'worldbook-list', 'worldbook-read', 'worldbook-restore', 'worldbook-inject-rule',
    'worldbook-settings', 'worldbook-save-settings', 'worldbook-active', 'worldbook-draft-current',
    'worldbook-quality', 'worldbook-prepare-missing', 'worldbook-repair-reclassify', 'worldbook-repair-dedupe', 'worldbook-repair-merge-entities',
    'worldbook-model-check-start', 'worldbook-model-repair-plan', 'worldbook-model-repair-apply',
  ]) {
    assert.match(source, new RegExp(route))
  }
  assert.match(source, /collectPagedText/)
  // 解析进度轮询：运行中继续轮询，成功取结果后停止，失败给出具体错误并停止。
  assert.match(source, /next\.status === 'running'/)
  assert.match(source, /setTimeout\(poll, 600\)/)
  assert.match(source, /next\.status === 'succeeded'/)
  assert.match(source, /if \(timer\) clearTimeout\(timer\)/)
  assert.match(source, /wbParseState\?\.status === 'failed'/)
  assert.match(source, /解析失败：\$\{wbParseState\.error/)
  assert.match(source, /role: 'progressbar'/)
  // 解析期间不占全局 busy：刷新仍可用，只有草稿重入按钮按解析状态禁用。
  assert.match(source, /disabled: loading \|\| busy, onClick: \(\) => setRefreshToken/)
  assert.match(source, /disabled: busy \|\| wbParsing/)
  const commitStart = source.indexOf('const commitWorldbook = async () => {')
  const commitEnd = source.indexOf('const restoreWorldbookBaseline = async', commitStart)
  const commitBlock = source.slice(commitStart, commitEnd)
  assert.match(commitBlock, /const qualityId = wbQuality\?\.id/)
  assert.match(commitBlock, /const repairAction = wbDraft\.repair\?\.kind === 'missing'/)
  assert.match(source, /formatLocalDateTime\(version\.at\)/)
  assert.match(source, /className: 'sbs-version sbs-details'/)
  assert.match(source, /const splitBaselineVersions = baseline => \{/)
  assert.match(source, /模型检查会调用当前对局的后台模型并消耗额度/)
  assert.match(source, /模型修复会调用当前对局的后台模型并消耗额度/)
  assert.match(source, /sbs-model-progress/)
  assert.match(source, /sbs-progress-indeterminate-fill/)
  assert.match(source, /正在生成模型修复预览，等待模型返回…/)
  assert.match(source, /正在应用所选修复…/)
  assert.match(source, /未勾选的项目会保留/)
  assert.match(source, /正在程序检查…/)
  assert.match(source, /当前使用的基线版本已是/)
  assert.match(source, /未载入旧版本预览/)
  assert.match(source, /当前基线版本已变化，请先重新检查当前版本/)
  assert.match(source, /const qualityStale =/)
  assert.match(source, /MODEL_PHASE_LABEL/)
  assert.match(source, /formatLocalDateTime\(item\.at\)/)
  assert.match(source, /formatRecallAuditForDisplay/)
  assert.match(source, /JSON\.stringify\(formatRecallAuditForDisplay\(item\), null, 2\)/)
  assert.match(source, /formatLocalDateTime\(operation\.at\)/)
  assert.match(source, /formatLocalDateTime\(backup\.at\)/)
  assert.match(source, /formatLocalDateTime\(new Date\(\)\)\.replace/)
  assert.match(source, /exportMeta\.characterCardName/)
  assert.match(source, /const \[wbExtraOpen, setWbExtraOpen\] = React\.useState\(false\)/)
  assert.match(source, /'aria-expanded': wbExtraOpen/)
  assert.match(source, /wbExtraOpen \? h\(React\.Fragment/)
  assert.match(source, /worldbook-draft-current/)
  assert.match(source, /const current = await callLarge\(ui, 'worldbook-draft-current'/)
  assert.match(source, /已恢复《\$\{draft\.name \|\| '世界书'\}》的解析结果/)
  assert.match(source, /else if \(parse\.status === 'paused'\)/)
  assert.match(source, /const wbPaused = wbParseState\?\.status === 'paused'/)
  assert.match(source, /上次解析中断，进度已保留；点击“继续解析”才会继续，不会自动请求模型。/)
  assert.match(source, /wbPaused \? '继续解析' : '重新解析'/)
  assert.match(source, /pollErrors <= 10/)
  assert.match(source, /DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K = 20/)
  assert.match(source, /const changeWorldbookParseInputBudget = async/)
  assert.match(source, /'worldbook-save-settings', \{ gameId, inputBudgetK: next \}/)
  assert.match(source, /单次请求输入上限（K token，估算）/)
  assert.match(source, /wbInputBudgetSaving \? '保存中…' : '保存'/)
  assert.match(source, /确认应用所选修复/)
})

test('宿主接口版本不足时仍注册面板并显示阻塞', () => {
  const { plugin } = loadClient()
  let registered = null
  plugin.apply({
    tavernUi: {
      apiVersion: 1,
      registerPanel: input => { registered = input },
    },
  })
  assert.equal(registered?.id, 'sandbox-memory')
  const text = JSON.stringify(registered.render({ gameId: 'game-a' }))
  assert.match(text, /缺少接口/)
  assert.match(text, /暂不可用/)
})

test('世界书预览：条目分类可改、规则可编辑并随确认提交，质量卡显示条件组检查', () => {
  const { source } = loadClient()
  assert.match(source, /\['entryClassifications', '条目分类'\]/)
  assert.match(source, /const ENTRY_KIND_LABEL/)
  assert.match(source, /分类可选：设定、规则与机制、结构标记、混合/)
  assert.match(source, /const startEditRule =/)
  assert.match(source, /const saveEditRule =/)
  assert.match(source, /const deleteRule =/)
  assert.match(source, /const addRule =/)
  assert.match(source, /rules: wbPreview\.rules/)
  assert.match(source, /新增规则/)
  assert.match(source, /条件变体组检查/)
  assert.match(source, /conditionGroupIssues/)
})

test('世界书基线：版本差异、来源条目索引与角色视角重链入口', () => {
  const { source } = loadClient()
  assert.match(source, /worldbook-diff/)
  assert.match(source, /worldbook-repair-link-roleviews/)
  assert.doesNotMatch(source, /世界书基线版本内容/)
  assert.doesNotMatch(source, /与上一版本比较/)
  assert.match(source, /按来源条目查看/)
  assert.match(source, /角色视角链接/)
  assert.match(source, /应用链接修改/)
  assert.match(source, /wbSourceIndex/)
  assert.match(source, /roleViewLinks/)
})

test('世界书候选：显示证据核验状态与所有事实的参与者', () => {
  const { source } = loadClient()
  assert.match(source, /WB_EVIDENCE_STATUS_LABEL/)
  assert.match(source, /证据状态：/)
  assert.match(source, /引文未核验/)
  assert.match(source, /参与：\$\{item\.participants\.map/)
})

test('世界书条件组：显示变量依赖汇总与模型检查/修复的条件组关联', () => {
  const { source } = loadClient()
  assert.match(source, /variableDependencies/)
  assert.match(source, /条件变量依赖/)
  assert.match(source, /condition_error/)
  assert.match(source, /update_condition_group/)
  assert.match(source, /检查问题（待处理/)
  assert.match(source, /订正条件变体组/)
})

test('世界书解析进度：跨批核对阶段计入总进度，完成前不显示 100%', () => {
  const { source } = loadClient()
  assert.match(source, /wbParsePhase === 'reconcile'/)
  assert.match(source, /reconcileDone/)
  assert.match(source, /reconcileTotal/)
  assert.match(source, /正在跨批核对/)
  assert.match(source, /正在整理解析结果/)
  assert.match(source, /Math\.min\(84, Math\.round\(70 \+ ratio \* 14\)\)/)
  assert.match(source, /wbParsePhase === 'agent'/)
})

test('世界书通用编辑与检查问题工作台：支持处置、编辑记录和预览保存', () => {
  const { source } = loadClient()
  assert.match(source, /BaselineRecordForm/)
  assert.match(source, /worldbook-edit-preview/)
  assert.match(source, /worldbook-edit-apply/)
  assert.match(source, /worldbook-issue-review/)
  assert.match(source, /renderWorldbookPendingBar\(\)/)
  assert.match(source, /renderWorldbookPendingBar\(\{ issueOnly: true \}\)/)
  assert.match(source, /renderInlineWorldbookEditor/)
  assert.match(source, /isEditingWorldbookRecord/)
  assert.doesNotMatch(source, /逐条浏览与新增记录/)
  assert.doesNotMatch(source, /renderWorldbookEditPanel/)
  // §59：记忆页里的世界书记录改走本局覆盖入口；世界书页仍保留原基线编辑。
  assert.match(source, /const openMemoryBaselineEditor = async/)
  assert.match(source, /openLocalOverrideEditor\(baseline, 'entity', item\)/)
  assert.match(source, /编辑 \$\{target\.label \|\| target\.id\}/)
  assert.match(source, /归入人物档案/)
  assert.doesNotMatch(source, /setTab\(baselineKindTab/)
  assert.doesNotMatch(source, /完整数据（只读）/)
  assert.doesNotMatch(source, /这本世界书没有规则\/机制/)
  assert.match(source, /检查问题（待处理/)
  assert.match(source, /待保存/)
  assert.match(source, /wbEditPreview/)
  assert.match(source, /const kindTitle = kind === 'fact'/)
  assert.doesNotMatch(source, /加入修改|加入新增/)
  assert.match(source, /items: selectedItems/)
})

test('世界书检查与修复 Agent：单一入口、草稿确认与来源搜索', () => {
  const { source } = loadClient()
  assert.match(source, /worldbook-agent-start/)
  assert.match(source, /worldbook-agent-status/)
  assert.match(source, /worldbook-agent-current/)
  assert.match(source, /worldbook-agent-draft/)
  assert.match(source, /worldbook-agent-apply/)
  assert.match(source, /worldbook-agent-discard/)
  assert.match(source, /worldbook-agent-cancel/)
  assert.match(source, /renderWorldbookAgentPanel/)
  assert.match(source, /Agent 逐条结论/)
  assert.match(source, /确认应用草稿/)
  assert.match(source, /放弃草稿/)
  assert.match(source, /搜索来源条目（标题、编号、正文）/)
  assert.doesNotMatch(source, /renderWorldbookEditPanel/)
})

test('事实页：事实、关系与事件统一展示并支持搜索与分类筛选', () => {
  const { source } = loadClient()
  assert.match(source, /\['entities', '实体'\], \['facts', '事实'\]/)
  assert.match(source, /FACT_KIND_FILTERS = \[\['all', '全部'\], \['fact', '事实'\], \['relation', '关系'\], \['event', '事件'\]\]/)
  assert.doesNotMatch(source, /'世界事实'/)
  assert.match(source, /const buildFactList = \(\) => \{/)
  assert.match(source, /搜索事实、关系、事件（标题、正文、参与者）/)
  assert.doesNotMatch(source, /addScopeControl|setWbAddScope/)
  assert.doesNotMatch(source, /本局记录（仅当前对局）/)
  assert.match(source, /addFactOrEvent/)
  assert.doesNotMatch(source, /新增世界书/)
  assert.doesNotMatch(source, /tab === 'events'/)
  assert.doesNotMatch(source, /setTab\('events'\)/)
  assert.doesNotMatch(source, /世界基础设定|世界事实／设定/)
})

test('进度条：解析与 Agent 进度显示阶段、计数和已用时', () => {
  const { source } = loadClient()
  assert.match(source, /formatElapsedText/)
  assert.match(source, /sbs-progress-steps/)
  assert.match(source, /sbs-progress-step-active/)
  assert.match(source, /当前阶段：/)
  assert.match(source, /已用时/)
  assert.match(source, /问题批次 /)
  assert.match(source, /batchesEstimated/)
  assert.match(source, /已处理 \$\{progress\.issuesProcessed/)
})

test('进度恢复与竞态保护：对局校验、动作序号、解析结果重试和新旧任务失效提示', () => {
  const { source } = loadClient()
  assert.match(source, /const gameGuard = \(\) => \{/)
  assert.match(source, /wbActionSeqRef\.current \+= 1/)
  assert.match(source, /if \(!stillCurrent\(\)\) return/)
  assert.match(source, /formatDurationMs/)
  assert.match(source, /wbParseState\?\.elapsedMs/)
  assert.match(source, /解析已完成，但读取结果失败/)
  assert.match(source, /取消世界书导入失败/)
  assert.match(source, /检查与修复任务已失效/)
  assert.match(source, /worldbook-agent-current/)
  assert.doesNotMatch(source, /worldbook-model-check-current/)
  assert.doesNotMatch(source, /worldbook-model-check-status/)
  assert.doesNotMatch(source, /autoQualityKeyRef/)
  assert.match(source, /草稿仍有 \$\{draft\.counts\.pending\} 条待人工问题/)
  assert.match(source, /草稿仍有 \$\{pendingCount\} 条待人工问题/)
  assert.match(source, /'Agent 整理'/)
  assert.match(source, /wbParsePhase === 'agent'/)
  assert.doesNotMatch(source, /onClick: \(\) => startWorldbookAgent\(\{ id: baseline\.id/)
})

test('记忆页新增入口统一进入本局记录文案，基线实体的档案与视角只读可覆盖', () => {
  const { source } = loadClient()
  assert.doesNotMatch(source, /新增世界书实体|新增世界书事实|新增世界书关系|新增世界书事件|新增世界书角色视角|新增世界书规则/)
  assert.doesNotMatch(source, /新增到：世界书基线/)
  assert.match(source, /'新增实体'/)
  assert.match(source, /'新增事实'/)
  assert.match(source, /'新增关系'/)
  assert.match(source, /'新增事件'/)
  assert.match(source, /'新增规则'/)
  assert.match(source, /'新增条件设定'/)
  assert.match(source, /'新增预设节点'/)
  // §59：记忆页不再从世界书实体下新增基线档案/角色视角/条件分支引用，改为编辑或隐藏已有记录（本局覆盖）。
  assert.doesNotMatch(source, /'引用条件分支'|'引用为人物档案'/)
  assert.doesNotMatch(source, /category: 'profile', entityRefs: \[item\.key\]/)
  assert.doesNotMatch(source, /ownerRef: item\.key, awareness: '知道'/)
  assert.match(source, /世界书实体的档案由导入与检查修复维护/)
  assert.match(source, /renderLocalOverrideBadge\(baseline, 'entity', item\)/)
  assert.match(source, /openLocalOverrideEditor\(entry\.baseline, 'fact', entry\.item\)/)
  assert.match(source, /openLocalOverrideEditor\(entry\.baseline, 'roleView', entry\.item\)/)
  assert.match(source, /lockOwner: wbEditDraft.origin === 'roleViewSection'/)
  assert.match(source, /const inlineNewDraft = Boolean\(isNewDraft && \['profileSection', 'roleViewSection'\]\.includes\(wbEditDraft\.origin\)\)/)
  assert.match(source, /const showNewForm = isNewDraft && !inlineNewDraft/)
  assert.match(source, /showNewForm \?/)
})

test('检查与修复临时会话：纯手动程序检查、清单折叠、来源时间与孤儿处置标注', () => {
  const { source } = loadClient()
  assert.doesNotMatch(source, /autoQualityKeyRef/)
  assert.doesNotMatch(source, /checkWorldbookQuality\(\{ id: baseline\.id, name: baseline\.name, rev: baseline\.activeRev \}\)/)
  assert.match(source, /'程序检查'/)
  assert.match(source, /h\('details', \{ className: 'sbs-details' \},\s*\n\s*h\('summary', null, `检查问题（待处理/)
  assert.match(source, /WB_CHECK_KIND_LABEL = \{ agent: '检查与修复', model: '模型检查', parseAgent: '导入时整理' \}/)
  assert.match(source, /上次检查：\$\{WB_CHECK_KIND_LABEL/)
  assert.match(source, /当前版本尚未检查/)
  assert.match(source, /旧版处置记录 \$\{orphanReviews\.length\} 条/)
  assert.match(source, /clearWorldbookAgentSession/)
  assert.match(source, /draft\.invalid \? h\('div', \{ className: 'sbs-warning' \}/)
  assert.match(source, /clearSession: true/)
  assert.match(source, /已恢复上次检查结论与待处理问题/)
})

test('检查与修复失败时不与运行中提示同时显示', () => {
  const { source } = loadClient()
  assert.match(source, /\} else if \(next\.status === 'failed'\) \{\s*setNotice\(''\)\s*setError\(`检查与修复 Agent 失败/)
  assert.match(source, /setWbAgentJob\(prev => prev && prev\.taskId === job\.taskId \? \{ \.\.\.prev, status: 'failed', error: errorText\(failure\) \} : prev\)\s*setNotice\(''\)/)
  assert.match(source, /error \? h\('div', \{ className: 'sbs-error' \}, error\)\s*: notice \? h\('div', \{ className: 'sbs-notice' \}, notice\) : null,/)
  assert.doesNotMatch(source, /error \? h\('div', \{ className: 'sbs-error' \}, error\) : null,\s*notice \? h\('div', \{ className: 'sbs-notice' \}, notice\) : null,/)
})

test('界面信息架构 §50：四页签、单张检查与修复卡、解析设置折叠与术语统一', () => {
  const { source } = loadClient()
  assert.match(source, /const TAB_GROUPS = \[/)
  for (const label of ['记忆', '世界书', '导入与备份', '历史与日志']) {
    assert.match(source, new RegExp(`label: '${label}'`))
  }
  assert.doesNotMatch(source, /世界树/)
  assert.doesNotMatch(source, /\['debug', '召回调试'\]/)
  assert.match(source, /最近一次召回（调试）/)
  assert.match(source, /className: 'sbs-tabs sbs-subtabs'/)
  assert.match(source, /\[\['history', '人工记录版本'\], \['operations', '操作历史'\], \['logEvents', '操作事件'\], \['logs', '运行日志'\], \['recalls', '召回审计'\]\]/)
  assert.match(source, /const renderWorldbookCheckCard = \(\) => \{/)
  assert.match(source, /h\('div', \{ className: 'sbs-card-title' \}, '检查与修复'\),/)
  assert.match(source, /onClick: \(\) => checkWorldbookQuality\(target\)/)
  assert.match(source, /onClick: \(\) => startWorldbookAgent\(target\)/)
  assert.match(source, /wbQualityLoading \? '正在程序检查…' : '程序检查'\)/)
  assert.match(source, /job\?\.status === 'failed' \? '重新检查与修复' : '检查与修复'\)/)
  assert.match(source, /还没有世界书基线。先导入世界书并确认解析，再进行检查与修复。/)
  assert.doesNotMatch(source, /基线版本质量检查/)
  assert.doesNotMatch(source, /检查与修复统一在本页/)
  assert.match(source, /h\('details', \{ className: 'sbs-card sbs-details' \},\s*\n\s*h\('summary', \{ className: 'sbs-card-title' \}, '解析设置'\)/)
  for (const legacy of ['检查并修复', '规则/机制', '运行逻辑', '规则/结构', '编辑档案事实', '原问题已不可恢复', '程序检查（本地）']) {
    assert.doesNotMatch(source, new RegExp(legacy.replace(/\//g, '\\/')), legacy)
  }
  assert.match(source, /旧版处置记录 \$\{orphanReviews\.length\} 条/)
  assert.match(source, /按来源条目查看（启用 \$\{wbSourceTotals\.entries \?\? wbSourceRows\.length\} 条/)
})

test('界面 §51：引用编辑、引用型人物档案展示与条件组互引', () => {
  const { source } = loadClient()
  for (const snippet of [
    /const WB_REF_KINDS = \[/,
    /const resolveClientRef = \(parsed, ref\) => \{/,
    /const wbCaseBasicInfo = text => \{/,
    /const wbRefBacklinks = \(parsed, group\) => \{/,
    /function BaselineRefsEditor\(\{ parsed, refs, onChange \}\)/,
    /const renderWbRefBlocks = \(refs, parsed\) => \{/,
    /refs: normalizeClientRefs\(r\.refs\)/,
    /refs: normalizeClientRefs\(draft\.refs\)/,
    /cases: draft\.cases, refs: normalizeClientRefs\(draft\.refs\) \}/,
  ]) {
    assert.match(source, snippet)
  }
  for (const label of [
    '引用其他记录（可多选；人物档案可引用条件分支，正文可留空）',
    '已被人物档案引用',
    '暂无人物档案', '条件分支引用（',
    '来源条件组：', '条件：', '条件分支原文，未求值', '展开整段分支原文',
    '引用其他记录：', '被引用：', '未求值', '基本信息',
    '已引用条件分支或记录：内容可留空', '添加引用', '移除',
  ]) {
    assert.ok(source.includes(label), label)
  }
  // 引用型档案内容可空：正文 required 由 referenceOnly 决定。
  assert.match(source, /required: !referenceOnly/)
  // 条件组详情同时展示引用其他记录与被引用。
  assert.match(source, /引用其他记录：\$\{wbRefTexts\(baseline\.parsed, item\.refs\)\.join\('；'\)\}/)
  assert.match(source, /被引用：\$\{referencedBy\.join\('；'\)\}/)
})

test('草稿更新：函数式 setDraft 必须对上一版草稿求值，不能把函数存进 draft', () => {
  const { source } = loadClient()
  // 旧写法会把 updater 函数直接写进 wbEditDraft.draft，导致编辑任一字段后其他字段变空。
  assert.equal(source.includes('setDraft: draft => setWbEditDraft(prev => prev ? { ...prev, draft } : prev)'), false)
  const match = source.match(/const updateBaselineDraft = update => setWbEditDraft\(prev => \{[\s\S]*?\n      \}\)/)
  assert.ok(match, '未找到 updateBaselineDraft 定义')
  let state = null
  const setter = value => {
    state = typeof value === 'function' ? value(state) : value
  }
  const updateBaselineDraft = new Function('setWbEditDraft', `${match[0]}\n  return updateBaselineDraft`)(setter)
  state = {
    kind: 'entity', id: 'person:甲', isNew: false,
    draft: { name: '甲', types: ['person'], aliasesText: '阿甲', note: '说明', sources: ['entry:1'], uncertain: false },
  }
  // 模拟 BaselineRecordForm 的 set：逐个字段改，其余字段保持不变。
  updateBaselineDraft(prev => ({ ...prev, aliasesText: '阿甲、甲老' }))
  updateBaselineDraft(prev => ({ ...prev, note: '新说明' }))
  updateBaselineDraft(prev => ({ ...prev, name: '甲二' }))
  updateBaselineDraft({ ...state.draft, uncertain: true })
  assert.equal(typeof state.draft, 'object')
  assert.deepEqual(state.draft, {
    name: '甲二', types: ['person'], aliasesText: '阿甲、甲老', note: '新说明', sources: ['entry:1'], uncertain: true,
  })
  // 两处表单入口都使用同一个包装。
  assert.equal((source.match(/setDraft: updateBaselineDraft/g) || []).length, 2)
})

test('待保存修改归属：提交编辑后打开另一条记录不应清空待保存修改', () => {
  const { source } = loadClient()
  const match = source.match(/const pendingWorldbookEditTarget = \(\) => \{[\s\S]*?\n      \}/)
  assert.ok(match, '未找到 pendingWorldbookEditTarget 定义')
  // 提交一条记录后草稿清空、待保存修改保留：应归到当前视图的基线与版本。
  const ops = [{ op: 'update', kind: 'entity', id: 'person:甲' }]
  const view = { id: 'baseline-1', version: { rev: 3 } }
  const target = (draft, editOps, currentView) => {
    const fn = new Function('wbEditDraft', 'wbEditOps', 'wbView', `${match[0]}\nreturn pendingWorldbookEditTarget`)(draft, editOps, currentView)
    return fn()
  }
  const afterSubmit = target(null, ops, view)
  assert.deepEqual(afterSubmit, { baselineId: 'baseline-1', rev: 3 })
  // 同一基线同一版本打开另一条记录：归属一致，应保留待保存修改。
  assert.equal(afterSubmit.baselineId === 'baseline-1' && afterSubmit.rev === 3, true)
  // 正在编辑草稿时：归属取草稿。
  assert.deepEqual(target({ baselineId: 'baseline-1', rev: 3 }, [], view), { baselineId: 'baseline-1', rev: 3 })
  // 没有草稿也没有待保存修改：返回 null，打开编辑不触发清理。
  assert.equal(target(null, [], view), null)
  // 旧写法在草稿为空时会把 rev 判成不同而清空待保存修改。
  assert.equal(source.includes('previousBaseline !== baseline.id || wbEditDraft?.rev !== rev'), false)
  assert.ok((source.match(/pendingWorldbookEditTarget\(\)/g) || []).length >= 2)
})

test('待保存修改预展示：编辑后的记录在列表与再次打开编辑时直接显示修改后的内容', () => {
  const { source } = loadClient()
  const match = source.match(/const applyPendingWorldbookEdits = \(parsed, rules, operations\) => \{[\s\S]*?\n    \}/)
  assert.ok(match, '未找到 applyPendingWorldbookEdits 定义')
  const collections = source.match(/const WB_EDIT_COLLECTIONS = \{[\s\S]*?\n    \}/)
  assert.ok(collections, '未找到 WB_EDIT_COLLECTIONS 定义')
  const applyPendingWorldbookEdits = new Function(`${collections[0]}\n${match[0]}\nreturn applyPendingWorldbookEdits`)()
  const parsed = {
    entities: [{ key: 'person:甲', entityType: 'person', types: ['person'], name: '甲', aliases: ['阿甲'], note: '旧说明', sources: ['entry:1'], uncertain: false }],
    facts: [{ id: 'fact_1', category: 'profile', title: '身份', text: '旧身份', entityRefs: ['person:甲'], refs: [{ kind: 'fact', id: 'fact_9' }], sources: ['entry:1'] }],
    conditionGroups: [{
      id: 'condition_1', title: '旧标题', sources: ['entry:2'],
      cases: [{ id: 'case_1', order: 1, conditions: [{ op: 'if', condition: 'x' }], text: '旧分支', entityRefs: ['person:甲'] }],
      refs: [{ kind: 'fact', id: 'fact_1' }],
    }],
  }
  const rules = [{ id: 'rule_1', title: '旧规则', text: '旧' }]
  const applied = applyPendingWorldbookEdits(parsed, rules, [
    { op: 'update', kind: 'entity', id: 'person:甲', data: { name: '甲二', types: ['person'], aliases: ['阿甲', '甲二'], note: '新说明', sources: ['entry:3'], uncertain: true } },
    { op: 'update', kind: 'fact', id: 'fact_1', data: { category: 'profile', title: '身份', text: '新身份', entityRefs: ['person:甲'], refs: [], sources: ['entry:1'], uncertain: false } },
    { op: 'update', kind: 'conditionGroup', id: 'condition_1', data: { title: '新标题', uncertain: false, cases: [{ id: 'case_1', text: '新分支' }], refs: [] } },
    { op: 'update', kind: 'rule', id: 'rule_1', data: { title: '新规则', text: '新', kind: 'entry', sources: [] } },
  ])
  const entity = applied.parsed.entities[0]
  assert.equal(entity.name, '甲二')
  assert.equal(entity.entityType, 'person')
  assert.deepEqual(entity.aliases, ['阿甲'])
  assert.equal(entity.note, '新说明')
  assert.deepEqual(entity.sources, ['entry:3'])
  assert.equal(entity.uncertain, true)
  assert.equal(applied.parsed.facts[0].text, '新身份')
  assert.equal('refs' in applied.parsed.facts[0], false)
  // 条件组只改分支正文，条件与顺序保留；清空引用即移除字段。
  assert.equal(applied.parsed.conditionGroups[0].title, '新标题')
  assert.deepEqual(applied.parsed.conditionGroups[0].cases[0].conditions, [{ op: 'if', condition: 'x' }])
  assert.equal(applied.parsed.conditionGroups[0].cases[0].text, '新分支')
  assert.equal('refs' in applied.parsed.conditionGroups[0], false)
  assert.equal(applied.rules[0].title, '新规则')
  // 原数据不被修改。
  assert.equal(parsed.entities[0].name, '甲')
  // 删除在展示层隐藏；新增无正式标识，不并入列表。
  const deleted = applyPendingWorldbookEdits(parsed, rules, [
    { op: 'delete', kind: 'fact', id: 'fact_1' },
    { op: 'add', kind: 'entity', data: { name: '丙', types: ['person'] } },
  ])
  assert.equal(deleted.parsed.facts.length, 0)
  assert.equal(deleted.parsed.entities.length, 1)
  // 界面接线：列表、打开编辑与表单都读取叠加后的数据。
  assert.match(source, /const wbDisplayActive = \(\(\) => \{/)
  assert.match(source, /const applied = applyPendingWorldbookEdits\(baseline\.parsed, baseline\.rules, wbEditOps\)/)
  assert.match(source, /const findBaselineRecord = \(view, kind, id\) => \{\n        if \(!view \|\| !id\) return null\n        const source = effectiveWorldbookView\(view\)/)
  assert.equal((source.match(/effectiveWorldbookView\(wbView\)\?\.version\?\.parsed/g) || []).length, 2)
  assert.equal(source.includes('wbActive.flatMap(baseline =>'), false)
})

test('界面收口：无别名不显示别名行，引用展示不暴露内部编号', () => {
  const { source } = loadClient()
  // 人物实体没有别名时不渲染「别名：—」整行。
  assert.match(source, /Array\.isArray\(item\.aliases\) && item\.aliases\.length\n\s*\? h\('div', \{ className: 'sbs-muted' \}, `别名：\$\{item\.aliases\.join\('、'\)\}`\)\n\s*: null,/)
  assert.equal(source.includes("`别名：${wbListText(item.aliases)}`"), false)
  // 引用标签不再附带记录 id、分支 id；引用块不显示来源条目编号。
  for (const banned of [
    '（${record.id}）',
    '· 分支 ${ref.caseId}',
    '· 来源：${wbListText(target.group.sources)}',
    '分支 ${branch.id}',
  ]) {
    assert.equal(source.includes(banned), false, `仍存在内部编号展示：${banned}`)
  }
  const kindLabel = source.match(/const WB_REF_KIND_LABEL = \{[\s\S]*?\n    \}/)[0]
  const collection = source.match(/const WB_REF_COLLECTION = \{[^\n]*\}/)[0]
  const caseLabel = source.match(/const wbCaseLabel = \(group, branch, fallbackIndex = 0\) => \{[\s\S]*?\n    \}/)[0]
  const resolver = source.match(/const resolveClientRef = \(parsed, ref\) => \{[\s\S]*?\n    \}/)[0]
  const resolveClientRef = new Function('parsed', 'ref', `${kindLabel}\n${collection}\n${caseLabel}\n${resolver}\nreturn resolveClientRef(parsed, ref)`)
  const parsed = {
    facts: [{ id: 'fact_7', category: 'fact', title: '旧事实', text: 'x' }],
    conditionGroups: [{
      id: 'condition_3', title: '年龄分支',
      cases: [{ id: 'case_2', order: 2, conditions: [], text: '分支正文' }],
    }],
  }
  assert.equal(resolveClientRef(parsed, { kind: 'fact', id: 'fact_7' }).title, '事实 · 旧事实')
  assert.equal(resolveClientRef(parsed, { kind: 'conditionCase', groupId: 'condition_3', caseId: 'case_2' }).title, '年龄分支 · 第 2 分支')
  assert.equal(resolveClientRef(parsed, { kind: 'fact', id: 'fact_9' }).title, '事实（已不存在）')
  assert.equal(resolveClientRef(parsed, { kind: 'conditionCase', groupId: 'condition_3', caseId: 'case_9' }).title, '条件分支（已不存在）')
  // 分支条件与来源条件组仍照常展示。
  assert.match(source, /`来源条件组：\$\{target\.group\.title \|\| '条件组'\} · \$\{wbCaseLabel\(target\.group, target\.branch, index\)\} · 条件：\$\{conditionGuardText\(target\.branch\.conditions\)\}`/)
})

test('待保存修改栏折叠状态：切换子页签不强制展开，清空后恢复默认展开', () => {
  const { source } = loadClient()
  assert.match(source, /const \[wbEditPanelOpen, setWbEditPanelOpen\] = React\.useState\(true\)/)
  // 面板展开状态由 state 控制，用户折叠后切换子页签重挂载仍保持折叠。
  const panel = source.match(/return h\('details', \{\n\s*id: 'sbs-worldbook-edit-panel',[\s\S]*?\n\s*\},\n\s*h\('summary', null, showNewForm/)
  assert.ok(panel, '未找到待保存修改栏 details 定义')
  assert.match(panel[0], /open: wbEditPanelOpen,/)
  assert.match(panel[0], /onToggle: event => setWbEditPanelOpen\(event\.currentTarget\.open\),/)
  assert.equal(panel[0].includes('open: true'), false)
  // 待保存修改清空后（或编辑草稿取消后）恢复默认展开，下次编辑重新展开。
  assert.match(source, /if \(!wbEditOps\.length && !wbEditPreview && !wbEditDraft\) setWbEditPanelOpen\(true\)/)
  assert.match(source, /\}, \[wbEditOps\.length, wbEditPreview, wbEditDraft\]\)/)
})

test('界面收口 §56：不向用户展示来源条目编号 entry:*', () => {
  const { source } = loadClient()
  // 旧的整体「来源：entry:xx」文案与各处的 sources.join('、') 展示均已移除。
  assert.equal(source.includes('`来源：${wbListText(item.sources)}'), false)
  assert.equal(source.includes("item.sources.join('、')"), false)
  assert.equal(source.includes("rule.sources.join('、')"), false)
  assert.equal(source.includes("view.sources.join('、')"), false)
  assert.equal(source.includes("item?.sources.join('、')"), false)
  assert.equal(source.includes('`来源：${row.ref} · 实体'), false)
  // 来源栏只在存疑时提示「存疑」，没有来源编号时整行不渲染。
  assert.match(source, /const wbSourceText = item => \(item\?\.uncertain \? '存疑' : ''\)/)
  assert.match(source, /const wbSourceLine = item => \{\n\s*const text = wbSourceText\(item\)\n\s*return text \? h\('div', \{ className: 'sbs-muted' \}, text\) : null\n\s*\}/)
  assert.equal((source.match(/wbSourceLine\(/g) || []).length >= 10, true)
  assert.equal(source.includes('wbSourceText(entry.item'), false)
  // 模拟渲染：有来源编号但未标存疑时不显示任何内容；标存疑时只显示「存疑」。
  const sourceTextMatch = source.match(/const wbSourceText = item => \([\s\S]*?\)\n/)
  assert.ok(sourceTextMatch, '未找到 wbSourceText 定义')
  const wbSourceText = new Function('item', `${sourceTextMatch[0]}return wbSourceText` )()
  assert.equal(wbSourceText({ sources: ['entry:21'], uncertain: false }), '')
  assert.equal(wbSourceText({ sources: ['entry_1', 'entry:343'], uncertain: true }), '存疑')
  assert.equal(wbSourceText(null), '')
})

test('待保存修改持久化 §57：编辑草稿队列同步临时槽，重启后恢复，清空或保存后清除', () => {
  const { source } = loadClient()
  assert.match(source, /const wbEditOpsRef = React\.useRef\(\[\]\)/)
  assert.match(source, /const wbEditOpsCountRef = React\.useRef\(0\)/)
  assert.match(source, /const wbEditOpsPersistRef = React\.useRef\(Promise\.resolve\(\)\)/)
  // 保存：待保存修改变化后串行写入插件临时槽（大参数走分块提交），清空时调用清除。
  assert.match(source, /await callWrite\(ui, 'worldbook-edit-pending-save', \{\n\s*gameId, id: target\.baselineId, rev: target\.rev, operations: wbEditOps,\n\s*\}\)/)
  assert.match(source, /const next = wbEditOpsPersistRef\.current\.then\(async \(\) => \{/)
  assert.match(source, /await call\(ui, 'worldbook-edit-pending-clear', \{ gameId \}\)/)
  // 恢复：状态就绪后读槽，载入所属基线的当前版本并叠加回待保存修改；已有修改时不覆盖。
  assert.match(source, /const current = await callLarge\(ui, 'worldbook-edit-pending-read', \{ gameId \}, gameId\)/)
  assert.match(source, /if \(wbEditOpsRef\.current\.length\) return\n\s*const view = await callLarge\(ui, 'worldbook-read', \{ gameId, id: pending\.baselineId, rev: pending\.rev \}, gameId\)/)
  assert.match(source, /if \(!alive \|\| wbActionSeqRef\.current !== actionSeq\) return\n\s*if \(wbEditOpsRef\.current\.length \|\| view\?\.version\?\.rev !== pending\.rev\) return\n\s*setWbView\(view\)\n\s*setWbDiff\(null\)\n\s*setWbEditOps\(operations\)\n\s*setWbEditPanelOpen\(true\)\n\s*setNotice\('已恢复上次未保存的世界书修改'\)/)
  // 恢复 effect 跟随对局与就绪状态触发。
  const restore = source.match(/\/\/ 重启酒馆或重开面板后，从插件临时槽恢复未确认的待保存修改[\s\S]*?\}, \[gameId, ui, status\?\.ok\]\)/)
  assert.ok(restore, '未找到待保存修改恢复 effect')
})

test('记忆页四个子页签统一分类筛选与搜索 §58，文案「事实」与无用说明收口', () => {
  const { source } = loadClient()
  // 四类筛选表与四个子页签的搜索提示。
  assert.match(source, /const ENTITY_KIND_FILTERS = \[\['all', '全部'\], \.\.\.ENTITY_TYPES\]/)
  assert.match(source, /const RULE_KIND_FILTERS = \[\['all', '全部'\], \['whole', '整条规则'\], \['runtime', '运行规则'\]\]/)
  assert.match(source, /const SETTINGS_KIND_FILTERS = \[\['all', '全部'\], \['conditionGroup', '条件变体组'\], \['latentSetting', '条件设定'\], \['presetNode', '预设节点'\]\]/)
  assert.match(source, /const MEMORY_TAB_FILTERS = \{\n\s*entities: ENTITY_KIND_FILTERS,\n\s*facts: FACT_KIND_FILTERS,\n\s*worldbookRules: RULE_KIND_FILTERS,\n\s*worldbookSettings: SETTINGS_KIND_FILTERS,\n\s*\}/)
  for (const hint of ['搜索实体（名称、别名、备注）', '搜索事实、关系、事件（标题、正文、参与者）', '搜索规则与机制（标题、正文、触发）', '搜索条件与分支（标题、正文、条件、分支）']) {
    assert.match(source, new RegExp(hint))
  }
  // 每个子页签各自记搜索词与类别筛选，计数按搜索后结果统计。
  assert.match(source, /const \[memorySearch, setMemorySearch\] = React\.useState\(\{\}\)/)
  assert.match(source, /const \[memoryKindFilter, setMemoryKindFilter\] = React\.useState\(\{\}\)/)
  assert.match(source, /const memoryMatch = \(tabId, values\) => \{\n\s*const query = memoryQuery\(tabId\)\n\s*return !query \|\| values\.some\(value => String\(value \?\? ''\)\.toLowerCase\(\)\.includes\(query\)\)\n\s*\}/)
  assert.match(source, /const renderMemoryFilterBar = \(tabId, counts\) => h\('div', \{ className: 'sbs-panel' \}/)
  assert.match(source, /placeholder: MEMORY_TAB_SEARCH\[tabId\]/)
  assert.match(source, /`\$\{label\}（\$\{counts\[value\] \?\? 0\}）`/)
  for (const [tabId, counts] of [
    ['entities', 'entityCounts'], ['facts', 'counts'],
    ['worldbookRules', 'wbRuleCounts'], ['worldbookSettings', 'wbSettingsCounts'],
  ]) {
    assert.match(source, new RegExp(`renderMemoryFilterBar\\('${tabId}', ${counts}\\)`))
  }
  // 实体按类型、规则按整条/运行、条件与分支按三类，各自按搜索与类别过滤。
  assert.match(source, /const entityMatched = entityEntries\.filter\(entry => memoryMatch\('entities', entry\.text\)\)/)
  assert.match(source, /\.filter\(\(\[type\]\) => memoryKind\('entities'\) === 'all' \|\| memoryKind\('entities'\) === type\)/)
  assert.match(source, /const ruleEntries = \[\n\s*\.\.\.localStoryRules\.map\(row => \(\{ source: 'local', row \}\)\),/)
  assert.match(source, /const ruleMatched = ruleEntries\.filter\(entry => memoryMatch\('worldbookRules', \[/)
  assert.match(source, /const wbSettingsMatched = \[\n\s*\.\.\.localConditionGroups\.map/)
  assert.match(source, /\.filter\(entry => memoryMatch\('worldbookSettings', wbSettingsSearchText\(entry\.item\)\)\)/)
  assert.match(source, /renderWorldbookSection\('规则与机制', wbRuleVisible, renderRuleEntry/)
  assert.match(source, /\.\.\.wbSettingsSections\) : null/)
  // 三个无用文案删除；其余说明保留。
  assert.doesNotMatch(source, /查看和编辑当前剧情线的实体|SillyTavern 兼容请求模式|召回预算/)
  assert.match(source, /规则与机制：本局记录先进入待保存修改；世界书规则可编辑或隐藏（记为本局覆盖），仍可注入下一轮。/)
})

test('§59 记忆页待保存修改：本局队列、预展示与确认保存', () => {
  const { source } = loadClient()
  assert.match(source, /const \[wbLocalOps, setWbLocalOps\] = React\.useState\(\[\]\)/)
  assert.match(source, /const pushLocalOp = op => setWbLocalOps\(prev => mergeLocalOps\(prev, op\)\)/)
  assert.match(source, /const applyLocalOpsToRecords = \(list, ops\) => \{/)
  assert.match(source, /const applyLocalOverridesToActive = \(activeList, ops\) => \{/)
  assert.match(source, /const committedActive = \[\]/)
  assert.match(source, /const rawActive = applyLocalOpsToRecords\(committedActive, wbLocalOps\)/)
  // 本局记录的新增/修改/删除先进队列，不再直接写服务端。
  assert.match(source, /const pushRecordDraft = \(kind, draft, data\) => \{/)
  assert.match(source, /pushRecordDraft\('entity', entityDraft, /)
  assert.match(source, /pushRecordDraft\('fact', factDraft, /)
  assert.match(source, /pushLocalOp\(\{ op: 'delete', kind: row\.kind, id: row\.id \}\)/)
  assert.doesNotMatch(source, /runWrite\('save-entity'|runWrite\('save-fact'|runWrite\('save-event'|runWrite\('retire'/)
  // 确认保存调用 local-edit-apply，写本局记录并刷新。
  assert.match(source, /await callWrite\(ui, 'local-edit-apply', \{ gameId, operations: wbLocalOps \}\)/)
  assert.match(source, /renderLocalPendingBar\(\)/)
  assert.match(source, /const \[wbLocalPanelOpen, setWbLocalPanelOpen\] = React\.useState\(true\)/)
})

test('§59 第二批：世界书基线记录改走本局覆盖/隐藏，本局四类进入规则与条件页签', () => {
  const { source } = loadClient()
  // 展示叠加：覆盖/隐藏先生效，世界书基线本身不变。
  assert.match(source, /const storedOverrideOps = \[\]/)
  assert.match(source, /const effectiveOverrides = \[/)
  assert.match(source, /const wbMergedActive = applyLocalOverridesToActive\(wbDisplayActive, effectiveOverrides\)/)
  assert.match(source, /const localOverrideOf = \(baselineId, kind, id\) => effectiveOverrides\.find\(op =>/)
  assert.match(source, /const openLocalOverrideEditor = \(baseline, kind, record, options = \{\}\) => \{/)
  assert.match(source, /const mergeLocalConditionGroupOverride = \(original, patch\) => \{/)
  assert.match(source, /if \(editor.scope === 'override' && editor.kind === 'conditionGroup'\) \{/)
  assert.match(source, /const hideLocalBaseline = \(baseline, kind, record\) => \{/)
  assert.match(source, /const restoreLocalBaseline = \(baseline, kind, record\) => \{/)
  assert.match(source, /pushLocalOp\(\{ op: 'override', baselineId: editor\.baselineId, kind: editor\.kind, id: editor\.id, data \}\)/)
  assert.match(source, /pushLocalOp\(\{ op: 'hide', baselineId: baseline\.id, kind, id \}\)/)
  assert.match(source, /pushLocalOp\(\{ op: 'restore-baseline', baselineId: baseline\.id, kind, id: baselineRecordId\(kind, record\) \}\)/)
  // 记忆页不再调用基线编辑入口（世界书页仍保留 openMemoryBaselineEditor）。
  assert.doesNotMatch(source, /openMemoryBaselineEditor\(baseline, 'entity', item\)/)
  assert.doesNotMatch(source, /openMemoryBaselineEditor\(entry\.baseline, 'fact', entry\.item\)/)
  assert.match(source, /openLocalOverrideEditor\(baseline, 'entity', item\)/)
  assert.match(source, /renderLocalOverrideEditor\('entity', item, baseline\)/)
  assert.match(source, /renderLocalOverrideEditor\('rule', rule, baseline\)/)
  assert.match(source, /renderLocalOverrideBadge\(baseline, 'rule', rule\)/)
  assert.match(source, /'还原基线'/)
  assert.match(source, /'删除这条记录（本局隐藏）'/)
  // 本局四类：新增入口与行内编辑都进入本局队列。
  assert.match(source, /const openNewLocalStructuredEditor = \(kind, prefill = \{\}\) => \{/)
  assert.match(source, /onClick: \(\) => openNewLocalStructuredEditor\('storyRule'\)/)
  assert.match(source, /onClick: \(\) => openNewLocalStructuredEditor\('latentSetting'\)/)
  assert.match(source, /onClick: \(\) => openNewLocalStructuredEditor\('presetNode'\)/)
  assert.match(source, /renderLocalNewForm\(\['storyRule'\]\)/)
  assert.match(source, /renderLocalNewForm\(\['latentSetting', 'presetNode'\]\)/)
  assert.match(source, /const openLocalRecordEditor = row => \{/)
  assert.match(source, /pushLocalOp\(\{ op: 'add', kind: editor\.kind, tempId: newLocalTempId\(\), data \}\)/)
  assert.match(source, /const renderLocalStoryRule = row => \{/)
  assert.match(source, /const renderLocalLatent = row => \{/)
  assert.match(source, /const renderLocalPreset = row => \{/)
  assert.match(source, /const renderLocalConditionGroup = row => \{/)
  assert.match(source, /localConditionGroups\.map\(row => \(\{ kind: 'conditionGroup', source: 'local'/)
  assert.match(source, /localLatentSettings\.map\(row => \(\{ kind: 'latentSetting', source: 'local'/)
  assert.match(source, /localPresetNodes\.map\(row => \(\{ kind: 'presetNode', source: 'local'/)
  assert.match(source, /localStoryRules\.map\(row => \(\{ source: 'local', row \}\)\)/)
  assert.match(source, /const renderHiddenLocalBar = \(\) => \{/)
  assert.match(source, /本局隐藏的世界书记录（/)
  assert.doesNotMatch(source, /openNewActiveBaselineRecord/)
  assert.doesNotMatch(source, /isAddingWorldbookRecord/)
  // 条件变体组本局记录不提供新增与删除入口。
  assert.doesNotMatch(source, /openNewLocalStructuredEditor\('conditionGroup'\)/)
  assert.doesNotMatch(source, /renderLocalConditionGroup[\s\S]{0,1500}sbs-btn-danger/)
})

test('§59 本局队列纯函数：覆盖/隐藏/还原、同记录合并与基线展示叠加', () => {
  const { source } = loadClient()
  const start = source.indexOf("      const LOCAL_ADD_KINDS = ['entity'")
  const end = source.indexOf('      // §59 记忆页：编辑/删除世界书基线记录')
  assert.ok(start > 0 && end > start)
  const block = source.slice(start, end)
  const collections = "    const WB_EDIT_COLLECTIONS = {\n      entity: 'entities', fact: 'facts', event: 'events', roleView: 'roleViews',\n      latentSetting: 'latentSettings', presetNode: 'presetNodes', conditionGroup: 'conditionGroups', rule: 'rules',\n    }\n"
  const { mergeLocalOps, applyLocalOpsToRecords, applyLocalOverridesToActive } = new Function(
    'wbLocalSeqRef',
    `${collections}${block}\nreturn { mergeLocalOps, applyLocalOpsToRecords, applyLocalOverridesToActive }`,
  )({ current: 0 })

  // 覆盖与隐藏同键唯一；再次覆盖改写；restore-baseline 移除同键覆盖/隐藏并留在队列里（已保存的覆盖靠它遮住）。
  let ops = []
  ops = mergeLocalOps(ops, { op: 'override', baselineId: 'b1', kind: 'entity', id: 'e1', data: { name: '甲' } })
  ops = mergeLocalOps(ops, { op: 'override', baselineId: 'b1', kind: 'entity', id: 'e1', data: { name: '乙' } })
  assert.equal(ops.length, 1)
  assert.equal(ops[0].data.name, '乙')
  ops = mergeLocalOps(ops, { op: 'hide', baselineId: 'b1', kind: 'fact', id: 'f1' })
  ops = mergeLocalOps(ops, { op: 'hide', baselineId: 'b1', kind: 'fact', id: 'f1' })
  assert.equal(ops.filter(op => op.kind === 'fact').length, 1)
  ops = mergeLocalOps(ops, { op: 'restore-baseline', baselineId: 'b1', kind: 'entity', id: 'e1' })
  assert.equal(ops.some(op => op.op === 'override' && op.kind === 'entity' && op.id === 'e1'), false)
  assert.equal(ops.filter(op => op.op === 'restore-baseline' && op.kind === 'entity' && op.id === 'e1').length, 1)
  assert.equal(ops.some(op => op.op === 'hide' && op.kind === 'fact' && op.id === 'f1'), true)
  // 已保存覆盖的还原：队列原本没有同键操作，点还原后必须留下 restore-baseline（否则按钮没反应）。
  const restored = mergeLocalOps([], { op: 'restore-baseline', baselineId: 'b1', kind: 'entity', id: 'e1' })
  assert.deepEqual(restored, [{ op: 'restore-baseline', baselineId: 'b1', kind: 'entity', id: 'e1' }])
  // 重复点还原只有一条；还原后重新覆盖则撤掉同键还原并排队新覆盖。
  const restoredTwice = mergeLocalOps(restored, { op: 'restore-baseline', baselineId: 'b1', kind: 'entity', id: 'e1' })
  assert.equal(restoredTwice.filter(op => op.op === 'restore-baseline').length, 1)
  const reOverride = mergeLocalOps(restoredTwice, { op: 'override', baselineId: 'b1', kind: 'entity', id: 'e1', data: { name: '丙' } })
  assert.deepEqual(reOverride, [{ op: 'override', baselineId: 'b1', kind: 'entity', id: 'e1', data: { name: '丙' } }])
  // 别的基线/记录的还原不受影响。
  const mixed = mergeLocalOps(restored, { op: 'restore-baseline', baselineId: 'b2', kind: 'entity', id: 'e1' })
  assert.equal(mixed.length, 2)

  // 新增后修改合并到同一 add；删除同批新增则撤销该 add。
  let adds = mergeLocalOps([], { op: 'add', kind: 'storyRule', tempId: 'local_1', data: { title: '一' } })
  adds = mergeLocalOps(adds, { op: 'update', kind: 'storyRule', id: 'local_1', data: { title: '二' } })
  assert.equal(adds.length, 1)
  assert.equal(adds[0].data.title, '二')
  assert.deepEqual(mergeLocalOps(adds, { op: 'delete', kind: 'storyRule', id: 'local_1' }), [])

  // 预展示：新增/修改先显示，删除先隐藏。
  const base = [{ id: 'r1', kind: 'fact', data: { title: '旧' }, activeRev: 1 }]
  const shown = applyLocalOpsToRecords(base, [
    { op: 'update', kind: 'fact', id: 'r1', data: { title: '新' } },
    { op: 'add', kind: 'storyRule', tempId: 'local_1', data: { title: '规则' } },
  ])
  assert.equal(shown.length, 2)
  assert.equal(shown[0].data.title, '新')
  assert.equal(shown[1].temp, true)
  assert.equal(applyLocalOpsToRecords(base, [{ op: 'delete', kind: 'fact', id: 'r1' }]).length, 0)

  // 覆盖/隐藏叠加到基线展示；基线对象本身不被修改。
  const baseline = {
    id: 'b1',
    parsed: { entities: [{ key: 'e1', name: '原' }, { key: 'e2', name: '留' }], facts: [{ id: 'f1', title: '删' }] },
    rules: [{ id: 'u1', title: '旧规则' }],
  }
  const merged = applyLocalOverridesToActive([baseline], [
    { op: 'override', baselineId: 'b1', kind: 'entity', id: 'e1', data: { name: '覆盖' } },
    { op: 'hide', baselineId: 'b1', kind: 'fact', id: 'f1' },
    { op: 'override', baselineId: 'b1', kind: 'rule', id: 'u1', data: { title: '新规则' } },
  ])
  assert.equal(merged[0].parsed.entities[0].name, '覆盖')
  assert.equal(merged[0].parsed.entities[0].key, 'e1')
  assert.equal(merged[0].parsed.facts.length, 0)
  assert.equal(merged[0].rules[0].title, '新规则')
  assert.equal(merged[0].rules[0].id, 'u1')
  assert.equal(baseline.parsed.entities[0].name, '原')
  assert.equal(baseline.parsed.facts.length, 1)
  assert.equal(baseline.rules[0].title, '旧规则')
})

test('§59 第三批：本局待保存修改队列持久化与恢复（插件临时槽）', () => {
  const { source } = loadClient()
  assert.match(source, /const wbLocalOpsRef = React\.useRef\(\[\]\)/)
  assert.match(source, /const wbLocalOpsCountRef = React\.useRef\(0\)/)
  assert.match(source, /const wbLocalOpsPersistRef = React\.useRef\(Promise\.resolve\(\)\)/)
  // 队列变化即同步到插件临时槽；清空时清除。
  assert.match(source, /callWrite\(ui, 'local-edit-pending-save', \{ gameId, operations: wbLocalOps \}\)/)
  assert.match(source, /await call\(ui, 'local-edit-pending-clear', \{ gameId \}\)/)
  // 重开面板或重启酒馆后按当前对局恢复；恢复后临时编号接着已恢复的最大序号。
  assert.match(source, /callLarge\(ui, 'local-edit-pending-read', \{ gameId \}, gameId\)/)
  assert.match(source, /setNotice\(`已恢复上次未保存的 \$\{operations\.length\} 项本局修改`\)/)
  assert.match(source, /wbLocalSeqRef\.current = Math\.max\(wbLocalSeqRef\.current, \.\.\.operations/)
  assert.match(source, /setWbLocalPanelOpen\(true\)/)
  // 确认保存成功后由服务端清槽，客户端也会因队列清空触发清除。
  assert.match(source, /setWbLocalOps\(\[\]\)\n\s+setNotice\(`已保存到本局记录：共/)
})

test('§60 世界书双页签：导入与版本＋基线编辑，文案改「编辑」「导入其他世界书」', () => {
  const { source } = loadClient()
  // 世界书下两个子页签：既存展示内容留在「导入与版本」，新增「基线编辑」直接编辑当前世界书基线版本。
  assert.match(source, /\{ id: 'worldbook', label: '世界书', leaves: \[\['worldbook', '导入与版本'\], \['baselineEdit', '基线编辑'\]\] \}/)
  assert.match(source, /tab === 'baselineEdit' \? h\('div', \{ className: 'sbs-panel' \}, renderWorldbookBaselineEdit\(\)\) : null/)
  assert.match(source, /const renderWorldbookBaselineEdit = \(\) => \{/)
  assert.match(source, /const \[wbBaselineEditId, setWbBaselineEditId\] = React\.useState\(''\)/)
  assert.match(source, /const \[wbBaselineSearch, setWbBaselineSearch\] = React\.useState\(''\)/)
  assert.match(source, /const \[wbBaselineKindFilter, setWbBaselineKindFilter\] = React\.useState\('all'\)/)
  // 切到页签或切换基线时读取选中基线当前版本，并加载基线列表。
  assert.match(source, /if \(tab !== 'baselineEdit' \|\| !status\?\.ok \|\| !ui\) return undefined/)
  assert.match(source, /const view = await callLarge\(ui, 'worldbook-read', \{ gameId, id: baseline\.id, rev: baseline\.activeRev \}, gameId\)/)
  assert.match(source, /if \(tab === 'baselineEdit'\) loadWorldbookBaselines\(\)/)
  assert.match(source, /const selectBaselineForEdit = baseline => \{/)
  assert.match(source, /const viewReady = Boolean\(wbView && wbView\.id === baselineEdit\.id\n\s+&& wbView\.version\?\.rev === wbView\.activeRev && wbView\.version\?\.rev === baselineEdit\.activeRev\)/)
  // 基线编辑走世界书基线编辑队列（待保存修改 → 预览 → 保存为新版本），不走本局覆盖。
  assert.match(source, /const renderBaselineEditRecord = \(kind, record\) => \{/)
  assert.match(source, /const inline = renderInlineWorldbookEditor\(kind, record, baseline\)/)
  assert.match(source, /onClick: \(\) => beginWorldbookEdit\(kind, record\) \}, '编辑'\)/)
  assert.match(source, /onClick: \(\) => deleteWorldbookRecord\(kind, record\) \}, '删除'\)/)
  assert.match(source, /onClick: \(\) => openNewBaselineRecordEditor\(wbView, kind\)/)
  assert.match(source, /不能新增或删除。'\),\n\s+renderWorldbookPendingBar\(\)\)/)
  // 允许新增 7 类（不含条件变体组）；搜索与 8 类筛选覆盖全部基线记录。
  assert.match(source, /\[\['entity', '新增实体'\], \['fact', '新增事实'\], \['event', '新增事件'\], \['roleView', '新增角色视角'\], \['latentSetting', '新增条件设定'\], \['presetNode', '新增预设节点'\], \['rule', '新增规则'\]\]/)
  assert.doesNotMatch(source, /新增条件变体组/)
  assert.match(source, /const WB_BASELINE_EDIT_FILTERS = \[/)
  assert.match(source, /const baselineEditMatch = \(kind, record\) => \{/)
  assert.match(source, /placeholder: searchPlaceholder,/)
  assert.match(source, /'搜索当前基线版本（名称、标题、正文）'/)
  // 文案：记忆页覆盖按钮改「编辑」；世界书页「额外导入其他世界书」改「导入其他世界书」。
  assert.doesNotMatch(source, /编辑本局覆盖/)
  assert.doesNotMatch(source, /额外导入其他世界书/)
  for (const kind of ['entity', 'fact', 'event', 'latentSetting', 'presetNode']) {
    assert.match(source, new RegExp(`openLocalOverrideEditor\\(baseline, '${kind}', item\\) \\}, '编辑'\\)`))
  }
  assert.match(source, /openLocalOverrideEditor\(baseline, 'rule', rule\) \}, '编辑'\)/)
  assert.match(source, /wbExtraOpen \? '收起其他世界书' : '导入其他世界书'\)\)/)
})

test('§60 世界书版本列表：当前版本直接展示，非当前版本归入默认折叠列表', () => {
  const { source } = loadClient()
  const start = source.indexOf('const splitBaselineVersions = baseline => {')
  const end = source.indexOf('\n    }\n', start) + 6
  const splitBaselineVersions = new Function(`${source.slice(start, end)}; return splitBaselineVersions`)()
  const baseline = { activeRev: 4, versions: [{ rev: 1 }, { rev: 4 }, { rev: 2 }] }
  const { current, others } = splitBaselineVersions(baseline)
  assert.equal(current.rev, 4)
  assert.deepEqual(others.map(version => version.rev), [2, 1])
  // 原数组不被排序或修改。
  assert.deepEqual(baseline.versions.map(version => version.rev), [1, 4, 2])
  const missing = splitBaselineVersions({ activeRev: 9, versions: [{ rev: 1 }] })
  assert.equal(missing.current, null)
  assert.deepEqual(missing.others.map(version => version.rev), [1])
  assert.deepEqual(splitBaselineVersions({}).others, [])
  assert.equal(splitBaselineVersions({}).current, null)
  // 当前版本直接展示（不在折叠列表里）；非当前版本放进默认折叠的「非当前版本」details（不带 open）。
  assert.match(source, /\? h\('div', \{ className: 'sbs-version sbs-details sbs-muted' \}, `当前版本 · v\$\{currentVersion\.rev\} · \$\{formatLocalDateTime\(currentVersion\.at\)\} · 原条目 \$\{currentVersion\.entries\} 条 · 规则与机制 \$\{currentVersion\.rules \?\? 0\} 条`\)/)
  assert.match(source, /h\('details', \{ className: 'sbs-details' \},\n\s*h\('summary', \{ className: 'sbs-muted' \}, `非当前版本（\$\{otherVersions\.length\}）`\),\n\s*otherVersions\.map\(version => h\('details', \{\n\s*className: 'sbs-version sbs-details',/)
  assert.doesNotMatch(source, /open: isCurrent \? true : undefined/)
})

test('§61 基线编辑：点中实体/事实与关系/规则与机制才显示子分类，搜索限定在当前分类', () => {
  const { source } = loadClient()
  // 子分类常量：仅实体、事实与关系、规则与机制三类有更细分类。
  assert.match(source, /const WB_BASELINE_SUB_FILTERS = \{\n\s+entity: \[\['all', '全部'\], \.\.\.ENTITY_TYPES\],\n\s+fact: \[\['all', '全部'\], \['fact', '事实'\], \['relation', '关系'\], \['profile', '人物档案'\]\],\n\s+rule: \[\['all', '全部'\], \['whole', '整条规则'\], \['runtime', '运行规则'\]\],\n\s+\}/)
  assert.match(source, /const \[wbBaselineSubFilter, setWbBaselineSubFilter\] = React\.useState\('all'\)/)
  // 子分类只在点中这三类之一时渲染；点主分类或切基线时回到「全部」。
  assert.match(source, /const subFilters = WB_BASELINE_SUB_FILTERS\[wbBaselineKindFilter\] \|\| null/)
  assert.match(source, /const activeSub = subFilters \? wbBaselineSubFilter : 'all'/)
  assert.match(source, /onClick: \(\) => \{ setWbBaselineKindFilter\(value\); setWbBaselineSubFilter\('all'\) \}/)
  assert.match(source, /subFilters\n\s+\? h\('div', \{ className: 'sbs-toolbar' \},\n\s+subFilters\.map\(\(\[value, label\]\) => h\('button'/)
  assert.match(source, /setWbBaselineEditId\(baseline\.id\)\n\s+setWbBaselineSubFilter\('all'\)/)
  assert.match(source, /setWbBaselineKindFilter\('all'\)\n\s+setWbBaselineSubFilter\('all'\)\n\s+setWbIssueFilter\('all'\)/)
  // 过滤顺序：先按子分类，再按搜索词；搜索占位符标出当前限定分类。
  assert.match(source, /\.filter\(item => baselineSubMatch\(kind, kind === wbBaselineKindFilter \? activeSub : 'all', item\)\)\n\s+\.filter\(item => baselineEditMatch\(kind, item\)\)/)
  assert.match(source, /: `在「\$\{searchScope \|\| '当前分类'\}」内搜索（名称、标题、正文）`/)
  assert.match(source, /resetKey: `baseline-edit:\$\{baselineEdit\.id\}:\$\{baselineEdit\.activeRev\}:\$\{wbBaselineKindFilter\}:\$\{activeSub\}:\$\{wbBaselineSearch\}`/)
  // 子分类匹配纯函数实跑。
  const start = source.indexOf('    const ENTITY_TYPES = [')
  const subStart = source.indexOf('    const baselineSubMatch = (kind, sub, record) => {')
  const subEnd = source.indexOf('\n    }\n', subStart) + 6
  assert.ok(start > 0 && subStart > start)
  const { baselineSubMatch, WB_BASELINE_SUB_FILTERS } = new Function(`${source.slice(start, subEnd)}\nreturn { baselineSubMatch, WB_BASELINE_SUB_FILTERS }`)()
  assert.deepEqual(Object.keys(WB_BASELINE_SUB_FILTERS), ['entity', 'fact', 'rule'])
  assert.equal(baselineSubMatch('entity', 'person', { entityType: 'person' }), true)
  assert.equal(baselineSubMatch('entity', 'place', { entityType: 'person' }), false)
  assert.equal(baselineSubMatch('entity', 'place', { types: ['place'] }), true)
  assert.equal(baselineSubMatch('fact', 'relation', { category: 'relation' }), true)
  assert.equal(baselineSubMatch('fact', 'profile', { category: 'profile' }), true)
  assert.equal(baselineSubMatch('fact', 'fact', { category: '' }), true)
  assert.equal(baselineSubMatch('fact', 'fact', { category: 'relation' }), false)
  assert.equal(baselineSubMatch('rule', 'runtime', { kind: 'runtime' }), true)
  assert.equal(baselineSubMatch('rule', 'whole', { kind: 'runtime' }), false)
  assert.equal(baselineSubMatch('rule', 'whole', { kind: 'entry' }), true)
  assert.equal(baselineSubMatch('event', 'person', {}), true)
  assert.equal(baselineSubMatch('entity', 'all', {}), true)
})
