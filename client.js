// dsh-tavern-sandbox 浏览器侧：实体聚合页、事实、历史回滚与召回调试。
// 数据读写都通过宿主处理器，不直接访问宿主数据文件。

window.__ModuleLoader__.load({
  id: 'dsh-tavern-sandbox',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const PLUGIN = 'dsh-tavern-sandbox'
    const CATEGORIES = ['原动力', '长期目标', '倾向', '底线', '人格']
    const ENTITY_TYPES = [['person', '人物'], ['place', '地点'], ['object', '关键物品'], ['organization', '组织']]
    const TYPE_LABEL = Object.fromEntries(ENTITY_TYPES)
    const entityTypesOf = data => {
      const types = []
      for (const value of Array.isArray(data?.types) ? data.types : [data?.entityType]) {
        if (value && TYPE_LABEL[value] && !types.includes(value)) types.push(value)
      }
      return types
    }
    const entityTypeLabel = data => entityTypesOf(data).map(type => TYPE_LABEL[type] || type).join('、') || '实体'
    const FACT_CATEGORIES = [['fact', '事实'], ['relation', '关系']]
    const FACT_LABEL = { ...Object.fromEntries(FACT_CATEGORIES), profile: '人物档案' }
    const FACT_KIND_FILTERS = [['all', '全部'], ['fact', '事实'], ['relation', '关系'], ['event', '事件']]
    // 记忆页四个子页签共用一套「全部＋按类别」筛选与搜索；计数均以搜索后的结果为准。
    const ENTITY_KIND_FILTERS = [['all', '全部'], ...ENTITY_TYPES]
    const RULE_KIND_FILTERS = [['all', '全部'], ['whole', '整条规则'], ['runtime', '运行规则']]
    const SETTINGS_KIND_FILTERS = [['all', '全部'], ['conditionGroup', '条件变体组'], ['latentSetting', '条件设定'], ['presetNode', '预设节点']]
    const MEMORY_TAB_FILTERS = {
      entities: ENTITY_KIND_FILTERS,
      facts: FACT_KIND_FILTERS,
      worldbookRules: RULE_KIND_FILTERS,
      worldbookSettings: SETTINGS_KIND_FILTERS,
    }
    const MEMORY_TAB_SEARCH = {
      entities: '搜索实体（名称、别名、备注）',
      facts: '搜索事实、关系、事件（标题、正文、参与者）',
      worldbookRules: '搜索规则与机制（标题、正文、触发）',
      worldbookSettings: '搜索条件与分支（标题、正文、条件、分支）',
    }
    // 世界书页「基线编辑」子页签的记录类别筛选（直接编辑当前世界书基线版本）。
    const WB_BASELINE_EDIT_FILTERS = [
      ['all', '全部'], ['entity', '实体'], ['fact', '事实与关系'], ['event', '事件'], ['roleView', '角色视角'],
      ['conditionGroup', '条件变体组'], ['latentSetting', '条件设定'], ['presetNode', '预设节点'], ['rule', '规则与机制'],
    ]
    // §61 基线编辑页的子分类筛选：仅当用户点中实体、事实与关系、规则与机制这三类时才显示。
    const WB_BASELINE_SUB_FILTERS = {
      entity: [['all', '全部'], ...ENTITY_TYPES],
      fact: [['all', '全部'], ['fact', '事实'], ['relation', '关系'], ['profile', '人物档案']],
      rule: [['all', '全部'], ['whole', '整条规则'], ['runtime', '运行规则']],
    }
    const factCategoryOf = value => value === 'relation' ? 'relation' : value === 'profile' ? 'profile' : 'fact'
    const baselineSubMatch = (kind, sub, record) => {
      if (!sub || sub === 'all') return true
      if (kind === 'entity') return entityTypesOf(record).includes(sub)
      if (kind === 'fact') return factCategoryOf(record?.category) === sub
      if (kind === 'rule') return (record?.kind === 'runtime' ? 'runtime' : 'whole') === sub
      return true
    }
    const EMPTY_ENTITY = { id: '', baseRev: null, entityType: 'person', types: ['person'], name: '', aliases: '', note: '' }
    const EMPTY_FACT = { id: '', baseRev: null, category: 'fact', title: '', text: '', entityRefs: [], relationType: '', participants: [], validFrom: '', validTo: '', note: '', uncertain: false }
    const EMPTY_EVENT = { id: '', baseRev: null, title: '', text: '', occurredAt: '', placeId: '', participants: [], result: '', note: '' }
    const EMPTY_PROFILE = { id: '', baseRev: null, ownerId: '', category: '倾向', text: '' }
    const EMPTY_VIEW = { id: '', baseRev: null, ownerId: '', about: '', awareness: '', attitude: '', sourceRefs: '', note: '' }
    const EMPTY_RULE = { id: '', baseRev: null, ownerId: '', title: '', text: '', note: '' }
    const EMPTY_ITEM = { id: '', baseRev: null, ownerId: '', name: '', quantity: '', note: '' }
    const LOG_LEVELS = [['all', '全部'], ['debug', '调试'], ['info', '信息'], ['warn', '警告'], ['error', '错误']]
    const LOG_LEVEL_LABEL = Object.fromEntries(LOG_LEVELS.slice(1))
    const CALL_ARGS_GUARD = 200 * 1024
    const DRAFT_CHUNK_CHARS = 32 * 1024
    const DEFAULT_WORLDBOOK_PARSE_CONCURRENCY = 2
    const MAX_WORLDBOOK_PARSE_CONCURRENCY = 8
    const DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K = 20
    const MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K = 4
    const MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K = 512
    const SBS_LIST_PAGE_SIZE = 30

    const call = (ui, path, args) => ui.callHost(`${PLUGIN}/${path}`, args)
    const errorText = error => String(error?.message || error || '未知错误')
    const clientError = (category, message) => {
      const failure = new Error(message)
      failure.category = category
      failure.clientReport = true
      return failure
    }
    const reportClientError = async (ui, gameId, category, failure) => {
      if (!gameId) return
      try {
        await ui.callHost(`${PLUGIN}/report-error`, { gameId, category, message: errorText(failure) })
      } catch { /* 尽力上报，不影响原错误 */ }
    }
    const reportIfClient = async (ui, gameId, failure) => {
      if (failure?.clientReport) await reportClientError(ui, gameId, failure.category || 'client', failure)
    }
    const collectPagedText = async (ui, gameId, first) => {
      try {
        if (typeof first?.pageToken !== 'string' || !first.pageToken) throw clientError('page-result', '读取失败：返回的分页数据无效')
        const total = Number(first.length)
        if (!Number.isFinite(total) || total < 0) throw clientError('page-result', '读取失败：数据长度无效')
        const chunks = []
        let offset = 0
        try {
          while (offset < total) {
            const part = await call(ui, 'read-chunk', { gameId, pageToken: first.pageToken, offset })
            if (typeof part?.chunk !== 'string' || !part.chunk.length) throw clientError('page-chunk', '读取失败：数据不完整')
            chunks.push(part.chunk)
            offset = Number.isFinite(Number(part.nextOffset)) ? Number(part.nextOffset) : offset + part.chunk.length
          }
        } finally {
          try { await call(ui, 'read-end', { gameId, pageToken: first.pageToken }) } catch { /* ignore */ }
        }
        return chunks.join('')
      } catch (failure) {
        await reportIfClient(ui, gameId, failure)
        throw failure
      }
    }
    const readStore = async (ui, gameId) => {
      const first = await call(ui, 'read', { gameId })
      if (first?.store) return first
      const text = await collectPagedText(ui, gameId, first)
      let store
      try {
        store = JSON.parse(text)
      } catch {
        const failure = clientError('read-parse', '读取失败：数据格式错误')
        await reportIfClient(ui, gameId, failure)
        throw failure
      }
      return { store, meta: first.meta }
    }
    const exportMemoryText = async (ui, gameId) => {
      const first = await call(ui, 'export-memory', { gameId })
      if (typeof first?.text === 'string') return first
      return { text: await collectPagedText(ui, gameId, first), meta: first.meta }
    }
    const readLogsData = async (ui, gameId) => {
      const first = await call(ui, 'read-logs', { gameId })
      if (first?.logs) return first.logs
      const text = await collectPagedText(ui, gameId, first)
      try {
        return JSON.parse(text)
      } catch {
        const failure = clientError('logs-parse', '日志数据格式错误')
        await reportIfClient(ui, gameId, failure)
        throw failure
      }
    }
    const callLarge = async (ui, path, args, gameId) => {
      const first = await call(ui, path, args)
      if (typeof first?.pageToken !== 'string' || !first.pageToken) return first
      try {
        return JSON.parse(await collectPagedText(ui, gameId, first))
      } catch (failure) {
        const error = clientError('worldbook-parse', '世界书数据格式错误')
        await reportIfClient(ui, gameId, error)
        throw error
      }
    }
    const callWrite = async (ui, path, args) => {
      if (JSON.stringify(args).length <= CALL_ARGS_GUARD) return call(ui, path, args)
      const gameId = args?.gameId
      const started = await call(ui, 'draft-begin', { gameId })
      const draftId = started?.draftId
      if (typeof draftId !== 'string' || !draftId) {
        const failure = clientError('draft-begin', '保存失败，请重试')
        await reportIfClient(ui, gameId, failure)
        throw failure
      }
      try {
        const staged = JSON.stringify({ action: path, args })
        for (let offset = 0; offset < staged.length; offset += DRAFT_CHUNK_CHARS) {
          await call(ui, 'draft-chunk', { gameId, draftId, chunk: staged.slice(offset, offset + DRAFT_CHUNK_CHARS) })
        }
        return await call(ui, 'draft-commit', { gameId, draftId })
      } catch (failure) {
        try { await call(ui, 'draft-cancel', { gameId, draftId }) } catch { /* ignore */ }
        await reportIfClient(ui, gameId, failure)
        throw failure
      }
    }
    const splitList = value => String(value || '').split(/[,，、\n]/).map(item => item.trim()).filter(Boolean)
    const joinList = values => (Array.isArray(values) ? values.join('、') : '')
    const kindLabel = kind => ({
      entity: '实体', fact: '事实', event: '事件', roleView: '角色视角',
      profileVariable: '人物档案', placeRule: '地点规则', item: '普通物品',
    }[kind] || String(kind || ''))
    const actionLabel = action => ({ add: '新增', edit: '修改', retire: '删除', restore: '恢复', convert: '转为关键物品' }[action] || action)
    const eventActionLabel = action => ({ export: '导出', import: '导入', restore: '恢复备份', backup: '自动备份' }[action] || String(action || ''))
    const WB_CANDIDATE_GROUPS = [
      ['entryClassifications', '条目分类'],
      ['entities', '实体'], ['facts', '事实与关系'], ['events', '事件'],
      ['roleViews', '角色视角'], ['conditionGroups', '条件变体组'],
      ['latentSettings', '条件设定'], ['presetNodes', '预设节点'],
    ]
    const ENTRY_KIND_LABEL = { setting: '设定', rule: '规则与机制', structure: '结构标记', mixed: '混合' }
    const WB_EVIDENCE_STATUS_LABEL = { verified: '引文已核验', unverified: '引文未核验', missing: '缺少引文' }
    const WB_DIFF_KIND_LABEL = {
      entities: '实体', facts: '事实', events: '事件', roleViews: '角色视角',
      latentSettings: '条件设定', presetNodes: '预设节点', conditionGroups: '条件变体组', rules: '规则与机制',
    }
    const WB_DIFF_CHANGE_LABEL = { added: '新增', modified: '修改', removed: '删除' }
    const WB_SOURCE_STATUS_LABEL = {
      covered: '已产出', missing: '未覆盖', unresolved: '未解析', nonMemory: '规则与结构',
    }
    const WB_TARGET_KIND_LABEL = { fact: '事实', event: '事件', latentSetting: '条件设定', presetNode: '预设节点' }
    const MODEL_FINDING_LABEL = {
      contradiction: '事实矛盾',
      duplicate_entity: '重复实体',
      duplicate_record: '重复记录',
      type_error: '类型／类别错误',
      profile_misclassification: '人物档案误分',
      relation_error: '关系／引用错误',
      condition_error: '条件变体组问题',
      other: '其他问题',
    }
    const MODEL_JUDGMENT_LABEL = {
      same_name_entity: '同名跨类型实体',
      shared_alias: '共享别名',
      profile_fact: '人物档案候选',
      duplicate_record: '重复记录',
      unresolved: '未解析报告',
    }
    const MODEL_DECISION_LABEL = {
      merge: '建议合并',
      keep: '建议保留',
      uncertain: '证据不足',
      reclassify: '建议归入人物档案',
      manual: '需人工处理',
    }
    const MODEL_REPAIR_LABEL = {
      merge_entities: '合并实体',
      set_fact_categories: '调整事实类别',
      update_fact: '订正事实',
      merge_duplicate_records: '合并重复记录',
      update_condition_group: '订正条件变体组',
    }
    const MODEL_ACTION_LABEL = {
      merge_entities: '合并实体',
      set_fact_categories: '调整事实类别',
      update_fact: '订正事实',
      merge_duplicate_records: '合并重复记录',
      update_condition_group: '订正条件变体组',
      manual_review: '人工核对',
    }
    const MODEL_PHASE_LABEL = {
      preparing: '准备数据',
      candidate: '检查候选条目',
      directory: '检查目录',
      verify: '核对记录',
      scan: '检查全部记录',
      done: '完成',
    }
    const cloneJson = value => value == null ? value : JSON.parse(JSON.stringify(value))
    const WB_EDIT_KINDS = ['entity', 'fact', 'event', 'roleView', 'latentSetting', 'presetNode', 'conditionGroup', 'rule']
    const WB_EDIT_COLLECTIONS = {
      entity: 'entities', fact: 'facts', event: 'events', roleView: 'roleViews',
      latentSetting: 'latentSettings', presetNode: 'presetNodes', conditionGroup: 'conditionGroups', rule: 'rules',
    }
    const WB_EDIT_LABEL = {
      entity: '实体', fact: '事实', event: '事件', roleView: '角色视角',
      latentSetting: '条件设定', presetNode: '预设节点', conditionGroup: '条件变体组', rule: '规则',
    }
    const WB_ISSUE_STATUS_LABEL = {
      open: '待处理', resolved: '已处理', ignored: '已忽略', falsePositive: '误报', deferred: '稍后处理',
    }
    const WB_ISSUE_FILTERS = [
      ['all', '全部'], ['open', '待处理'], ['resolved', '已处理'], ['ignored', '已忽略'], ['falsePositive', '误报'], ['deferred', '稍后处理'],
    ]
    const WB_ISSUE_SOURCE_LABEL = { program: '程序检查', model: '模型检查' }
    const WB_CHECK_KIND_LABEL = { agent: '检查与修复', model: '模型检查', parseAgent: '导入时整理' }
    const baselineRecordId = (kind, record) => kind === 'entity'
      ? String(record?.key || '')
      : String(record?.id || '')
    const baselineRecordLabel = (kind, record) => {
      if (kind === 'entity') return record?.name || record?.key || '未命名实体'
      if (kind === 'roleView') return `${record?.ownerRef || ''} → ${record?.about || '角色视角'}`
      return record?.title || record?.name || baselineRecordId(kind, record) || '未命名记录'
    }
    // 世界书页版本列表：当前版本直接展示，其余版本归入默认折叠的「非当前版本」列表（按版本号从新到旧）。
    const splitBaselineVersions = baseline => {
      const versions = Array.isArray(baseline?.versions) ? baseline.versions : []
      const activeRev = baseline?.activeRev
      return {
        current: versions.find(version => version.rev === activeRev) || null,
        others: versions.filter(version => version.rev !== activeRev).slice()
          .sort((a, b) => (Number(b.rev) || 0) - (Number(a.rev) || 0)),
      }
    }
    const WB_REF_KINDS = ['conditionCase', 'conditionGroup', 'fact', 'event', 'latentSetting', 'presetNode']
    const WB_REF_KIND_LABEL = {
      fact: '事实', event: '事件', latentSetting: '条件设定', presetNode: '预设节点',
      conditionGroup: '条件组', conditionCase: '条件分支',
    }
    const wbRefKey = ref => !ref || typeof ref !== 'object'
      ? ''
      : ref.kind === 'conditionCase' ? `conditionCase|${ref.groupId || ''}|${ref.caseId || ''}` : `${ref.kind}|${ref.id || ''}`
    const normalizeClientRefs = value => (Array.isArray(value) ? value : [])
      .filter(ref => ref && typeof ref === 'object' && WB_REF_KINDS.includes(ref.kind))
      .map(ref => ref.kind === 'conditionCase'
        ? { kind: 'conditionCase', groupId: String(ref.groupId || ''), caseId: String(ref.caseId || '') }
        : { kind: ref.kind, id: String(ref.id || '') })
      .filter(ref => ref.kind === 'conditionCase' ? ref.groupId && ref.caseId : ref.id)
    const WB_REF_COLLECTION = { fact: 'facts', event: 'events', latentSetting: 'latentSettings', presetNode: 'presetNodes', conditionGroup: 'conditionGroups' }
    const wbCaseLabel = (group, branch, fallbackIndex = 0) => {
      const cases = Array.isArray(group?.cases) ? group.cases : []
      const order = Number(branch?.order)
      if (Number.isFinite(order) && order > 0) return `第 ${order} 分支`
      const index = branch ? cases.indexOf(branch) : -1
      return `第 ${(index >= 0 ? index : fallbackIndex) + 1} 分支`
    }
    const resolveClientRef = (parsed, ref) => {
      if (!ref || typeof ref !== 'object') return { exists: false, title: '（无效引用）' }
      const groups = Array.isArray(parsed?.conditionGroups) ? parsed.conditionGroups : []
      if (ref.kind === 'conditionCase') {
        const group = groups.find(item => item && item.id === ref.groupId) || null
        const branch = group ? (Array.isArray(group.cases) ? group.cases : []).find(item => item && item.id === ref.caseId) || null : null
        if (!group || !branch) return { exists: false, title: '条件分支（已不存在）' }
        return { exists: true, title: `${group.title || '条件组'} · ${wbCaseLabel(group, branch)}`, group, branch }
      }
      const collection = WB_REF_COLLECTION[ref.kind]
      const record = collection ? (Array.isArray(parsed?.[collection]) ? parsed[collection] : []).find(item => item && item.id === ref.id) || null : null
      if (!record) return { exists: false, title: `${WB_REF_KIND_LABEL[ref.kind] || ref.kind || '引用'}（已不存在）` }
      const title = record.title || record.name || record.about || ''
      return { exists: true, title: `${WB_REF_KIND_LABEL[ref.kind] || ref.kind} · ${title || '未命名记录'}`, record }
    }
    const wbRefTexts = (parsed, refs) => (Array.isArray(refs) ? refs : [])
      .map(ref => resolveClientRef(parsed, ref).title)
      .filter(Boolean)
    const wbCaseBasicInfo = text => {
      const value = String(text ?? '')
      if (!value.trim()) return ''
      const lines = value.split(/\r?\n/)
      const start = lines.findIndex(line => /^\s*(?:#{1,6}\s*)?【?基本信息】?\s*$/.test(line))
      if (start < 0) return value.trim()
      const heading = lines[start].match(/^\s*(#{1,6})/)
      const level = heading ? heading[1].length : 0
      const body = []
      for (let index = start + 1; index < lines.length; index += 1) {
        const line = lines[index]
        const match = line.match(/^\s*(#{1,6})\s+\S/)
        if (match && (!level || match[1].length <= level)) break
        if (!level && /^\s*【[^】]+】\s*$/.test(line)) break
        body.push(line)
      }
      return body.join('\n').trim() || value.trim()
    }
    const wbRefBacklinks = (parsed, group) => {
      const out = []
      const groupId = group?.id
      if (!groupId) return out
      for (const fact of Array.isArray(parsed?.facts) ? parsed.facts : []) {
        for (const ref of Array.isArray(fact?.refs) ? fact.refs : []) {
          if (ref?.kind === 'conditionGroup' && ref.id === groupId) out.push(`事实「${fact.title || '未命名事实'}」`)
          else if (ref?.kind === 'conditionCase' && ref.groupId === groupId) out.push(`事实「${fact.title || '未命名事实'}」· ${wbCaseLabel(group, Array.isArray(group?.cases) ? group.cases.find(item => item?.id === ref.caseId) : null)}`)
        }
      }
      for (const other of Array.isArray(parsed?.conditionGroups) ? parsed.conditionGroups : []) {
        if (!other || other.id === groupId) continue
        for (const ref of Array.isArray(other?.refs) ? other.refs : []) {
          if (ref?.kind === 'conditionGroup' && ref.id === groupId) out.push(`条件组「${other.title || '未命名条件组'}」`)
          else if (ref?.kind === 'conditionCase' && ref.groupId === groupId) out.push(`条件组「${other.title || '未命名条件组'}」· ${wbCaseLabel(group, Array.isArray(group?.cases) ? group.cases.find(item => item?.id === ref.caseId) : null)}`)
        }
      }
      return [...new Set(out)]
    }
    const baselineDraftFromRecord = (kind, record = {}) => {
      const r = record || {}
      const sources = Array.isArray(r.sources) ? r.sources.slice() : []
      const participants = (Array.isArray(r.participants) ? r.participants : [])
        .map(item => ({ entityRef: item.entityRef || item.entityId || item.key || '', role: item.role || '' }))
      if (kind === 'entity') {
        const types = entityTypesOf(r)
        return {
          name: r.name || '', types: types.length ? types : ['person'],
          aliasesText: (Array.isArray(r.aliases) ? r.aliases : []).join('、'),
          note: r.note || '', sources, uncertain: r.uncertain === true,
        }
      }
      if (kind === 'fact') {
        return {
          category: factCategoryOf(r.category || 'fact'), title: r.title || '', text: r.text || '',
          entityRefs: Array.isArray(r.entityRefs) ? r.entityRefs.slice() : [], participants,
          refs: normalizeClientRefs(r.refs),
          relationType: r.relationType || '', validFrom: r.validFrom || '', validTo: r.validTo || '',
          note: r.note || '', sources, uncertain: r.uncertain === true,
        }
      }
      if (kind === 'event') {
        return {
          title: r.title || '', text: r.text || '', occurredAt: r.occurredAt || '', placeRef: r.placeRef || '',
          participants, result: r.result || '', note: r.note || '', sources, uncertain: r.uncertain === true,
        }
      }
      if (kind === 'roleView') {
        return {
          ownerRef: r.ownerRef || '', about: r.about || '', awareness: r.awareness || '知道',
          attitude: r.attitude || '', note: r.note || '', targetKind: r.targetKind || '', targetId: r.targetId || '',
          sources, uncertain: r.uncertain === true,
        }
      }
      if (kind === 'latentSetting') {
        return {
          title: r.title || '', text: r.text || '', condition: r.condition || '',
          entityRefs: Array.isArray(r.entityRefs) ? r.entityRefs.slice() : [],
          note: r.note || '', sources, uncertain: r.uncertain === true,
        }
      }
      if (kind === 'presetNode') {
        return {
          title: r.title || '', text: r.text || '', timeAnchor: r.timeAnchor || '', trigger: r.trigger || '',
          entityRefs: Array.isArray(r.entityRefs) ? r.entityRefs.slice() : [],
          branch: r.branch || '', dependsOnText: (Array.isArray(r.dependsOn) ? r.dependsOn : []).join('、'),
          note: r.note || '', sources, uncertain: r.uncertain === true,
        }
      }
      if (kind === 'conditionGroup') {
        return {
          title: r.title || '', uncertain: r.uncertain === true,
          cases: (Array.isArray(r.cases) ? r.cases : []).map(item => ({ id: item.id, text: item.text || '' })),
          refs: normalizeClientRefs(r.refs),
        }
      }
      return {
        title: r.title || '', kind: r.kind === 'runtime' ? 'runtime' : 'entry', text: r.text || '',
        trigger: r.trigger || '', note: r.note || '', sources,
      }
    }
    const baselineDraftToData = (kind, draft) => {
      if (kind === 'entity') {
        return {
          name: draft.name, types: draft.types, aliases: splitList(draft.aliasesText),
          note: draft.note, sources: draft.sources, uncertain: draft.uncertain === true,
        }
      }
      if (kind === 'fact') {
        return {
          category: draft.category, title: draft.title, text: draft.text,
          entityRefs: draft.entityRefs, participants: (draft.participants || []).filter(item => item.entityRef),
          refs: normalizeClientRefs(draft.refs),
          relationType: draft.relationType, validFrom: draft.validFrom, validTo: draft.validTo,
          note: draft.note, sources: draft.sources, uncertain: draft.uncertain === true,
        }
      }
      if (kind === 'event') {
        return {
          title: draft.title, text: draft.text, occurredAt: draft.occurredAt, placeRef: draft.placeRef,
          participants: (draft.participants || []).filter(item => item.entityRef),
          result: draft.result, note: draft.note, sources: draft.sources, uncertain: draft.uncertain === true,
        }
      }
      if (kind === 'roleView') {
        return {
          ownerRef: draft.ownerRef, about: draft.about, awareness: draft.awareness, attitude: draft.attitude,
          note: draft.note, targetKind: draft.targetKind, targetId: draft.targetKind ? draft.targetId : '',
          sources: draft.sources, uncertain: draft.uncertain === true,
        }
      }
      if (kind === 'latentSetting') {
        return {
          title: draft.title, text: draft.text, condition: draft.condition, entityRefs: draft.entityRefs,
          note: draft.note, sources: draft.sources, uncertain: draft.uncertain === true,
        }
      }
      if (kind === 'presetNode') {
        return {
          title: draft.title, text: draft.text, timeAnchor: draft.timeAnchor, trigger: draft.trigger,
          entityRefs: draft.entityRefs, branch: draft.branch, dependsOn: splitList(draft.dependsOnText),
          note: draft.note, sources: draft.sources, uncertain: draft.uncertain === true,
        }
      }
      if (kind === 'conditionGroup') {
        return { title: draft.title, uncertain: draft.uncertain === true, cases: draft.cases, refs: normalizeClientRefs(draft.refs) }
      }
      return {
        title: draft.title, kind: draft.kind, text: draft.text, trigger: draft.trigger,
        note: draft.note, sources: draft.sources,
      }
    }
    // 把待保存修改叠加到当前视图的解析数据上，让界面与再次打开的表单先看到修改后的内容；新增记录无正式标识，仍只在待保存修改里展示。
    const applyPendingWorldbookEdits = (parsed, rules, operations) => {
      const source = parsed && typeof parsed === 'object' ? parsed : {}
      const next = { ...source }
      for (const [kind, collection] of Object.entries(WB_EDIT_COLLECTIONS)) {
        if (kind === 'rule') continue
        next[collection] = Array.isArray(source[collection]) ? source[collection].slice() : []
      }
      let nextRules = Array.isArray(rules) ? rules.slice() : []
      for (const op of Array.isArray(operations) ? operations : []) {
        const kind = op?.kind
        const action = op?.op
        const data = op?.data && typeof op.data === 'object' && !Array.isArray(op.data) ? op.data : null
        if (kind === 'rule') {
          const id = String(op?.id ?? data?.id ?? '')
          if (!id) continue
          if (action === 'delete') nextRules = nextRules.filter(item => item?.id !== id)
          else if (action === 'update' && data) nextRules = nextRules.map(item => item?.id === id ? { ...item, ...data, id } : item)
          else if (action === 'add' && data) nextRules = [...nextRules.filter(item => item?.id !== id), { ...data, id }]
          continue
        }
        const collection = WB_EDIT_COLLECTIONS[kind]
        if (!collection) continue
        const idKey = kind === 'entity' ? 'key' : 'id'
        const id = String(op?.id ?? data?.[idKey] ?? '')
        if (!id) continue
        const list = next[collection]
        if (action === 'delete') {
          next[collection] = list.filter(item => item?.[idKey] !== id)
          continue
        }
        if (action === 'update' && data) {
          next[collection] = list.map(item => {
            if (item?.[idKey] !== id) return item
            if (kind === 'conditionGroup') {
              const merged = { ...item, ...data, id: item.id }
              if (Array.isArray(data.cases)) {
                const patch = new Map(data.cases.map(change => [change?.id, change?.text]))
                merged.cases = (Array.isArray(item.cases) ? item.cases : [])
                  .map(branch => patch.has(branch?.id) ? { ...branch, text: patch.get(branch.id) } : branch)
              }
              if (!Array.isArray(merged.refs) || !merged.refs.length) delete merged.refs
              return merged
            }
            const merged = { ...item, ...data, [idKey]: item[idKey] }
            if (kind === 'entity') {
              if (Array.isArray(data.types) && data.types.length) merged.entityType = data.types[0]
              if (Array.isArray(merged.aliases)) merged.aliases = merged.aliases.filter(alias => alias && alias !== merged.name)
              if (Array.isArray(merged.sources)) {
                if (merged.sources.length) delete merged.manual
                else merged.manual = true
              }
            }
            if ((kind === 'fact' || kind === 'conditionGroup') && (!Array.isArray(merged.refs) || !merged.refs.length)) delete merged.refs
            return merged
          })
        }
      }
      return { parsed: next, rules: nextRules }
    }
    const downloadText = (filename, text) => {
      if (typeof window === 'undefined' || typeof window.document === 'undefined') return false
      if (typeof window.Blob !== 'function' || !window.URL || typeof window.URL.createObjectURL !== 'function') return false
      try {
        const url = window.URL.createObjectURL(new window.Blob([text], { type: 'application/json' }))
        const anchor = window.document.createElement('a')
        anchor.href = url
        anchor.download = filename
        anchor.style.display = 'none'
        window.document.body.appendChild(anchor)
        anchor.click()
        anchor.remove()
        setTimeout(() => { try { window.URL.revokeObjectURL(url) } catch { /* ignore */ } }, 1000)
        return true
      } catch {
        return false
      }
    }
    const copyText = async text => {
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text)
          return true
        }
      } catch { /* ignore */ }
      return false
    }
    const formatLocalDateTime = value => {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      const pad = number => String(number).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }
    const formatDurationMs = value => {
      const ms = Math.max(0, Number(value) || 0)
      if (ms > 0 && ms < 1000) return '不到 1 秒'
      const seconds = Math.floor(ms / 1000)
      if (seconds < 60) return `${seconds} 秒`
      const minutes = Math.floor(seconds / 60)
      if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`
      return `${Math.floor(minutes / 60)} 时 ${minutes % 60} 分`
    }
    const formatElapsedText = (startedAt, finishedAt = '') => {
      const start = Date.parse(startedAt || '')
      if (!Number.isFinite(start)) return ''
      const end = finishedAt ? Date.parse(finishedAt) : Date.now()
      if (!Number.isFinite(end)) return ''
      return formatDurationMs(Math.max(0, end - start))
    }
    const formatRecallAuditForDisplay = item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return item
      return item.at ? { ...item, at: formatLocalDateTime(item.at) } : item
    }

    const CSS = `
.sbs-root { box-sizing: border-box; width: 100%; height: 100%; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; -webkit-overflow-scrolling: touch; padding: 10px 12px 24px; }
.sbs-root, .sbs-root * { box-sizing: border-box; }
[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]:has(.sbs-root) { background: var(--fk-s-base-bgSolid, Canvas); }
[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open] .sbs-root { background: var(--fk-s-base-bgSolid, Canvas); }
.sbs-panel { display: flex; flex-direction: column; gap: 12px; min-width: 0; color: var(--dsw-alias-label-primary, inherit); font-size: 13px; }
.sbs-panel > * { flex-shrink: 0; }
.sbs-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.sbs-head h2 { margin: 0; font-size: 16px; }
.sbs-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.sbs-tabs { display: flex; flex-wrap: wrap; gap: 6px; border-bottom: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 16%, transparent)); padding-bottom: 8px; }
.sbs-tab { border: 0; background: transparent; color: inherit; padding: 6px 10px; border-radius: 6px; cursor: pointer; opacity: .75; }
.sbs-tab-active { background: color-mix(in srgb, currentColor 10%, transparent); opacity: 1; font-weight: 600; }
.sbs-subtabs { gap: 4px; margin-top: -6px; border-bottom: 0; padding-bottom: 0; }
.sbs-subtabs .sbs-tab { padding: 4px 9px; font-size: 12px; }
.sbs-card { border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 16%, transparent)); border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
.sbs-card-title { font-weight: 600; }
.sbs-muted { opacity: .68; font-size: 12px; }
.sbs-text { white-space: pre-wrap; line-height: 1.55; }
.sbs-actions { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.sbs-btn { border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 20%, transparent)); background: transparent; color: inherit; border-radius: 6px; padding: 5px 9px; cursor: pointer; }
.sbs-btn:disabled { opacity: .45; cursor: default; }
.sbs-btn-primary { background: color-mix(in srgb, currentColor 10%, transparent); font-weight: 600; }
.sbs-btn-danger { border-color: color-mix(in srgb, #c73a3a 55%, transparent); }
.sbs-form { border: 1px dashed var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 22%, transparent)); border-radius: 8px; padding: 10px; display: flex; flex-direction: column; gap: 8px; }
.sbs-field { display: flex; flex-direction: column; gap: 3px; }
.sbs-field-row { display: flex; flex-wrap: wrap; gap: 8px; }
.sbs-field-row .sbs-field { flex: 1 1 120px; }
.sbs-input, .sbs-textarea, .sbs-select { border: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 18%, transparent)); background: transparent; color: inherit; border-radius: 6px; padding: 6px 8px; font: inherit; }
.sbs-textarea { min-height: 80px; resize: vertical; }
.sbs-multi { min-height: 84px; }
.sbs-empty { opacity: .7; padding: 6px 0; }
.sbs-error { color: #c73a3a; white-space: pre-wrap; }
.sbs-notice { color: #2e7d49; }
.sbs-warning { color: #a35c00; font-size: 12px; }
.sbs-progress { height: 8px; border-radius: 999px; overflow: hidden; background: color-mix(in srgb, currentColor 12%, transparent); }
.sbs-progress-fill { height: 100%; border-radius: 999px; background: var(--dsw-alias-state-business-primary, #2f6fed); transition: width .2s ease; }
.sbs-model-progress { display: flex; flex-direction: column; gap: 6px; margin-top: 8px; }
.sbs-progress-detail { display: flex; flex-direction: column; gap: 4px; }
.sbs-progress-steps { display: flex; flex-wrap: wrap; gap: 6px; }
.sbs-progress-step { padding: 2px 8px; border: 1px solid color-mix(in srgb, currentColor 18%, transparent); border-radius: 999px; font-size: 12px; opacity: .68; }
.sbs-progress-step-active { opacity: 1; border-color: var(--dsw-alias-state-business-primary, #2f6fed); font-weight: 600; }
.sbs-progress-step-done { opacity: .85; }
.sbs-progress-indeterminate-fill { width: 35%; animation: sbs-progress-indeterminate 1.2s ease-in-out infinite; }
@keyframes sbs-progress-indeterminate { from { transform: translateX(-120%); } to { transform: translateX(320%); } }
.sbs-pre { white-space: pre-wrap; word-break: break-word; background: color-mix(in srgb, currentColor 5%, transparent); border-radius: 6px; padding: 8px; max-height: 360px; overflow: auto; }
.sbs-details { border-top: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 12%, transparent)); padding-top: 8px; }
.sbs-details summary { cursor: pointer; font-weight: 600; }
.sbs-pagination { display: flex; flex-direction: column; gap: 6px; padding: 6px 0; }
.sbs-entry { border-left: 2px solid color-mix(in srgb, currentColor 16%, transparent); padding-left: 8px; margin-top: 4px; }
.sbs-entry summary { cursor: pointer; font-weight: 600; overflow-wrap: anywhere; }
.sbs-entry-body { display: flex; flex-direction: column; gap: 4px; margin-top: 4px; }
.sbs-version { border-left: 2px solid color-mix(in srgb, currentColor 18%, transparent); padding-left: 8px; margin-top: 6px; }
.sbs-badge { display: inline-block; border: 1px solid currentColor; border-radius: 999px; padding: 0 6px; font-size: 11px; opacity: .7; margin-left: 4px; }
.sbs-log-level { margin-left: 0; opacity: 1; }
.sbs-log-level-debug { color: #6b7280; }
.sbs-log-level-info { color: #2f6fed; }
.sbs-log-level-warn { color: #a35c00; }
.sbs-log-level-error { color: #c73a3a; }
.sbs-detail { border-top: 1px dashed var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 16%, transparent)); padding-top: 8px; display: flex; flex-direction: column; gap: 10px; }
.sbs-section { display: flex; flex-direction: column; gap: 6px; }
.sbs-section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.sbs-section-title { font-weight: 600; }
.sbs-subitem { border-left: 2px solid color-mix(in srgb, currentColor 16%, transparent); padding-left: 8px; display: flex; flex-direction: column; gap: 4px; }
.sbs-participant { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.sbs-participant .sbs-select { flex: 1 1 140px; }
.sbs-participant .sbs-input { flex: 1 1 100px; }
`

    function Field({ label, children }) {
      return h('label', { className: 'sbs-field' }, h('span', null, label), children)
    }

    function FormActions({ busy, onCancel, label = '保存' }) {
      return h('div', { className: 'sbs-actions' },
        h('button', { type: 'submit', className: 'sbs-btn sbs-btn-primary', disabled: busy }, busy ? '保存中…' : label),
        h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: onCancel }, '取消'))
    }

    function PagedList({ items, renderItem, emptyText = '暂无', resetKey = '', pageSize = SBS_LIST_PAGE_SIZE }) {
      const list = Array.isArray(items) ? items : []
      const [page, setPage] = React.useState(1)
      const [jump, setJump] = React.useState('')
      const pageCount = Math.max(1, Math.ceil(list.length / pageSize))
      const safePage = Math.min(Math.max(1, page), pageCount)
      React.useEffect(() => {
        setPage(1)
        setJump('')
      }, [resetKey])
      if (!list.length) return h('div', { className: 'sbs-empty' }, emptyText)
      const start = (safePage - 1) * pageSize
      const rows = list.slice(start, start + pageSize).map((item, index) => renderItem(item, start + index))
      if (pageCount <= 1) return h(React.Fragment, null, ...rows)
      const goTo = value => {
        const next = Number(value)
        if (!Number.isInteger(next)) return
        setPage(Math.min(pageCount, Math.max(1, next)))
        setJump('')
      }
      return h('div', { className: 'sbs-paged' },
        h('div', { className: 'sbs-pagination' },
          h('div', { className: 'sbs-muted' }, `第 ${safePage}/${pageCount} 页 · 共 ${list.length} 条`),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: safePage <= 1, onClick: () => goTo(1) }, '第一页'),
            h('button', { type: 'button', className: 'sbs-btn', disabled: safePage <= 1, onClick: () => goTo(safePage - 1) }, '上一页'),
            h('input', {
              type: 'number',
              className: 'sbs-input',
              style: { width: '76px' },
              min: 1,
              max: pageCount,
              value: jump,
              placeholder: '页码',
              'aria-label': '跳转页码',
              onChange: event => setJump(event.target.value),
              onKeyDown: event => {
                if (event.key !== 'Enter' || !jump.trim()) return
                event.preventDefault()
                goTo(jump)
              },
            }),
            h('button', { type: 'button', className: 'sbs-btn', disabled: !jump.trim(), onClick: () => goTo(jump) }, '跳转'),
            h('button', { type: 'button', className: 'sbs-btn', disabled: safePage >= pageCount, onClick: () => goTo(safePage + 1) }, '下一页'),
            h('button', { type: 'button', className: 'sbs-btn', disabled: safePage >= pageCount, onClick: () => goTo(pageCount) }, '最后一页'))),
        rows)
    }

    function ParticipantsEditor({ value, entities, onChange, hint }) {
      const rows = Array.isArray(value) ? value : []
      const update = (index, key, next) => {
        onChange(rows.map((row, i) => i === index ? { ...row, [key]: next } : row))
      }
      return h('div', { className: 'sbs-section' },
        h('div', { className: 'sbs-muted' }, hint || '参与实体与角色（至少两项；每项选择一个实体并填写角色）'),
        rows.map((row, index) => h('div', { className: 'sbs-participant', key: index },
          h('select', {
            className: 'sbs-select', value: row.entityId || '',
            onChange: event => update(index, 'entityId', event.target.value),
          },
          h('option', { value: '' }, '选择实体'),
          entities.map(entity => h('option', { key: entity.id, value: entity.id }, `${entity.data.name}（${entityTypeLabel(entity.data)}）`))),
          h('input', { className: 'sbs-input', placeholder: '角色／关系', value: row.role || '', onChange: event => update(index, 'role', event.target.value) }),
          h('button', { type: 'button', className: 'sbs-btn', onClick: () => onChange(rows.filter((_, i) => i !== index)) }, '移除'))),
        h('div', { className: 'sbs-actions' },
          h('button', { type: 'button', className: 'sbs-btn', onClick: () => onChange([...rows, { entityId: '', role: '' }]) }, '加一项')))
    }

    function EntityForm({ draft, setDraft, onSubmit, onCancel, busy }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      const toggleType = (value, checked) => {
        const current = entityTypesOf(draft)
        if (!checked && current.length <= 1 && current.includes(value)) return
        const types = checked ? [...new Set([...current, value])] : current.filter(type => type !== value)
        setDraft(prev => ({ ...prev, types, entityType: types[0] || prev.entityType }))
      }
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, draft.id ? '编辑实体' : '新增实体'),
        h('div', { className: 'sbs-field-row' },
          h(Field, { label: '类型（可多选）' }, h('div', { className: 'sbs-actions' },
            ENTITY_TYPES.map(([value, label]) => h('label', { key: value, className: 'sbs-muted' },
              h('input', {
                type: 'checkbox',
                checked: entityTypesOf(draft).includes(value),
                onChange: event => toggleType(value, event.target.checked),
              }), ` ${label}`)))),
          h(Field, { label: '名称' }, h('input', { className: 'sbs-input', value: draft.name, required: true, onChange: event => set('name', event.target.value) }))),
        h(Field, { label: '别名（逗号或换行分隔）' }, h('input', { className: 'sbs-input', value: draft.aliases, onChange: event => set('aliases', event.target.value) })),
        h(Field, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h('div', { className: 'sbs-muted' }, '人物和地点可以分别管理档案、视角、规则与普通物品；普通物品升为关键物品后会成为实体。'),
        h(FormActions, { busy, onCancel }))
    }

    function FactForm({ draft, setDraft, entities, onSubmit, onCancel, busy }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      const category = draft.category || 'fact'
      const activeIds = new Set(entities.map(entity => entity.id))
      const staleIds = [...new Set([
        ...(draft.entityRefs || []),
        ...(draft.participants || []).map(item => item.entityId),
      ].filter(id => id && !activeIds.has(id)))]
      const clearStale = () => {
        setDraft(prev => ({
          ...prev,
          entityRefs: (prev.entityRefs || []).filter(id => activeIds.has(id)),
          participants: (prev.participants || []).filter(item => !item.entityId || activeIds.has(item.entityId)),
        }))
      }
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, `${draft.id ? '编辑' : '新增'}${category === 'relation' ? '关系' : '事实'}`),
        h(Field, { label: '类别' }, h('select', { className: 'sbs-select', value: category, onChange: event => set('category', event.target.value) },
          FACT_CATEGORIES.map(([value, label]) => h('option', { key: value, value }, label)))),
        h(Field, { label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
        h(Field, { label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
        category === 'relation'
          ? h(React.Fragment, null,
            h(Field, { label: '关系类型' }, h('input', { className: 'sbs-input', value: draft.relationType, required: true, placeholder: '如：创办人、持有、隶属', onChange: event => set('relationType', event.target.value) })),
            h(ParticipantsEditor, { value: draft.participants, entities, onChange: value => set('participants', value) }),
            h('div', { className: 'sbs-muted' }, '关系会同时作为连接显示，参与的实体自动关联。'))
          : h(Field, { label: '关联实体（可多选；不选时只保存，不参与召回）' },
            h('select', {
              className: 'sbs-select sbs-multi', multiple: true, size: Math.min(6, Math.max(2, entities.length)),
              value: draft.entityRefs,
              onChange: event => set('entityRefs', Array.from(event.target.selectedOptions).map(option => option.value)),
            }, entities.map(entity => h('option', { key: entity.id, value: entity.id }, `${entity.data.name}（${entityTypeLabel(entity.data)}）`)))),
        category === 'relation'
          ? null
          : h(React.Fragment, null,
            h(ParticipantsEditor, {
              value: draft.participants, entities, onChange: value => set('participants', value),
              hint: '参与实体与角色（可空；原文涉及多个实体时填写）',
            }),
            h('div', { className: 'sbs-muted' }, '关联实体和参与实体都会用于关联和召回。')),
        staleIds.length
          ? h('div', { className: 'sbs-warning' },
            `引用了不存在的实体：${[...new Set(staleIds)].join('、')}。请先恢复实体或移除引用后再保存。`,
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: clearStale }, '移除无效引用'))
          : null,
        h('div', { className: 'sbs-field-row' },
          h(Field, { label: '故事内开始（可空）' }, h('input', { className: 'sbs-input', value: draft.validFrom, onChange: event => set('validFrom', event.target.value) })),
          h(Field, { label: '故事内结束（可空）' }, h('input', { className: 'sbs-input', value: draft.validTo, onChange: event => set('validTo', event.target.value) }))),
        h(Field, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h('label', { className: 'sbs-muted' },
          h('input', { type: 'checkbox', checked: draft.uncertain === true, onChange: event => set('uncertain', event.target.checked) }), ' 标记存疑'),
        h(FormActions, { busy, onCancel }))
    }

    function EventForm({ draft, setDraft, entities, places, onSubmit, onCancel, busy }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      const activeIds = new Set(entities.map(entity => entity.id))
      const stalePlace = Boolean(draft.placeId) && !activeIds.has(draft.placeId)
      const staleParticipants = (draft.participants || []).filter(item => item.entityId && !activeIds.has(item.entityId)).map(item => item.entityId)
      const clearStale = () => {
        if (stalePlace) set('placeId', '')
        if (staleParticipants.length) set('participants', (draft.participants || []).filter(item => !item.entityId || activeIds.has(item.entityId)))
      }
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, draft.id ? '编辑事件' : '新增事件'),
        h(Field, { label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
        h(Field, { label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
        h('div', { className: 'sbs-field-row' },
          h(Field, { label: '发生时间（故事内，可空）' }, h('input', { className: 'sbs-input', value: draft.occurredAt, onChange: event => set('occurredAt', event.target.value) })),
          h(Field, { label: '地点（可空）' }, h('select', { className: 'sbs-select', value: draft.placeId, onChange: event => set('placeId', event.target.value) },
            h('option', { value: '' }, '无'),
            stalePlace ? h('option', { value: draft.placeId }, '已删除的地点实体（请重选或移除）') : null,
            places.map(place => h('option', { key: place.id, value: place.id }, place.data.name))))),
        stalePlace || staleParticipants.length
          ? h('div', { className: 'sbs-warning' },
            `存在无效引用：${[stalePlace ? '地点' : '', ...staleParticipants].filter(Boolean).join('、')}。请先恢复实体或移除引用后再保存。`,
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: clearStale }, '移除无效引用'))
          : null,
        h(ParticipantsEditor, { value: draft.participants, entities, onChange: value => set('participants', value) }),
        h(Field, { label: '结果／变化（可空）' }, h('input', { className: 'sbs-input', value: draft.result, onChange: event => set('result', event.target.value) })),
        h(Field, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h(FormActions, { busy, onCancel }))
    }

    function ProfileForm({ draft, setDraft, onSubmit, onCancel, busy, ownerName }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, `${draft.id ? '编辑' : '新增'}人物档案 · ${ownerName}`),
        h(Field, { label: '类别' }, h('select', { className: 'sbs-select', value: draft.category, onChange: event => set('category', event.target.value) },
          CATEGORIES.map(category => h('option', { key: category, value: category }, category)))),
        h(Field, { label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
        h(FormActions, { busy, onCancel }))
    }

    function ViewForm({ draft, setDraft, onSubmit, onCancel, busy, ownerName }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, `${draft.id ? '编辑' : '新增'}角色视角 · ${ownerName}`),
        h(Field, { label: '关于（命题或对象，可不对应已有事实）' }, h('input', { className: 'sbs-input', value: draft.about, required: true, onChange: event => set('about', event.target.value) })),
        h('div', { className: 'sbs-field-row' },
          h(Field, { label: '知晓' }, h('input', { className: 'sbs-input', placeholder: '知道／未听闻／不知道', value: draft.awareness, onChange: event => set('awareness', event.target.value) })),
          h(Field, { label: '态度' }, h('input', { className: 'sbs-input', placeholder: '相信／怀疑／不信', value: draft.attitude, onChange: event => set('attitude', event.target.value) }))),
        h(Field, { label: '来源引用（记录编号，可空，逗号分隔）' }, h('input', { className: 'sbs-input', value: draft.sourceRefs, onChange: event => set('sourceRefs', event.target.value) })),
        h(Field, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h(FormActions, { busy, onCancel }))
    }

    function RuleForm({ draft, setDraft, onSubmit, onCancel, busy, ownerName }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, `${draft.id ? '编辑' : '新增'}地点规则 · ${ownerName}`),
        h(Field, { label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
        h(Field, { label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
        h(Field, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h(FormActions, { busy, onCancel }))
    }

    function ItemForm({ draft, setDraft, onSubmit, onCancel, busy, ownerName }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, `${draft.id ? '编辑' : '新增'}普通物品 · ${ownerName}`),
        h('div', { className: 'sbs-field-row' },
          h(Field, { label: '物品名' }, h('input', { className: 'sbs-input', value: draft.name, required: true, onChange: event => set('name', event.target.value) })),
          h(Field, { label: '数量（可空）' }, h('input', { className: 'sbs-input', value: draft.quantity, onChange: event => set('quantity', event.target.value) }))),
        h(Field, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h('div', { className: 'sbs-muted' }, '普通物品只属于该人物；升为关键物品后成为独立实体，并自动建立“持有”关系。'),
        h(FormActions, { busy, onCancel }))
    }

    function BaselineSourcePicker({ value, onChange, entries }) {
      const options = Array.isArray(entries) ? entries : []
      const current = Array.isArray(value) ? value : []
      const [query, setQuery] = React.useState('')
      if (!options.length) return h('div', { className: 'sbs-muted' }, '来源条目为空')
      const keyword = query.trim().toLowerCase()
      const selected = new Set(current)
      const filtered = options.filter(entry => {
        if (!keyword) return true
        return [entry.title, entry.comment, entry.ref, entry.content].some(field => String(field || '').toLowerCase().includes(keyword))
      })
      const visible = filtered.slice(0, 80)
      const toggle = (ref, checked) => {
        const next = checked ? [...new Set([...current, ref])] : current.filter(item => item !== ref)
        onChange(next)
      }
      return h('div', { className: 'sbs-field' },
        h('div', { className: 'sbs-field-label' }, '来源条目（可多选；不选将记为人工新增）'),
        h('input', {
          className: 'sbs-input',
          type: 'search',
          placeholder: '搜索来源条目（标题、编号、正文）',
          value: query,
          onChange: event => setQuery(event.target.value),
        }),
        h('div', { className: 'sbs-muted' }, `已选 ${current.length} 个 · 匹配 ${filtered.length} 个`),
        current.length
          ? h('div', { className: 'sbs-actions' },
            current.map(ref => {
              const entry = options.find(item => item.ref === ref)
              return h('button', {
                key: `selected-${ref}`,
                type: 'button', className: 'sbs-btn',
                onClick: () => toggle(ref, false),
              }, `已选：${entry?.title || entry?.comment || ref} ×`)
            }))
          : null,
        visible.length
          ? h('div', {
            className: 'sbs-subitem',
            style: { maxHeight: '220px', overflowY: 'auto' },
          },
            visible.map(entry => h('label', {
              key: entry.ref,
              className: 'sbs-muted',
              style: { display: 'block' },
            },
              h('input', {
                type: 'checkbox',
                checked: selected.has(entry.ref),
                onChange: event => toggle(entry.ref, event.target.checked),
              }),
              ` ${entry.title || entry.comment || entry.ref}（${entry.ref}）`)))
          : h('div', { className: 'sbs-muted' }, '没有匹配的来源条目'),
        filtered.length > visible.length
          ? h('div', { className: 'sbs-muted' }, `还有 ${filtered.length - visible.length} 个未显示，请输入关键词缩小范围。`)
          : null)
    }

    function BaselineParticipantsEditor({ value, onChange, entities }) {
      const rows = Array.isArray(value) ? value : []
      const update = (index, patch) => onChange(rows.map((row, rowIndex) => rowIndex === index ? { ...row, ...patch } : row))
      return h('div', { className: 'sbs-section' },
        h('div', { className: 'sbs-muted' }, '参与实体与角色'),
        rows.map((row, index) => h('div', { className: 'sbs-participant', key: index },
          h('select', {
            className: 'sbs-select', value: row.entityRef || '',
            onChange: event => update(index, { entityRef: event.target.value }),
          },
            h('option', { value: '' }, '选择实体'),
            entities.map(entity => h('option', { key: entity.key, value: entity.key }, `${entity.name || entity.key}（${entityTypeLabel(entity)}）`))),
          h('input', {
            className: 'sbs-input', placeholder: '角色，如：持有者、见证者', value: row.role || '',
            onChange: event => update(index, { role: event.target.value }),
          }),
          h('button', { type: 'button', className: 'sbs-btn', onClick: () => onChange(rows.filter((_, rowIndex) => rowIndex !== index)) }, '移除'))),
        h('div', { className: 'sbs-actions' },
          h('button', { type: 'button', className: 'sbs-btn', onClick: () => onChange([...rows, { entityRef: '', role: '' }]) }, '添加参与实体')))
    }

    function BaselineRefsEditor({ parsed, refs, onChange }) {
      const current = normalizeClientRefs(refs)
      const [kind, setKind] = React.useState('conditionCase')
      const [targetId, setTargetId] = React.useState('')
      const [groupId, setGroupId] = React.useState('')
      const [caseId, setCaseId] = React.useState('')
      const collections = {
        fact: Array.isArray(parsed?.facts) ? parsed.facts : [],
        event: Array.isArray(parsed?.events) ? parsed.events : [],
        latentSetting: Array.isArray(parsed?.latentSettings) ? parsed.latentSettings : [],
        presetNode: Array.isArray(parsed?.presetNodes) ? parsed.presetNodes : [],
        conditionGroup: Array.isArray(parsed?.conditionGroups) ? parsed.conditionGroups : [],
      }
      const groups = collections.conditionGroup
      const group = groups.find(item => item && item.id === groupId) || null
      const cases = group && Array.isArray(group.cases) ? group.cases : []
      const add = () => {
        const next = kind === 'conditionCase'
          ? (groupId && caseId ? { kind, groupId, caseId } : null)
          : (targetId ? { kind, id: targetId } : null)
        if (!next) return
        const key = wbRefKey(next)
        if (current.some(ref => wbRefKey(ref) === key)) return
        onChange([...current, next])
        setTargetId('')
        setCaseId('')
      }
      return h(Field, { label: '引用其他记录（可多选；人物档案可引用条件分支，正文可留空）' },
        current.length
          ? h('div', { className: 'sbs-subitem' }, current.map((ref, index) => h('div', { className: 'sbs-field-row', key: `ref-${wbRefKey(ref)}-${index}` },
            h('span', null, resolveClientRef(parsed, ref).title || ref.id || ref.caseId || ''),
            h('button', { type: 'button', className: 'sbs-btn', onClick: () => onChange(current.filter((_, itemIndex) => itemIndex !== index)) }, '移除'))))
          : h('div', { className: 'sbs-muted' }, '暂无引用'),
        h('div', { className: 'sbs-field-row' },
          h('select', {
            className: 'sbs-select', value: kind,
            onChange: event => { setKind(event.target.value); setTargetId(''); setGroupId(''); setCaseId('') },
          }, WB_REF_KINDS.map(value => h('option', { key: value, value }, WB_REF_KIND_LABEL[value] || value))),
          kind === 'conditionCase'
            ? h(React.Fragment, null,
              h('select', {
                className: 'sbs-select', value: groupId,
                onChange: event => { setGroupId(event.target.value); setCaseId('') },
              }, h('option', { value: '' }, '选择条件组'),
              groups.map(item => h('option', { key: item.id, value: item.id }, item.title || item.id))),
              h('select', {
                className: 'sbs-select', value: caseId, disabled: !groupId,
                onChange: event => setCaseId(event.target.value),
              }, h('option', { value: '' }, '选择分支'),
              cases.map(branch => h('option', { key: branch.id, value: branch.id }, wbCaseLabel(group, branch)))))
            : h('select', {
              className: 'sbs-select', value: targetId,
              onChange: event => setTargetId(event.target.value),
            }, h('option', { value: '' }, '选择目标记录'),
            (collections[kind] || []).map(item => h('option', { key: item.id, value: item.id }, baselineRecordLabel(kind, item)))),
          h('button', { type: 'button', className: 'sbs-btn', onClick: add }, '添加引用')))
    }

    function BaselineRecordForm({ kind, draft, setDraft, onSubmit, onCancel, busy, entities, entries, parsed, isNew, lockOwner = false }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      const refsEditor = h(BaselineRefsEditor, { key: 'refs', parsed, refs: draft.refs, onChange: value => set('refs', value) })
      const referenceOnly = kind === 'fact' && draft.category === 'profile' && normalizeClientRefs(draft.refs).length > 0
      const sourcePicker = h(BaselineSourcePicker, { value: draft.sources || [], onChange: value => set('sources', value), entries })
      const uncertainBox = h('label', { className: 'sbs-muted' },
        h('input', { type: 'checkbox', checked: draft.uncertain === true, onChange: event => set('uncertain', event.target.checked) }), ' 标记存疑')
      const entitiesForRefs = (Array.isArray(entities) ? entities : [])
      const entityRefSelect = h(Field, { label: '关联实体（可多选）' },
        h('select', {
          className: 'sbs-select sbs-multi', multiple: true, size: Math.min(6, Math.max(2, entitiesForRefs.length)),
          value: draft.entityRefs || [],
          onChange: event => set('entityRefs', Array.from(event.target.selectedOptions).map(option => option.value)),
        }, entitiesForRefs.map(entity => h('option', { key: entity.key, value: entity.key }, `${entity.name || entity.key}（${entityTypeLabel(entity)}）`))))
      const toggleType = (value, checked) => {
        const current = Array.isArray(draft.types) ? draft.types : []
        set('types', checked ? [...new Set([...current, value])] : current.filter(item => item !== value))
      }
      let body
      if (kind === 'entity') {
        body = [
          h(Field, { key: 'name', label: '名称' }, h('input', { className: 'sbs-input', value: draft.name, required: true, onChange: event => set('name', event.target.value) })),
          h(Field, { key: 'types', label: '类型' }, h('div', { className: 'sbs-actions' },
            ENTITY_TYPES.map(([value, label]) => h('label', { key: value, className: 'sbs-muted' },
              h('input', { type: 'checkbox', checked: (draft.types || []).includes(value), onChange: event => toggleType(value, event.target.checked) }), ` ${label}`)))),
          h(Field, { key: 'aliases', label: '别名（逗号或换行分隔）' }, h('input', { className: 'sbs-input', value: draft.aliasesText, onChange: event => set('aliasesText', event.target.value) })),
          h(Field, { key: 'note', label: '说明' }, h('textarea', { className: 'sbs-textarea', value: draft.note, onChange: event => set('note', event.target.value) })),
          sourcePicker, uncertainBox,
        ]
      } else if (kind === 'fact') {
        body = [
          h(Field, { key: 'category', label: '类别' }, h('select', { className: 'sbs-select', value: draft.category, onChange: event => set('category', event.target.value) },
            h('option', { value: 'fact' }, '事实'),
            h('option', { value: 'profile' }, '人物档案'), h('option', { value: 'relation' }, '关系'))),
          h(Field, { key: 'title', label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
          h(Field, { key: 'text', label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: !referenceOnly, onChange: event => set('text', event.target.value) })),
          referenceOnly ? h('div', { key: 'refHint', className: 'sbs-muted' }, '已引用条件分支或记录：内容可留空，展示时按引用读取当前分支原文（未求值）。') : null,
          draft.category === 'relation'
            ? h(Field, { key: 'relationType', label: '关系类型' }, h('input', { className: 'sbs-input', value: draft.relationType, required: true, onChange: event => set('relationType', event.target.value) }))
            : entityRefSelect,
          refsEditor,
          h(BaselineParticipantsEditor, { key: 'participants', value: draft.participants, entities: entitiesForRefs, onChange: value => set('participants', value) }),
          h('div', { key: 'valid', className: 'sbs-field-row' },
            h(Field, { label: '故事内开始（可空）' }, h('input', { className: 'sbs-input', value: draft.validFrom, onChange: event => set('validFrom', event.target.value) })),
            h(Field, { label: '故事内结束（可空）' }, h('input', { className: 'sbs-input', value: draft.validTo, onChange: event => set('validTo', event.target.value) }))),
          h(Field, { key: 'note', label: '备注' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
          sourcePicker, uncertainBox,
        ]
      } else if (kind === 'event') {
        const places = entitiesForRefs.filter(entity => entityTypesOf(entity).includes('place'))
        body = [
          h(Field, { key: 'title', label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
          h(Field, { key: 'text', label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
          h('div', { key: 'timePlace', className: 'sbs-field-row' },
            h(Field, { label: '发生时间（可空）' }, h('input', { className: 'sbs-input', value: draft.occurredAt, onChange: event => set('occurredAt', event.target.value) })),
            h(Field, { label: '地点（可空）' }, h('select', { className: 'sbs-select', value: draft.placeRef, onChange: event => set('placeRef', event.target.value) },
              h('option', { value: '' }, '无'),
              places.map(entity => h('option', { key: entity.key, value: entity.key }, entity.name || entity.key))))),
          h(BaselineParticipantsEditor, { key: 'participants', value: draft.participants, entities: entitiesForRefs, onChange: value => set('participants', value) }),
          h(Field, { key: 'result', label: '结果／变化' }, h('input', { className: 'sbs-input', value: draft.result, onChange: event => set('result', event.target.value) })),
          h(Field, { key: 'note', label: '备注' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
          sourcePicker, uncertainBox,
        ]
      } else if (kind === 'roleView') {
        const people = entitiesForRefs.filter(entity => entityTypesOf(entity).includes('person'))
        const targetLists = [
          ['fact', '事实', parsed?.facts || []],
          ['event', '事件', parsed?.events || []],
          ['latentSetting', '条件设定', parsed?.latentSettings || []],
          ['presetNode', '预设节点', parsed?.presetNodes || []],
        ]
        const targetList = targetLists.find(item => item[0] === draft.targetKind)
        body = [
          h(Field, { key: 'ownerRef', label: '所有者' }, h('select', { className: 'sbs-select', value: draft.ownerRef, disabled: lockOwner, onChange: event => set('ownerRef', event.target.value) },
            h('option', { value: '' }, '选择人物'),
            people.map(entity => h('option', { key: entity.key, value: entity.key }, entity.name || entity.key)))),
          h(Field, { key: 'about', label: '命题' }, h('input', { className: 'sbs-input', value: draft.about, required: true, onChange: event => set('about', event.target.value) })),
          h('div', { key: 'aware', className: 'sbs-field-row' },
            h(Field, { label: '知晓' }, h('input', { className: 'sbs-input', value: draft.awareness, onChange: event => set('awareness', event.target.value) })),
            h(Field, { label: '态度' }, h('input', { className: 'sbs-input', value: draft.attitude, onChange: event => set('attitude', event.target.value) }))),
          h(Field, { key: 'target', label: '链接目标' }, h('div', { className: 'sbs-field-row' },
            h('select', {
              className: 'sbs-select', value: draft.targetKind,
              onChange: event => setDraft(prev => ({ ...prev, targetKind: event.target.value, targetId: '' })),
            }, h('option', { value: '' }, '不链接'), targetLists.map(([value, label]) => h('option', { key: value, value }, label))),
            h('select', {
              className: 'sbs-select', value: draft.targetId, disabled: !draft.targetKind,
              onChange: event => set('targetId', event.target.value),
            }, h('option', { value: '' }, '选择目标'), (targetList?.[2] || []).map(record => h('option', { key: record.id, value: record.id }, record.title || record.id))))),
          h(Field, { key: 'note', label: '备注' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
          sourcePicker, uncertainBox,
        ]
      } else if (kind === 'latentSetting') {
        body = [
          h(Field, { key: 'title', label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
          h(Field, { key: 'text', label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
          h(Field, { key: 'condition', label: '条件' }, h('input', { className: 'sbs-input', value: draft.condition, onChange: event => set('condition', event.target.value) })),
          entityRefSelect,
          h(Field, { key: 'note', label: '备注' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
          sourcePicker, uncertainBox,
        ]
      } else if (kind === 'presetNode') {
        body = [
          h(Field, { key: 'title', label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
          h(Field, { key: 'text', label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
          h('div', { key: 'anchor', className: 'sbs-field-row' },
            h(Field, { key: 'timeAnchor', label: '时间锚点' }, h('input', { className: 'sbs-input', value: draft.timeAnchor, onChange: event => set('timeAnchor', event.target.value) })),
            h(Field, { key: 'trigger', label: '触发' }, h('input', { className: 'sbs-input', value: draft.trigger, onChange: event => set('trigger', event.target.value) }))),
          entityRefSelect,
          h(Field, { key: 'branch', label: '分支' }, h('input', { className: 'sbs-input', value: draft.branch, onChange: event => set('branch', event.target.value) })),
          h(Field, { key: 'dependsOn', label: '依赖（逗号分隔）' }, h('input', { className: 'sbs-input', value: draft.dependsOnText, onChange: event => set('dependsOnText', event.target.value) })),
          h(Field, { key: 'note', label: '备注' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
          sourcePicker, uncertainBox,
        ]
      } else if (kind === 'conditionGroup') {
        body = [
          h(Field, { key: 'title', label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
          h('div', { key: 'cases' }, (draft.cases || []).map(item => h(Field, { key: item.id, label: `分支 ${item.id} 正文` },
            h('textarea', { className: 'sbs-textarea', value: item.text, onChange: event => set('cases', (draft.cases || []).map(entry => entry.id === item.id ? { ...entry, text: event.target.value } : entry)) })))),
          refsEditor,
          h('div', { key: 'hint', className: 'sbs-muted' }, '条件表达式、变量依赖与数据表暂只读。'),
          uncertainBox,
        ]
      } else {
        body = [
          h(Field, { key: 'title', label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
          h(Field, { key: 'kind', label: '类型' }, h('select', { className: 'sbs-select', value: draft.kind, onChange: event => set('kind', event.target.value) },
            h('option', { value: 'entry' }, '整条规则'), h('option', { value: 'runtime' }, '运行规则'))),
          h(Field, { key: 'text', label: '正文' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
          h(Field, { key: 'trigger', label: '触发条件' }, h('input', { className: 'sbs-input', value: draft.trigger, onChange: event => set('trigger', event.target.value) })),
          h(Field, { key: 'note', label: '备注' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
          sourcePicker,
        ]
      }
      const kindTitle = kind === 'fact'
        ? (draft.category === 'profile' ? '人物档案' : draft.category === 'relation' ? '关系' : '事实')
        : (WB_EDIT_LABEL[kind] || kind)
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, `${isNew ? '新增' : '编辑'}${kindTitle}`),
        body,
        h(FormActions, { busy, onCancel }))
    }

    function Panel({ ui, gameId }) {
      const [status, setStatus] = React.useState(null)
      const [store, setStore] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [refreshToken, setRefreshToken] = React.useState(0)
      const [tab, setTab] = React.useState('entities')
      // 每个记忆子页签各自记住搜索词与类别筛选，切子页签互不干扰。
      const [memorySearch, setMemorySearch] = React.useState({})
      const [memoryKindFilter, setMemoryKindFilter] = React.useState({})
      const memoryQuery = tabId => String(memorySearch[tabId] || '').trim().toLowerCase()
      const memoryKind = tabId => memoryKindFilter[tabId] || 'all'
      const memoryMatch = (tabId, values) => {
        const query = memoryQuery(tabId)
        return !query || values.some(value => String(value ?? '').toLowerCase().includes(query))
      }
      const setMemorySearchFor = tabId => value => setMemorySearch(prev => ({
        ...prev, [tabId]: typeof value === 'function' ? value(prev[tabId] || '') : value,
      }))
      const setMemoryKindFor = tabId => value => setMemoryKindFilter(prev => ({ ...prev, [tabId]: value }))
      const factFilter = memorySearch.facts || ''
      const factKindFilter = memoryKindFilter.facts || 'all'
      const setFactFilter = setMemorySearchFor('facts')
      const setFactKindFilter = setMemoryKindFor('facts')
      const [expandedId, setExpandedId] = React.useState(null)
      const [entityDraft, setEntityDraft] = React.useState(null)
      const [factDraft, setFactDraft] = React.useState(null)
      const [eventDraft, setEventDraft] = React.useState(null)
      const [profileDraft, setProfileDraft] = React.useState(null)
      const [viewDraft, setViewDraft] = React.useState(null)
      const [ruleDraft, setRuleDraft] = React.useState(null)
      const [itemDraft, setItemDraft] = React.useState(null)
      const [debug, setDebug] = React.useState(null)
      const [debugLoading, setDebugLoading] = React.useState(false)
      const [exportText, setExportText] = React.useState('')
      const [exportMeta, setExportMeta] = React.useState(null)
      const [importText, setImportText] = React.useState('')
      const [backups, setBackups] = React.useState([])
      const [backupsLoading, setBackupsLoading] = React.useState(false)
      const [logs, setLogs] = React.useState(null)
      const [logsLoading, setLogsLoading] = React.useState(false)
      const [logLevel, setLogLevel] = React.useState('all')
      const [wbDirect, setWbDirect] = React.useState(null)
      const [wbCatalog, setWbCatalog] = React.useState(null)
      const [wbExtraOpen, setWbExtraOpen] = React.useState(false)
      const [wbBaselines, setWbBaselines] = React.useState([])
      const [wbBaselinesLoading, setWbBaselinesLoading] = React.useState(false)
      const [wbDraft, setWbDraft] = React.useState(null)
      const [wbPreview, setWbPreview] = React.useState(null)
      const [wbEditing, setWbEditing] = React.useState(null)
      const [wbRuleEditing, setWbRuleEditing] = React.useState(null)
      const [wbView, setWbView] = React.useState(null)
      const [wbDiff, setWbDiff] = React.useState(null)
      const [wbDiffLoading, setWbDiffLoading] = React.useState(false)
      const [wbRoleLinkDrafts, setWbRoleLinkDrafts] = React.useState({})
      const [wbParse, setWbParse] = React.useState(null)
      const [wbParseConcurrency, setWbParseConcurrency] = React.useState(DEFAULT_WORLDBOOK_PARSE_CONCURRENCY)
      const [wbParseConcurrencyMax, setWbParseConcurrencyMax] = React.useState(MAX_WORLDBOOK_PARSE_CONCURRENCY)
      const [wbParseConcurrencySaving, setWbParseConcurrencySaving] = React.useState(false)
      const [wbInputBudget, setWbInputBudget] = React.useState(DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K)
      const [wbInputBudgetMin, setWbInputBudgetMin] = React.useState(MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K)
      const [wbInputBudgetMax, setWbInputBudgetMax] = React.useState(MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K)
      const [wbInputBudgetDraft, setWbInputBudgetDraft] = React.useState(String(DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K))
      const [wbInputBudgetSaving, setWbInputBudgetSaving] = React.useState(false)
      const [wbEntryPage, setWbEntryPage] = React.useState(1)
      const [wbEntryPageJump, setWbEntryPageJump] = React.useState('')
      const [wbActive, setWbActive] = React.useState([])
      const [wbActiveLoading, setWbActiveLoading] = React.useState(false)
      const [wbActiveRefresh, setWbActiveRefresh] = React.useState(0)
      const [wbQuality, setWbQuality] = React.useState(null)
      const [wbQualityLoading, setWbQualityLoading] = React.useState(false)
      const [wbQualityBusy, setWbQualityBusy] = React.useState(false)
      const [wbModelCheck, setWbModelCheck] = React.useState(null)
      const [wbModelCheckJob, setWbModelCheckJob] = React.useState(null)
      const [wbModelCheckStarting, setWbModelCheckStarting] = React.useState(false)
      const [wbModelRepairPlan, setWbModelRepairPlan] = React.useState(null)
      const [wbModelRepairSelected, setWbModelRepairSelected] = React.useState({})
      const [wbModelRepairBusy, setWbModelRepairBusy] = React.useState(false)
      const [wbAgentJob, setWbAgentJob] = React.useState(null)
      const [wbAgentStarting, setWbAgentStarting] = React.useState(false)
      const [wbAgentDraft, setWbAgentDraft] = React.useState(null)
      const [wbAgentBusy, setWbAgentBusy] = React.useState(false)
      const [wbAgentSessionStale, setWbAgentSessionStale] = React.useState(false)
      const [wbEditDraft, setWbEditDraft] = React.useState(null)
      const [wbEditOps, setWbEditOps] = React.useState([])
      const [wbEditPreview, setWbEditPreview] = React.useState(null)
      const [wbEditBusy, setWbEditBusy] = React.useState(false)
      const [wbEditPanelOpen, setWbEditPanelOpen] = React.useState(true)
      // §59 记忆页待保存修改队列：全部写本局记录；对世界书基线记录生成本局覆盖，不改基线本身。
      const [wbLocalOps, setWbLocalOps] = React.useState([])
      const [wbLocalPanelOpen, setWbLocalPanelOpen] = React.useState(true)
      // §59 记忆页行内表单：编辑本局记录、新增本局四类、覆盖世界书基线记录，提交后都只进入 wbLocalOps。
      const [wbLocalEditor, setWbLocalEditor] = React.useState(null)
      // 世界书页「基线编辑」子页签：选中的基线、搜索词与类别筛选（直接编辑当前基线版本，走 wbEditOps）。
      const [wbBaselineEditId, setWbBaselineEditId] = React.useState('')
      const [wbBaselineSearch, setWbBaselineSearch] = React.useState('')
      const [wbBaselineKindFilter, setWbBaselineKindFilter] = React.useState('all')
      const [wbBaselineSubFilter, setWbBaselineSubFilter] = React.useState('all')
      const wbLocalSeqRef = React.useRef(0)
      const wbLocalOpsRef = React.useRef([])
      const wbLocalOpsCountRef = React.useRef(0)
      const wbLocalOpsPersistRef = React.useRef(Promise.resolve())
      const wbEditOpsRef = React.useRef([])
      const wbEditOpsCountRef = React.useRef(0)
      const wbEditOpsPersistRef = React.useRef(Promise.resolve())
      const [wbIssueFilter, setWbIssueFilter] = React.useState('all')
      const [wbIssueNotes, setWbIssueNotes] = React.useState({})
      const busyRef = React.useRef(false)
      const committedDraftRef = React.useRef(null)
      const gameIdRef = React.useRef(gameId)
      const gameEpochRef = React.useRef(0)
      const wbActionSeqRef = React.useRef(0)
      if (gameIdRef.current !== gameId) {
        gameIdRef.current = gameId
        gameEpochRef.current += 1
      }
      const gameGuard = () => {
        const id = gameId
        const epoch = gameEpochRef.current
        return () => gameIdRef.current === id && gameEpochRef.current === epoch
      }

      // 待保存修改栏的折叠状态由用户决定，切换子页签不重置；待保存修改清空后恢复默认展开。
      React.useEffect(() => {
        if (!wbEditOps.length && !wbEditPreview && !wbEditDraft) setWbEditPanelOpen(true)
      }, [wbEditOps.length, wbEditPreview, wbEditDraft])

      React.useEffect(() => {
        let alive = true
        setLoading(true)
        setError('')
        setNotice('')
        setStatus(null)
        setStore(null)
        setExpandedId(null)
        setMemorySearch({})
        setMemoryKindFilter({})
        setEntityDraft(null)
        setFactDraft(null)
        setEventDraft(null)
        setProfileDraft(null)
        setViewDraft(null)
        setRuleDraft(null)
        setItemDraft(null)
        setDebug(null)
        setExportText('')
        setExportMeta(null)
        setImportText('')
        setBackups([])
        setLogs(null)
        setLogLevel('all')
        ;(async () => {
          try {
            const nextStatus = await call(ui, 'status', {})
            if (!alive) return
            setStatus(nextStatus)
            if (!nextStatus?.ok) return
            const result = await readStore(ui, gameId)
            if (!alive) return
            setStore(result.store)
          } catch (failure) {
            if (alive) setError(errorText(failure))
          } finally {
            if (alive) setLoading(false)
          }
        })()
        return () => { alive = false }
      }, [gameId, ui, refreshToken])

      React.useEffect(() => {
        setWbDirect(null)
        setWbCatalog(null)
        setWbExtraOpen(false)
        setWbBaselines([])
        setWbBaselinesLoading(false)
        setWbDraft(null)
        setWbPreview(null)
        setWbEditing(null)
        setWbView(null)
        setWbDiff(null)
        setWbDiffLoading(false)
        setWbRoleLinkDrafts({})
        setWbParse(null)
        setWbActive([])
        setWbActiveLoading(false)
        setWbQuality(null)
        setWbQualityLoading(false)
        setWbModelCheck(null)
        setWbModelCheckJob(null)
        setWbModelCheckStarting(false)
        setWbModelRepairPlan(null)
        setWbModelRepairSelected({})
        setWbModelRepairBusy(false)
        setWbAgentJob(null)
        setWbAgentStarting(false)
        setWbAgentDraft(null)
        setWbAgentBusy(false)
        setWbEditDraft(null)
        setWbEditOps([])
        setWbEditPreview(null)
        setWbEditBusy(false)
        setWbLocalOps([])
        setWbLocalPanelOpen(true)
        setWbLocalEditor(null)
        setWbBaselineEditId('')
        setWbBaselineSearch('')
        setWbBaselineKindFilter('all')
        setWbBaselineSubFilter('all')
        setWbIssueFilter('all')
        setWbIssueNotes({})
        setWbAgentSessionStale(false)
      }, [gameId, ui])

      React.useEffect(() => {
        setWbEntryPage(1)
        setWbEntryPageJump('')
      }, [wbDraft?.draftId])

      const runWrite = async (path, args, message) => {
        if (busyRef.current) return null
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, path, args)
          setNotice(message)
          try {
            const fresh = await readStore(ui, gameId)
            if (fresh?.store) setStore(fresh.store)
          } catch (refreshFailure) {
            setError(`保存成功，但刷新失败：${errorText(refreshFailure)}`)
          }
          return result
        } catch (failure) {
          setError(errorText(failure))
          return null
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const loadDebug = async () => {
        setDebugLoading(true)
        setError('')
        try {
          const result = await call(ui, 'recall-debug', { gameId })
          setDebug(result || null)
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setDebugLoading(false)
        }
      }

      const loadBackups = async () => {
        setBackupsLoading(true)
        try {
          const result = await call(ui, 'list-backups', { gameId })
          setBackups(Array.isArray(result?.backups) ? result.backups : [])
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setBackupsLoading(false)
        }
      }

      const loadLogs = async () => {
        setLogsLoading(true)
        try {
          const result = await readLogsData(ui, gameId)
          setLogs(result && typeof result === 'object' ? result : { recalls: [], events: [], logs: [] })
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setLogsLoading(false)
        }
      }

      const refreshMemory = async () => {
        try {
          const fresh = await readStore(ui, gameId)
          if (fresh?.store) setStore(fresh.store)
        } catch (failure) {
          setError(`操作成功，但刷新失败：${errorText(failure)}`)
        }
      }

      const doExport = async () => {
        if (busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await exportMemoryText(ui, gameId)
          setExportText(result.text || '')
          setExportMeta(result.meta || null)
          setNotice('已生成导出内容，可下载或复制')
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const downloadExport = () => {
        if (!exportText) return
        const stamp = formatLocalDateTime(new Date()).replace(/:/g, '-').replace(' ', '_')
        const ok = downloadText(`sandbox-memory-${stamp}.json`, exportText)
        setNotice(ok ? '已开始下载导出文件' : '无法直接下载，请复制文本框内容')
      }

      const copyExport = async () => {
        if (!exportText) return
        const ok = await copyText(exportText)
        setNotice(ok ? '已复制导出内容' : '复制失败，请手动全选复制')
      }

      const pickImportFile = async event => {
        const input = event?.target
        const file = input?.files && input.files[0]
        if (!file) return
        try {
          const text = typeof file.text === 'function'
            ? await file.text()
            : await new Promise((resolve, reject) => {
              const reader = new window.FileReader()
              reader.onload = () => resolve(String(reader.result || ''))
              reader.onerror = () => reject(reader.error || new Error('读取失败'))
              reader.readAsText(file)
            })
          setImportText(text)
          setNotice(`已读取 ${file.name}，点击“导入并覆盖”继续`)
        } catch (failure) {
          setError(`读取文件失败：${errorText(failure)}`)
        }
        if (input) {
          try { input.value = '' } catch { /* ignore */ }
        }
      }

      const doImport = async () => {
        if (busyRef.current) return
        if (typeof importText !== 'string' || !importText.trim()) {
          setError('请先选择导出文件或粘贴导出文本')
          return
        }
        if (typeof window.confirm === 'function'
          && !window.confirm('导入会覆盖当前对话的沙盒记忆和已安装的世界书基线，并影响该对话的所有分支；导入前会自动备份。继续吗？')) return
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'import-memory', { gameId, text: importText })
          setNotice(`导入完成：${result.records} 条记录、${result.versions} 个版本，已自动备份`)
          setImportText('')
          await refreshMemory()
          await loadBackups()
          setWbActiveRefresh(value => value + 1)
          setWbQuality(null)
          setWbModelCheck(null)
          setWbModelCheckJob(null)
          setWbModelRepairPlan(null)
          setWbModelRepairSelected({})
          setWbView(null)
          await loadWorldbookBaselines()
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const restoreFromBackup = async backup => {
        if (busyRef.current) return
        if (typeof window.confirm === 'function'
          && !window.confirm(`用 ${formatLocalDateTime(backup.at)} 的备份覆盖当前对话的沙盒记忆和世界书基线？覆盖前会再次备份。`)) return
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'restore-backup', { gameId, id: backup.id })
          setNotice(`已从备份恢复：${result.records} 条记录、${result.versions} 个版本`)
          await refreshMemory()
          await loadBackups()
          setWbActiveRefresh(value => value + 1)
          setWbQuality(null)
          setWbModelCheck(null)
          setWbModelCheckJob(null)
          setWbModelRepairPlan(null)
          setWbModelRepairSelected({})
          setWbView(null)
          await loadWorldbookBaselines()
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const loadWorldbookBaselines = async () => {
        setWbBaselinesLoading(true)
        try {
          const result = await call(ui, 'worldbook-list', { gameId })
          const baselines = Array.isArray(result?.baselines) ? result.baselines : []
          setWbBaselines(baselines)
          return baselines
        } catch (failure) {
          setError(errorText(failure))
          return []
        } finally {
          setWbBaselinesLoading(false)
        }
      }

      const loadWorldbookSources = async () => {
        const wbStatus = status?.worldbook || {}
        if (wbStatus.direct) {
          try {
            setWbDirect(await call(ui, 'worldbook-direct', { gameId }))
          } catch (failure) {
            setWbDirect({ card: null, books: [], warnings: [`读取当前对局的世界书失败：${errorText(failure)}`] })
          }
        } else {
          setWbDirect({ card: null, books: [], warnings: ['当前环境不支持读取当前对局的世界书'] })
        }
        if (wbStatus.catalog) {
          try {
            setWbCatalog(await call(ui, 'worldbook-catalog', { gameId }))
          } catch (failure) {
            setWbCatalog({ worldbooks: [], error: errorText(failure) })
          }
        } else {
          setWbCatalog({ worldbooks: [], error: '当前环境不支持读取世界书目录' })
        }
      }

      const loadWorldbookSettings = async () => {
        try {
          const result = await call(ui, 'worldbook-settings', { gameId })
          const max = Number.isSafeInteger(result?.maxParseConcurrency) && result.maxParseConcurrency >= 1
            ? result.maxParseConcurrency
            : MAX_WORLDBOOK_PARSE_CONCURRENCY
          const value = Number.isSafeInteger(result?.parseConcurrency)
            ? Math.min(max, Math.max(1, result.parseConcurrency))
            : DEFAULT_WORLDBOOK_PARSE_CONCURRENCY
          const budgetMin = Number.isSafeInteger(result?.minInputBudgetK) && result.minInputBudgetK >= 1
            ? result.minInputBudgetK
            : MIN_WORLDBOOK_PARSE_INPUT_BUDGET_K
          const budgetMax = Number.isSafeInteger(result?.maxInputBudgetK) && result.maxInputBudgetK >= budgetMin
            ? result.maxInputBudgetK
            : MAX_WORLDBOOK_PARSE_INPUT_BUDGET_K
          const budget = Number.isSafeInteger(result?.inputBudgetK)
            ? Math.min(budgetMax, Math.max(budgetMin, result.inputBudgetK))
            : DEFAULT_WORLDBOOK_PARSE_INPUT_BUDGET_K
          setWbParseConcurrencyMax(max)
          setWbParseConcurrency(value)
          setWbInputBudgetMin(budgetMin)
          setWbInputBudgetMax(budgetMax)
          setWbInputBudget(budget)
          setWbInputBudgetDraft(String(budget))
        } catch {
          // 旧宿主或一次性读取失败时保留默认值，不阻塞世界书页其余功能。
        }
      }

      const changeWorldbookParseConcurrency = async value => {
        if (wbParseConcurrencySaving) return
        const next = Number(value)
        if (!Number.isSafeInteger(next) || next < 1 || next > wbParseConcurrencyMax || next === wbParseConcurrency) return
        setWbParseConcurrencySaving(true)
        setError('')
        try {
          const result = await call(ui, 'worldbook-save-settings', { gameId, parseConcurrency: next })
          const saved = Number.isSafeInteger(result?.parseConcurrency) ? result.parseConcurrency : next
          setWbParseConcurrency(saved)
          setNotice(`解析并发数已设为 ${saved}，下次解析生效`)
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setWbParseConcurrencySaving(false)
        }
      }

      const changeWorldbookParseInputBudget = async () => {
        if (wbInputBudgetSaving) return
        const next = Number(wbInputBudgetDraft)
        if (!Number.isSafeInteger(next) || next < wbInputBudgetMin || next > wbInputBudgetMax) {
          setError(`请输入 ${wbInputBudgetMin} 到 ${wbInputBudgetMax} 的整数（K token）`)
          return
        }
        if (next === wbInputBudget) {
          setWbInputBudgetDraft(String(wbInputBudget))
          return
        }
        setWbInputBudgetSaving(true)
        setError('')
        try {
          const result = await call(ui, 'worldbook-save-settings', { gameId, inputBudgetK: next })
          const saved = Number.isSafeInteger(result?.inputBudgetK) ? result.inputBudgetK : next
          setWbInputBudget(saved)
          setWbInputBudgetDraft(String(saved))
          setNotice(`单次请求输入上限已设为 ${saved}K token（估算），下次解析生效`)
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setWbInputBudgetSaving(false)
        }
      }

      const worldbookCountsText = counts => `实体 ${counts?.entities ?? 0} · 事实 ${counts?.facts ?? 0}（关系 ${counts?.relations ?? 0}） · 事件 ${counts?.events ?? 0} · 角色视角 ${counts?.roleViews ?? 0} · 条件变体组 ${counts?.conditionGroups ?? 0} · 条件设定 ${counts?.latentSettings ?? 0} · 预设节点 ${counts?.presetNodes ?? 0}`

      const requestWorldbookParse = async draft => {
        const started = await call(ui, 'worldbook-parse-start', { gameId, draftId: draft.draftId })
        if (!started || started.draftId !== draft.draftId) throw clientError('worldbook-parse', '解析失败：未取得解析状态')
        return started
      }

      const startWorldbookImport = async (book, direct) => {
        const parseRunning = wbParse?.status === 'running' && wbDraft && wbParse.draftId === wbDraft.draftId
        if (busyRef.current || parseRunning) return
        const stillCurrent = gameGuard()
        wbActionSeqRef.current += 1
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        let prepared = null
        try {
          prepared = await callLarge(ui, 'worldbook-prepare', { gameId, source: book.source, direct: Boolean(direct) }, gameId)
          if (!stillCurrent()) return
          const started = await requestWorldbookParse(prepared)
          if (!stillCurrent()) return
          setWbDraft(prepared)
          setWbPreview(null)
          setWbEditing(null)
          setWbView(null)
          setWbParse(started)
          setNotice(`已读取《${prepared.name || book.name}》，正在解析…`)
        } catch (failure) {
          if (!stillCurrent()) return
          const message = errorText(failure)
          if (prepared) {
            setWbDraft(prepared)
            setWbPreview(null)
            setWbEditing(null)
            setWbView(null)
            setWbParse({
              draftId: prepared.draftId, status: 'failed',
              batchesDone: 0, batchesTotal: 0, entriesDone: 0, entriesTotal: 0,
              error: message, errorCode: '',
            })
            setNotice('')
          } else {
            setError(message)
          }
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const checkWorldbookQuality = async target => {
        if (!target?.id || wbQualityLoading) return
        const stillCurrent = gameGuard()
        setWbQualityLoading(true)
        setError('')
        try {
          const args = { gameId, id: target.id }
          if (target.rev !== undefined && target.rev !== null) args.rev = target.rev
          const next = await callLarge(ui, 'worldbook-quality', args, gameId)
          if (!stillCurrent()) return
          setWbQuality(next)
          setWbRoleLinkDrafts({})
          setWbModelCheck(prev => prev && next && prev.id === next.id && prev.rev === next.rev ? prev : null)
          setWbModelRepairPlan(prev => prev && next && prev.id === next.id && prev.rev === next.rev ? prev : null)
        } catch (failure) {
          if (stillCurrent()) setError(errorText(failure))
        } finally {
          if (stillCurrent()) setWbQualityLoading(false)
        }
      }

      const startWorldbookMissingRepair = async (quality, refs = null) => {
        const parseRunning = wbParse?.status === 'running' && wbDraft && wbParse.draftId === wbDraft.draftId
        if (busyRef.current || parseRunning || !quality) return
        const stillCurrent = gameGuard()
        wbActionSeqRef.current += 1
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        let prepared = null
        try {
          const args = { gameId, id: quality.id, rev: quality.rev }
          if (Array.isArray(refs) && refs.length) args.refs = refs
          prepared = await callLarge(ui, 'worldbook-prepare-missing', args, gameId)
          if (!stillCurrent()) return
          const started = await requestWorldbookParse(prepared)
          if (!stillCurrent()) return
          setWbDraft(prepared)
          setWbPreview(null)
          setWbEditing(null)
          setWbView(null)
          setWbParse(started)
          setNotice(`已读取《${prepared.name || quality.name}》缺失条目 ${prepared.book?.entries?.length ?? 0} 条，正在补解析…`)
        } catch (failure) {
          if (!stillCurrent()) return
          const message = errorText(failure)
          if (prepared) {
            setWbDraft(prepared)
            setWbPreview(null)
            setWbEditing(null)
            setWbView(null)
            setWbParse({
              draftId: prepared.draftId, status: 'failed',
              batchesDone: 0, batchesTotal: 0, entriesDone: 0, entriesTotal: 0,
              error: message, errorCode: '',
            })
            setNotice('')
          } else {
            setError(message)
          }
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const reclassifyWorldbookProfiles = async factIds => {
        if (busyRef.current || wbQualityBusy || !wbQuality) return
        const selected = Array.isArray(factIds) ? factIds.filter(Boolean) : null
        const count = selected ? selected.length : (wbQuality.characterProfileFacts?.length || 0)
        if (!count) return
        if (typeof window.confirm === 'function'
          && !window.confirm(`将 ${count} 条人物直接属性归入人物档案，人物经历仍保留为事实。生成新版本？原版本会保留。`)) return
        busyRef.current = true
        setBusy(true)
        setWbQualityBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'worldbook-repair-reclassify', {
            gameId, id: wbQuality.id, rev: wbQuality.rev, ...(selected ? { factIds: selected } : {}),
          })
          setNotice(`已将 ${result.changed} 条人物直接属性归入人物档案，生成 v${result.rev}`)
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          await checkWorldbookQuality({ id: wbQuality.id })
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
          setWbQualityBusy(false)
        }
      }

      const mergeWorldbookDuplicates = async () => {
        if (busyRef.current || wbQualityBusy || !wbQuality) return
        if (typeof window.confirm === 'function'
          && !window.confirm('合并当前版本中同名的重复事实、事件和预设节点，并合并来源，生成新版本？原版本会保留。')) return
        busyRef.current = true
        setBusy(true)
        setWbQualityBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'worldbook-repair-dedupe', { gameId, id: wbQuality.id, rev: wbQuality.rev })
          setNotice(`已合并重复项，生成 v${result.rev}`)
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          await checkWorldbookQuality({ id: wbQuality.id })
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
          setWbQualityBusy(false)
        }
      }

      const mergeWorldbookMultiTypeGroup = async group => {
        if (busyRef.current || wbQualityBusy || !wbQuality || !group?.name) return
        if (typeof window.confirm === 'function'
          && !window.confirm(`将同名实体「${group.name}」合并为一个多类型实体，合并类型与来源并更新引用。生成新版本？原版本会保留。`)) return
        busyRef.current = true
        setBusy(true)
        setWbQualityBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'worldbook-repair-merge-entities', {
            gameId, id: wbQuality.id, rev: wbQuality.rev, name: group.name,
          })
          setNotice(`已合并同名实体「${group.name}」，生成 v${result.rev}`)
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          await checkWorldbookQuality({ id: wbQuality.id })
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
          setWbQualityBusy(false)
        }
      }

      const applyWorldbookRoleLinks = async () => {
        if (busyRef.current || wbQualityBusy || !wbQuality) return
        const links = Object.entries(wbRoleLinkDrafts).map(([viewId, value]) => {
          const [targetKind, ...rest] = String(value || '').split('|')
          return { viewId, targetKind: targetKind || '', targetId: rest.join('|') }
        }).filter(link => link.viewId)
        if (!links.length) return
        if (typeof window.confirm === 'function'
          && !window.confirm(`调整 ${links.length} 条角色视角链接，生成新版本？原版本会保留。`)) return
        busyRef.current = true
        setBusy(true)
        setWbQualityBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'worldbook-repair-link-roleviews', {
            gameId, id: wbQuality.id, rev: wbQuality.rev, links,
          })
          setNotice(`已调整角色视角链接 ${result.changed} 条，生成 v${result.rev}`)
          setWbRoleLinkDrafts({})
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          await checkWorldbookQuality({ id: wbQuality.id })
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
          setWbQualityBusy(false)
        }
      }

      const startWorldbookModelCheck = async target => {
        if (!target?.id || wbModelCheckStarting || wbQualityLoading || wbModelRepairBusy || wbModelCheckJob?.status === 'running') return
        const stillCurrent = gameGuard()
        wbActionSeqRef.current += 1
        if (typeof window.confirm === 'function'
          && !window.confirm('模型检查会调用当前对局的后台模型并消耗额度；只生成检查报告，不修改世界书基线。继续？')) return
        setWbModelCheckStarting(true)
        setError('')
        setNotice('')
        setWbModelCheck(null)
        setWbModelRepairPlan(null)
        setWbModelRepairSelected({})
        try {
          const started = await call(ui, 'worldbook-model-check-start', {
            gameId, id: target.id, rev: target.rev,
          })
          if (!stillCurrent()) return
          if (!started?.taskId) throw clientError('worldbook-model-check', '模型检查启动失败')
          setWbModelCheckJob({
            taskId: started.taskId,
            id: target.id,
            rev: target.rev,
            status: 'running',
            progress: started.progress || { phase: 'preparing', percent: 2 },
          })
          setNotice('模型检查中…')
        } catch (failure) {
          if (!stillCurrent()) return
          setWbModelCheckJob(null)
          setError(errorText(failure))
        } finally {
          if (stillCurrent()) setWbModelCheckStarting(false)
        }
      }

      const startWorldbookModelRepair = async () => {
        if (!wbQuality || wbModelRepairBusy || wbModelCheckJob?.status === 'running') return
        const currentBaseline = wbBaselines.find(baseline => baseline.id === wbQuality.id)
        if (currentBaseline && currentBaseline.activeRev !== wbQuality.rev) {
          setError('当前基线版本已变化，请先重新检查当前版本')
          return
        }
        if (typeof window.confirm === 'function'
          && !window.confirm('模型修复会调用当前对局的后台模型并消耗额度；先生成修复预览，不会直接修改基线。继续？')) return
        setWbModelRepairBusy(true)
        setError('')
        setNotice('')
        try {
          const plan = await call(ui, 'worldbook-model-repair-plan', {
            gameId, id: wbQuality.id, rev: wbQuality.rev,
          })
          if (!plan?.planId) throw clientError('worldbook-model-repair', '修复预览生成失败')
          const latestBaselines = await loadWorldbookBaselines()
          const currentBaseline = Array.isArray(latestBaselines)
            ? latestBaselines.find(item => item.id === plan.id)
            : null
          if (currentBaseline && currentBaseline.activeRev !== plan.rev) {
            setNotice(`修复预览为 v${plan.rev}，但当前基线已是 v${currentBaseline.activeRev}，未载入旧版本预览`)
            return
          }
          const selected = {}
          for (const item of plan.items || []) selected[item.id] = true
          setWbModelRepairPlan(plan)
          setWbModelRepairSelected(selected)
          setNotice(`修复预览已生成（${(plan.items || []).length} 项），勾选后确认应用`)
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setWbModelRepairBusy(false)
        }
      }

      const toggleWorldbookModelRepair = itemId => {
        setWbModelRepairSelected(prev => ({ ...prev, [itemId]: !prev[itemId] }))
      }

      const cancelWorldbookModelRepair = () => {
        setWbModelRepairPlan(null)
        setWbModelRepairSelected({})
      }

      const applyWorldbookModelRepair = async () => {
        if (!wbQuality || !wbModelRepairPlan || wbModelRepairBusy) return
        if (wbModelCheckJob?.status === 'running') {
          setError('模型检查进行中，请等待完成后再应用修复')
          return
        }
        const selectedItems = (wbModelRepairPlan.items || []).filter(item => wbModelRepairSelected[item.id])
        if (!selectedItems.length) {
          setError('请至少选择一项修复')
          return
        }
        if (typeof window.confirm === 'function'
          && !window.confirm(`应用所选 ${selectedItems.length} 项修复并生成新版本？原版本会保留。`)) return
        busyRef.current = true
        setBusy(true)
        setWbModelRepairBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'worldbook-model-repair-apply', {
            gameId, planId: wbModelRepairPlan.planId, items: selectedItems,
          })
          setNotice(`已应用 ${result.applied} 项修复，生成 v${result.rev}`)
          setWbModelRepairPlan(null)
          setWbModelRepairSelected({})
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          await checkWorldbookQuality({ id: wbQuality.id })
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
          setWbModelRepairBusy(false)
        }
      }

      const updateModelRepairItem = (itemId, updater) => {
        setWbModelRepairPlan(prev => prev
          ? { ...prev, items: (prev.items || []).map(item => item.id === itemId ? updater(item) : item) }
          : prev)
      }

      const loadWorldbookAgentDraft = async draftId => {
        if (!draftId) return
        const stillCurrent = gameGuard()
        setWbAgentBusy(true)
        try {
          const draft = await callLarge(ui, 'worldbook-agent-draft', { gameId, draftId }, gameId)
          if (!stillCurrent()) return
          setWbAgentDraft(draft)
        } catch (failure) {
          if (stillCurrent()) setError(errorText(failure))
        } finally {
          if (stillCurrent()) setWbAgentBusy(false)
        }
      }

      const startWorldbookAgent = async target => {
        if (!target?.id || wbAgentStarting || wbAgentJob?.status === 'running' || wbQualityLoading) return
        const rev = target.rev ?? wbQuality?.rev
        const stillCurrent = gameGuard()
        wbActionSeqRef.current += 1
        if (typeof window.confirm === 'function'
          && !window.confirm('检查与修复 Agent 会调用当前对局的后台模型并消耗额度；运行过程中只生成草稿与逐条结论，不会修改基线，确认后才生成新版本。继续？')) return
        setWbAgentStarting(true)
        setError('')
        setNotice('')
        try {
          const started = await call(ui, 'worldbook-agent-start', { gameId, id: target.id, rev })
          if (!stillCurrent()) return
          if (!started?.taskId) throw clientError('worldbook-agent', '检查与修复 Agent 启动失败')
          setWbAgentDraft(null)
          setWbAgentJob({
            taskId: started.taskId,
            id: target.id,
            name: target.name || '',
            rev,
            status: 'running',
            startedAt: started.startedAt || new Date().toISOString(),
            progress: started.progress || { phase: 'check', percent: 0, message: '检查：准备数据' },
          })
          setNotice('检查与修复 Agent 运行中…')
        } catch (failure) {
          if (!stillCurrent()) return
          setWbAgentJob(null)
          setError(errorText(failure))
        } finally {
          if (stillCurrent()) setWbAgentStarting(false)
        }
      }

      const cancelWorldbookAgent = async () => {
        if (!wbAgentJob?.taskId || wbAgentJob.status !== 'running') return
        const stillCurrent = gameGuard()
        try {
          await call(ui, 'worldbook-agent-cancel', { gameId, taskId: wbAgentJob.taskId })
          if (!stillCurrent()) return
          setWbAgentJob(prev => prev && prev.taskId === wbAgentJob.taskId ? { ...prev, status: 'cancelled', error: '检查与修复已取消' } : prev)
          setNotice('检查与修复已取消')
        } catch (failure) {
          if (stillCurrent()) setError(errorText(failure))
        }
      }

      const applyWorldbookAgentDraft = async () => {
        if (!wbAgentDraft || wbAgentBusy || busyRef.current) return
        const stillCurrent = gameGuard()
        const pendingCount = Number(wbAgentDraft.counts?.pending) || 0
        if (typeof window.confirm === 'function'
          && !window.confirm(`确认应用这份 Agent 草稿？${pendingCount > 0 ? `草稿仍有 ${pendingCount} 条待人工问题，确认后它们会保留在问题工作台。` : ''}有数据改动时会生成新的基线版本并保留原版本；没有数据改动时只保存问题处置与备注。`)) return
        busyRef.current = true
        setBusy(true)
        setWbAgentBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'worldbook-agent-apply', { gameId, draftId: wbAgentDraft.draftId })
          if (!stillCurrent()) return
          setWbAgentDraft(null)
          setWbAgentJob(null)
          setWbAgentSessionStale(false)
          setNotice(result.versionCreated
            ? `已应用 Agent 草稿，生成 v${result.rev}，改动 ${result.changed} 项；原版本已保留`
            : `已保存 Agent 结论与处置（未生成新版本）`)
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          setWbQuality(null)
          await checkWorldbookQuality({ id: result.id, name: result.name, rev: result.rev })
          if (wbView && wbView.id === result.id) {
            try {
              const loaded = await callLarge(ui, 'worldbook-read', { gameId, id: result.id, rev: result.rev }, gameId)
              if (!stillCurrent()) return
              setWbView(loaded)
              setWbDiff(null)
              resetWorldbookEdit()
            } catch { /* 版本刷新失败不影响结果提示 */ }
          }
        } catch (failure) {
          if (stillCurrent()) setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
          if (stillCurrent()) setWbAgentBusy(false)
        }
      }

      const discardWorldbookAgentDraft = async () => {
        if (!wbAgentDraft || wbAgentBusy) return
        const stillCurrent = gameGuard()
        if (typeof window.confirm === 'function' && !window.confirm('放弃这份 Agent 草稿及其结论？不会修改当前基线。')) return
        setWbAgentBusy(true)
        setError('')
        try {
          await call(ui, 'worldbook-agent-discard', { gameId, draftId: wbAgentDraft.draftId })
          if (!stillCurrent()) return
          setWbAgentDraft(null)
          setWbQuality(null)
          setWbAgentSessionStale(false)
          setNotice('已放弃 Agent 草稿')
        } catch (failure) {
          if (stillCurrent()) setError(errorText(failure))
        } finally {
          if (stillCurrent()) setWbAgentBusy(false)
        }
      }

      const clearWorldbookAgentSession = async () => {
        if (wbAgentBusy || busyRef.current) return
        const stillCurrent = gameGuard()
        if (typeof window.confirm === 'function' && !window.confirm('清除当前失效的检查会话临时数据？不会修改基线版本。')) return
        setWbAgentBusy(true)
        setError('')
        try {
          await call(ui, 'worldbook-agent-discard', { gameId, draftId: '', clearSession: true })
          if (!stillCurrent()) return
          setWbAgentDraft(null)
          setWbQuality(null)
          setWbAgentSessionStale(false)
          setNotice('已清除失效的检查会话')
        } catch (failure) {
          if (stillCurrent()) setError(errorText(failure))
        } finally {
          if (stillCurrent()) setWbAgentBusy(false)
        }
      }

      React.useEffect(() => {
        const job = wbAgentJob
        if (!job?.taskId || job.status !== 'running') return undefined
        let alive = true
        let timer = null
        let busy = false
        const poll = async () => {
          if (!alive || busy) return
          busy = true
          try {
            const next = await call(ui, 'worldbook-agent-status', { gameId, taskId: job.taskId })
            if (!alive) return
            if (next.status === 'running') {
            setWbAgentJob(prev => prev && prev.taskId === job.taskId
              ? { ...prev, status: 'running', startedAt: next.startedAt || prev.startedAt, progress: next.progress || prev.progress }
              : prev)
              timer = window.setTimeout(poll, 1000)
              return
            }
            setWbAgentJob(prev => prev && prev.taskId === job.taskId
              ? { ...prev, status: next.status, startedAt: next.startedAt || prev.startedAt, finishedAt: next.finishedAt || prev.finishedAt, error: next.error || '', progress: next.progress || prev.progress, result: next.result || prev.result }
              : prev)
            if (next.status === 'succeeded') {
              setNotice('检查与修复 Agent 已完成，请查看草稿与结论')
              const draftId = next.result?.draftId
              if (draftId) await loadWorldbookAgentDraft(draftId)
            } else if (next.status === 'failed') {
              setNotice('')
              setError(`检查与修复 Agent 失败：${next.error || '未知错误'}`)
            } else if (next.status === 'cancelled') {
              setNotice('检查与修复已取消')
            }
          } catch (failure) {
            if (alive) {
              const message = errorText(failure)
              if (failure?.code === 'NOT_FOUND' || /任务不存在|已失效/.test(message)) {
                setWbAgentJob(null)
                setNotice('检查与修复任务已失效（可能已结束或服务已重启）')
                try {
                  const current = await call(ui, 'worldbook-agent-current', { gameId })
                  if (!alive) return
                  setWbAgentSessionStale(Boolean(current?.stale))
                  if (current?.draft?.draftId) await loadWorldbookAgentDraft(current.draft.draftId)
                  else if (current?.check?.id) await checkWorldbookQuality({ id: current.check.id, rev: current.check.rev })
                } catch { /* 恢复失败时不显示误导性的任务错误 */ }
                return
              }
              setWbAgentJob(prev => prev && prev.taskId === job.taskId ? { ...prev, status: 'failed', error: errorText(failure) } : prev)
              setNotice('')
              setError(`检查与修复 Agent 状态读取失败：${message}`)
            }
          } finally {
            busy = false
          }
        }
        poll()
        return () => {
          alive = false
          if (timer) window.clearTimeout(timer)
        }
      }, [wbAgentJob?.taskId, wbAgentJob?.status, gameId, ui])

      const findBaselineRecord = (view, kind, id) => {
        if (!view || !id) return null
        const source = effectiveWorldbookView(view)
        const list = kind === 'rule'
          ? source?.version?.rules
          : source?.version?.parsed?.[WB_EDIT_COLLECTIONS[kind]]
        return (Array.isArray(list) ? list : []).find(item => baselineRecordId(kind, item) === id) || null
      }

      const resetWorldbookEdit = () => {
        setWbEditDraft(null)
        setWbEditOps([])
        setWbEditPreview(null)
        setWbEditBusy(false)
      }

      const beginWorldbookEdit = (kind, record, isNew = false) => {
        if (!wbView) return
        setWbEditDraft({
          baselineId: wbView.id,
          baselineName: wbView.name,
          rev: wbView.version?.rev,
          kind,
          id: isNew ? '' : baselineRecordId(kind, record),
          isNew,
          draft: baselineDraftFromRecord(kind, isNew ? {} : record),
        })
        setWbEditPreview(null)
      }

      const submitWorldbookEdit = () => {
        if (!wbEditDraft || !wbView) return
        const data = baselineDraftToData(wbEditDraft.kind, wbEditDraft.draft)
        const op = wbEditDraft.isNew
          ? { op: 'add', kind: wbEditDraft.kind, data }
          : { op: 'update', kind: wbEditDraft.kind, id: wbEditDraft.id, data }
        const targetId = wbEditDraft.isNew
          ? ''
          : baselineRecordId(wbEditDraft.kind, { key: wbEditDraft.id, id: wbEditDraft.id })
        setWbEditOps(prev => [
          ...prev.filter(item => !(item.kind === wbEditDraft.kind && targetId && (item.id || item.data?.key || item.data?.id) === targetId)),
          op,
        ])
        setWbEditDraft(null)
        setWbEditPreview(null)
      }

      const deleteWorldbookRecord = (kind, record) => {
        if (!wbView || wbEditBusy) return
        const id = baselineRecordId(kind, record)
        if (!id) return
        if (typeof window.confirm === 'function'
          && !window.confirm(`从编辑草稿中删除这条${WB_EDIT_LABEL[kind] || '记录'}？确认保存后才会生成新版本。`)) return
        setWbEditOps(prev => [
          ...prev.filter(item => !(item.kind === kind && (item.id || item.data?.key || item.data?.id) === id)),
          { op: 'delete', kind, id },
        ])
        setWbEditPreview(null)
        if (wbEditDraft && wbEditDraft.kind === kind && wbEditDraft.id === id) setWbEditDraft(null)
      }

      const removeWorldbookEditOp = index => {
        setWbEditOps(prev => prev.filter((_, itemIndex) => itemIndex !== index))
        setWbEditPreview(null)
      }

      const previewWorldbookEdits = async () => {
        if (!wbView || !wbEditOps.length || wbEditBusy || busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setWbEditBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callLarge(ui, 'worldbook-edit-preview', {
            gameId, id: wbView.id, rev: wbView.version?.rev, operations: wbEditOps,
          }, gameId)
          setWbEditPreview(result)
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
          setWbEditBusy(false)
        }
      }

      const applyWorldbookEdits = async () => {
        if (!wbView || !wbEditOps.length || !wbEditPreview || wbEditBusy || busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setWbEditBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'worldbook-edit-apply', {
            gameId, id: wbView.id, rev: wbView.version?.rev, operations: wbEditOps,
          })
          setNotice(`已保存世界书新版本 v${result.rev}，共变更 ${result.changed} 项`)
          setWbEditOps([])
          setWbEditDraft(null)
          setWbEditPreview(null)
          setWbIssueNotes({})
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          const loaded = await callLarge(ui, 'worldbook-read', { gameId, id: wbView.id, rev: result.rev }, gameId)
          setWbView(loaded)
          setWbDiff(null)
          if (wbQuality && wbQuality.id === wbView.id) {
            await checkWorldbookQuality({ id: loaded.id, name: loaded.name, rev: result.rev })
          }
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
          setWbEditBusy(false)
        }
      }

      // 待保存修改所属的基线与版本：优先取正在编辑的草稿；草稿已提交后取当前视图。
      const pendingWorldbookEditTarget = () => {
        if (wbEditDraft) return { baselineId: wbEditDraft.baselineId, rev: wbEditDraft.rev }
        if (wbEditOps.length && wbView) return { baselineId: wbView.id, rev: wbView.version?.rev }
        return null
      }

      // 仅当待保存修改正属于该视图的版本时，返回叠加后的解析数据；否则返回 null。
      const pendingWorldbookApplied = view => {
        if (!view || !wbEditOps.length) return null
        const target = pendingWorldbookEditTarget()
        if (!target || target.baselineId !== view.id || target.rev !== view.version?.rev) return null
        return applyPendingWorldbookEdits(view.version?.parsed, view.version?.rules, wbEditOps)
      }

      const effectiveWorldbookView = view => {
        const applied = pendingWorldbookApplied(view)
        return applied ? { ...view, version: { ...view.version, parsed: applied.parsed, rules: applied.rules } } : view
      }

      // 待保存修改（编辑草稿队列）同步到插件临时槽：重启酒馆或重开面板后还能恢复；确认保存、清空或切走版本后清除。
      React.useEffect(() => {
        wbEditOpsRef.current = wbEditOps
        const prevCount = wbEditOpsCountRef.current
        wbEditOpsCountRef.current = wbEditOps.length
        if (!status?.ok || !ui) return
        const target = wbEditOps.length ? pendingWorldbookEditTarget() : null
        const next = wbEditOpsPersistRef.current.then(async () => {
          try {
            if (wbEditOps.length && target?.baselineId) {
              await callWrite(ui, 'worldbook-edit-pending-save', {
                gameId, id: target.baselineId, rev: target.rev, operations: wbEditOps,
              })
            } else if (!wbEditOps.length && prevCount > 0) {
              await call(ui, 'worldbook-edit-pending-clear', { gameId })
            }
          } catch { /* 暂存待保存修改失败不阻断继续编辑；预览与保存仍会重新校验 */ }
        })
        wbEditOpsPersistRef.current = next
      }, [wbEditOps])

      // §59 本局待保存修改同步到插件临时槽：重启酒馆或重开面板后还能恢复；确认保存、清空后清除。
      React.useEffect(() => {
        wbLocalOpsRef.current = wbLocalOps
        const prevCount = wbLocalOpsCountRef.current
        wbLocalOpsCountRef.current = wbLocalOps.length
        if (!status?.ok || !ui) return
        const next = wbLocalOpsPersistRef.current.then(async () => {
          try {
            if (wbLocalOps.length) {
              await callWrite(ui, 'local-edit-pending-save', { gameId, operations: wbLocalOps })
            } else if (prevCount > 0) {
              await call(ui, 'local-edit-pending-clear', { gameId })
            }
          } catch { /* 暂存本局待保存修改失败不阻断继续编辑；确认保存时会重新校验 */ }
        })
        wbLocalOpsPersistRef.current = next
      }, [wbLocalOps])

      const openMemoryBaselineEditor = async (baseline, kind, record, revOverride = null, options = {}) => {
        const targetId = baselineRecordId(kind, record)
        const rev = revOverride ?? baseline?.activeRev
        if (!baseline?.id || !kind || !targetId || !Number.isSafeInteger(Number(rev))) return
        if (busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          let view = wbView && wbView.id === baseline.id && wbView.version?.rev === rev ? wbView : null
          if (!view) {
            view = await callLarge(ui, 'worldbook-read', { gameId, id: baseline.id, rev }, gameId)
            setWbView(view)
            setWbDiff(null)
          }
          const fresh = findBaselineRecord(view, kind, targetId)
          if (!fresh) {
            setError('未找到这条记录')
            return
          }
          const pendingTarget = pendingWorldbookEditTarget()
          if (pendingTarget && (pendingTarget.baselineId !== baseline.id || (pendingTarget.rev !== undefined && pendingTarget.rev !== rev))) {
            setWbEditOps([])
          }
          setWbEditPreview(null)
          setWbEditBusy(false)
          setWbEditDraft({
            baselineId: baseline.id,
            baselineName: baseline.name || view.name,
            rev,
            kind,
            id: targetId,
            isNew: false,
            origin: options.origin || '',
            draft: baselineDraftFromRecord(kind, fresh),
          })
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const openIssueEditor = async (issue, targetOverride = null) => {
        const target = targetOverride || (Array.isArray(issue?.targets) ? issue.targets : [])
          .find(item => item?.editable && WB_EDIT_KINDS.includes(item.kind) && item.id)
        if (!target || !wbQuality) return
        await openMemoryBaselineEditor(
          { id: wbQuality.id, name: wbQuality.name, activeRev: wbQuality.rev },
          target.kind,
          { key: target.id, id: target.id },
          wbQuality.rev,
          { origin: `issue:${issue.id}` },
        )
      }

      const openNewBaselineRecordEditor = async (baseline, kind, prefill = {}, options = {}) => {
        if (!baseline?.id || busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          let view = wbView && wbView.id === baseline.id && wbView.version?.rev === baseline.activeRev ? wbView : null
          if (!view) {
            view = await callLarge(ui, 'worldbook-read', { gameId, id: baseline.id, rev: baseline.activeRev }, gameId)
            setWbView(view)
            setWbDiff(null)
          }
          if (!view.version || view.version.rev !== view.activeRev) {
            setError('请先切回当前基线版本后再编辑')
            return
          }
          const pendingTarget = pendingWorldbookEditTarget()
          if (pendingTarget && (pendingTarget.baselineId !== baseline.id
            || (pendingTarget.rev !== undefined && pendingTarget.rev !== view.version.rev))) setWbEditOps([])
          setWbEditPreview(null)
          setWbEditBusy(false)
          setWbEditDraft({
            baselineId: baseline.id,
            baselineName: baseline.name || view.name,
            rev: view.version.rev,
            kind,
            id: '',
            isNew: true,
            origin: options.origin || '',
            ownerKey: options.ownerKey || '',
            draft: { ...baselineDraftFromRecord(kind, {}), ...prefill },
          })
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const openUnresolvedNewFact = issue => {
        if (!wbQuality) return
        const sourceRefs = (issue.targets || []).filter(target => target.kind === 'entry').map(target => target.id)
        const rawTitle = String(issue.title || '').replace(/^未解析：/, '')
        openNewBaselineRecordEditor(
          { id: wbQuality.id, name: wbQuality.name, activeRev: wbQuality.rev },
          'fact',
          {
            title: rawTitle.slice(0, 60) || '未解析内容',
            text: [rawTitle, issue.description || ''].filter(Boolean).join('\n'),
            sources: sourceRefs,
          },
        )
      }

      const addFactOrEvent = kind => {
        if (kind === 'event') setEventDraft({ ...EMPTY_EVENT })
        else setFactDraft({ ...EMPTY_FACT, ...(kind === 'relation' ? { category: 'relation' } : {}) })
      }

      const isEditingWorldbookRecord = (kind, record, baseline) => {
        if (!wbEditDraft || wbEditDraft.isNew || !wbView || !baseline) return false
        const id = baselineRecordId(kind, record)
        return wbEditDraft.baselineId === baseline.id && wbEditDraft.rev === baseline.activeRev
          && wbEditDraft.kind === kind && wbEditDraft.id === id
      }

      // BaselineRecordForm 用函数式更新草稿，这里必须先对上一版草稿求值，不能把函数本身存进 draft。
      const updateBaselineDraft = update => setWbEditDraft(prev => {
        if (!prev) return prev
        const next = typeof update === 'function' ? update(prev.draft) : update
        return next && next !== prev.draft ? { ...prev, draft: next } : prev
      })

      const renderBaselineDraftForm = () => {
        if (!wbEditDraft || !wbView) return null
        const parsed = effectiveWorldbookView(wbView)?.version?.parsed || {}
        const entries = wbView.version?.book?.entries || []
        const entities = Array.isArray(parsed.entities) ? parsed.entities : []
        return h(BaselineRecordForm, {
          kind: wbEditDraft.kind,
          draft: wbEditDraft.draft,
          setDraft: updateBaselineDraft,
          onSubmit: submitWorldbookEdit,
          onCancel: () => setWbEditDraft(null),
          busy: busy || wbEditBusy,
          entities,
          entries,
          parsed,
          isNew: wbEditDraft.isNew,
          lockOwner: wbEditDraft.origin === 'roleViewSection',
        })
      }

      const renderInlineWorldbookEditor = (kind, record, baseline) => {
        if (!isEditingWorldbookRecord(kind, record, baseline)) return null
        return h('div', { className: 'sbs-subitem' },
          renderBaselineDraftForm(),
          kind !== 'conditionGroup'
            ? h('div', { className: 'sbs-actions' },
              h('button', {
                type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy || wbEditBusy,
                onClick: () => deleteWorldbookRecord(kind, record),
              }, '删除这条记录'))
            : null)
      }

      const reviewWorldbookIssue = async (issue, status, note) => {
        if (!wbQuality || !issue?.id || wbQualityBusy) return
        setWbQualityBusy(true)
        setError('')
        try {
          const result = await callWrite(ui, 'worldbook-issue-review', {
            gameId, id: wbQuality.id, rev: wbQuality.rev, issueKey: issue.id, status, note: note || '',
          })
          setWbQuality(prev => prev && prev.id === wbQuality.id && prev.rev === wbQuality.rev
            ? {
              ...prev,
              issues: (prev.issues || []).map(item => item.id === issue.id ? { ...item, disposition: result.disposition } : item),
              issueReviews: result.disposition.status === 'open' && !result.disposition.note
                ? Object.fromEntries(Object.entries(prev.issueReviews || {}).filter(([key]) => key !== issue.id))
                : { ...(prev.issueReviews || {}), [issue.id]: result.disposition },
            }
            : prev)
          setWbIssueNotes(prev => ({ ...prev, [issue.id]: result.disposition.note || '' }))
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setWbQualityBusy(false)
        }
      }

      const parseWorldbookDraft = async () => {
        if (busyRef.current || !wbDraft) return
        if (wbParse?.status === 'running' && wbParse.draftId === wbDraft.draftId) return
        const resuming = wbParse?.status === 'paused' && wbParse.draftId === wbDraft.draftId
        const stillCurrent = gameGuard()
        wbActionSeqRef.current += 1
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const started = await requestWorldbookParse(wbDraft)
          if (!stillCurrent()) return
          setWbParse(started)
          if (started.status === 'succeeded') {
            try {
              const parsed = await callLarge(ui, 'worldbook-parse-result', { gameId, draftId: wbDraft.draftId }, gameId)
              if (!stillCurrent()) return
              setWbPreview(parsed)
              setWbRuleEditing(null)
              setError('')
              setNotice(`已解析《${wbDraft.name || '世界书'}》，请检查预览后点击“确认导入”`)
            } catch (failure) {
              if (!stillCurrent()) return
              setWbPreview(null)
              setError(`解析已完成，但读取结果失败：${errorText(failure)}；可再次点击“重新解析”重试`)
            }
            return
          }
          setNotice(resuming ? `正在继续解析《${wbDraft.name || '世界书'}》…` : `正在解析《${wbDraft.name || '世界书'}》…`)
        } catch (failure) {
          if (!stillCurrent()) return
          const message = errorText(failure)
          setWbParse({
            draftId: wbDraft.draftId, status: 'failed',
            batchesDone: 0, batchesTotal: 0, entriesDone: 0, entriesTotal: 0,
            error: message, errorCode: '',
          })
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const cancelWorldbookDraft = async () => {
        if (busyRef.current || !wbDraft) return
        const draftId = wbDraft.draftId
        const stillCurrent = gameGuard()
        busyRef.current = true
        setBusy(true)
        setError('')
        try {
          const result = await call(ui, 'worldbook-cancel', { gameId, draftId })
          if (!stillCurrent()) return
          if (result?.cancelled !== true) {
            setError('取消世界书导入失败：解析任务已结束或不属于当前对局')
            return
          }
          setWbDraft(null)
          setWbPreview(null)
          setWbEditing(null)
          setWbParse(null)
          setNotice('已取消世界书导入')
        } catch (failure) {
          if (stillCurrent()) setError(`取消世界书导入失败：${errorText(failure)}`)
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const commitWorldbook = async () => {
        if (busyRef.current || !wbDraft || !wbPreview) return
        if (wbParse?.status === 'running' && wbParse.draftId === wbDraft.draftId) return
        const draftId = wbDraft.draftId
        if (committedDraftRef.current === draftId) return
        const stillCurrent = gameGuard()
        wbActionSeqRef.current += 1
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        const qualityId = wbQuality?.id
        const repairAction = wbDraft.repair?.kind === 'missing'
        try {
          const result = await callWrite(ui, 'worldbook-commit', {
            gameId,
            draftId,
            preview: {
              parsed: wbPreview.parsed,
              ...(Array.isArray(wbPreview.rules) ? { rules: wbPreview.rules } : {}),
            },
          })
          if (!stillCurrent()) return
          committedDraftRef.current = draftId
          setNotice(`${repairAction ? '补解析已合并' : '世界书已导入'}：${result.name || wbDraft.name} v${result.rev}（未解析 ${result.unresolved ?? 0} 条，存疑 ${result.uncertain ?? 0} 条）`)
          setWbDraft(null)
          setWbPreview(null)
          setWbEditing(null)
          setWbRuleEditing(null)
          setWbParse(null)
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          if (qualityId) await checkWorldbookQuality({ id: qualityId })
        } catch (failure) {
          if (stillCurrent()) setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const restoreWorldbookBaseline = async (baseline, rev) => {
        if (busyRef.current) return
        const stillCurrent = gameGuard()
        if (typeof window.confirm === 'function'
          && !window.confirm(`将《${baseline.name}》的世界书基线切换到 v${rev}？切换会影响所有使用该来源的对局；旧版本仍会保留，可再切回。`)) return
        busyRef.current = true
        setBusy(true)
        setError('')
        const qualityId = wbQuality?.id
        try {
          await call(ui, 'worldbook-restore', { gameId, id: baseline.id, rev })
          if (!stillCurrent()) return
          setNotice(`《${baseline.name}》已回到 v${rev}`)
          await loadWorldbookBaselines()
          setWbActiveRefresh(value => value + 1)
          if (qualityId) await checkWorldbookQuality({ id: qualityId })
        } catch (failure) {
          if (stillCurrent()) setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const viewWorldbookBaseline = async (baseline, rev) => {
        if (busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setError('')
        try {
          setWbDiff(null)
          setWbView(await callLarge(ui, 'worldbook-read', { gameId, id: baseline.id, rev }, gameId))
          setWbEditDraft(null)
          setWbEditOps([])
          setWbEditPreview(null)
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const viewWorldbookDiff = async (baseline, rev) => {
        if (!baseline?.id || wbDiffLoading) return
        const toRev = Number(rev ?? baseline.version?.rev ?? baseline.activeRev)
        if (!Number.isSafeInteger(toRev) || toRev <= 1) return
        setWbDiffLoading(true)
        setError('')
        try {
          setWbDiff(await callLarge(ui, 'worldbook-diff', { gameId, id: baseline.id, toRev }, gameId))
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setWbDiffLoading(false)
        }
      }

      const injectWorldbookRule = async (rule, baseline = wbView) => {
        if (busyRef.current || !baseline) return
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, 'worldbook-inject-rule', {
            gameId,
            id: baseline.id,
            rev: baseline.rev ?? baseline.version?.rev,
            ruleId: rule.id,
          })
          setNotice(`规则「${rule.title || rule.id}」已加入下一次正文注入${result?.chunks ? `（${result.chunks} 段）` : ''}`)
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const updateParsedGroup = (group, updater) => {
        setWbPreview(prev => {
          if (!prev) return prev
          const parsed = prev.parsed && typeof prev.parsed === 'object' ? prev.parsed : {}
          const list = Array.isArray(parsed[group]) ? parsed[group] : []
          return { ...prev, parsed: { ...parsed, [group]: updater(list) } }
        })
      }

      const deleteCandidate = (group, index) => {
        updateParsedGroup(group, list => list.filter((_, itemIndex) => itemIndex !== index))
        // 删除位于正在编辑项之前的候选会让后续下标前移，编辑目标的 index 必须同步前移，
        // 否则保存时会把编辑内容写到错误的候选上。
        setWbEditing(current => {
          if (!current || current.group !== group) return current
          if (current.index === index) return null
          return current.index > index ? { ...current, index: current.index - 1 } : current
        })
      }

      const startEditCandidate = (group, index) => {
        const item = wbPreview?.parsed?.[group]?.[index]
        if (item === undefined) return
        setWbEditing({ group, index, text: JSON.stringify(item, null, 2) })
      }

      const saveEditCandidate = () => {
        if (!wbEditing) return
        let value
        try {
          value = JSON.parse(wbEditing.text)
        } catch {
          setError('候选内容格式无效，请检查 JSON 写法')
          return
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          setError('候选内容必须是 JSON 对象')
          return
        }
        updateParsedGroup(wbEditing.group, list => list.map((item, index) => index === wbEditing.index ? value : item))
        setWbEditing(null)
      }

      const updateWbRules = updater => {
        setWbPreview(prev => {
          if (!prev) return prev
          const rules = Array.isArray(prev.rules) ? prev.rules : []
          return { ...prev, rules: updater(rules) }
        })
      }

      const startEditRule = index => {
        const rule = wbPreview?.rules?.[index]
        if (rule === undefined) return
        setWbRuleEditing({ index, text: JSON.stringify(rule, null, 2) })
      }

      const saveEditRule = () => {
        if (!wbRuleEditing) return
        let value
        try {
          value = JSON.parse(wbRuleEditing.text)
        } catch {
          setError('规则与机制内容格式无效，请检查 JSON 写法')
          return
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
          setError('规则与机制内容必须是 JSON 对象')
          return
        }
        updateWbRules(list => list.map((rule, index) => index === wbRuleEditing.index ? value : rule))
        setWbRuleEditing(null)
      }

      const deleteRule = index => {
        updateWbRules(list => list.filter((_, itemIndex) => itemIndex !== index))
        setWbRuleEditing(current => {
          if (!current) return current
          if (current.index === index) return null
          return current.index > index ? { ...current, index: current.index - 1 } : current
        })
      }

      const addRule = () => {
        const blank = { id: '', title: '', text: '', trigger: '', kind: 'runtime', sources: [] }
        const index = Array.isArray(wbPreview?.rules) ? wbPreview.rules.length : 0
        updateWbRules(list => [...list, blank])
        setWbRuleEditing({ index, text: JSON.stringify(blank, null, 2) })
      }

      const conditionGuardText = conditions => (Array.isArray(conditions) ? conditions : []).map(item => {
        if (!item || typeof item !== 'object') return ''
        if (item.op === 'loop') return `循环：${item.header || ''}`
        const label = item.op === 'not' ? '否则' : '条件'
        return `${label}${item.condition ? `：${item.condition}` : ''}`
      }).filter(Boolean).join('；') || '无条件'
      const conditionActivationText = activation => {
        if (!activation || typeof activation !== 'object') return '—'
        const parts = []
        if (activation.constant) parts.push('常驻')
        if (Array.isArray(activation.keys) && activation.keys.length) parts.push(`关键词：${activation.keys.join('、')}`)
        if (Array.isArray(activation.secondaryKeys) && activation.secondaryKeys.length) parts.push(`次级关键词：${activation.secondaryKeys.join('、')}`)
        if (typeof activation.probability === 'number' && activation.probability !== 100) parts.push(`概率：${activation.probability}%`)
        if (activation.group) parts.push(`分组：${activation.group}`)
        return parts.length ? parts.join(' · ') : '—'
      }
      const renderConditionGroupContent = item => {
        const variables = Array.isArray(item?.variables) ? item.variables : []
        const cases = Array.isArray(item?.cases) ? item.cases : []
        const tables = Array.isArray(item?.tables) ? item.tables : []
        const dynamic = Array.isArray(item?.dynamic) ? item.dynamic : []
        return h('div', null,
          h('div', { className: 'sbs-muted' }, `变量依赖 ${variables.length} 项 · 激活：${conditionActivationText(item?.activation)}`),
          variables.length
            ? h('div', { className: 'sbs-muted' }, `变量：${variables.map(variable => `${variable.path || variable.raw || variable.kind || '—'}${variable.scope ? `（${variable.scope}）` : ''}${variable.access ? ` ${variable.access}` : ''}`).join('；')}`)
            : null,
          cases.map((branch, index) => h('div', { className: 'sbs-subitem', key: `condition-case-${index}` },
            h('div', { className: 'sbs-muted' }, `分支 ${branch.order || index + 1}${branch.line ? ` · 第 ${branch.line} 行` : ''} · ${conditionGuardText(branch.conditions)}`),
            branch.text ? h('div', { className: 'sbs-text' }, branch.text) : null,
            branch.definitions && typeof branch.definitions === 'object' && Object.keys(branch.definitions).length
              ? h('div', { className: 'sbs-muted' }, `局部定义：${Object.entries(branch.definitions).map(([name, definition]) => `${name} = ${definition?.expr ?? ''}`).join('；')}`)
              : null,
            Array.isArray(branch.entityRefs) && branch.entityRefs.length
              ? h('div', { className: 'sbs-muted' }, `关联实体：${branch.entityRefs.join('、')}`)
              : null)),
          tables.length
            ? h('details', { className: 'sbs-subitem' },
              h('summary', null, `数据表（${tables.length}）`),
              tables.map((table, index) => h('div', { key: `condition-table-${index}` },
                h('div', { className: 'sbs-muted' }, `${table?.name || `表 ${index + 1}`}${table?.rowCount != null ? ` · ${table.rowCount} 行` : ''}`),
                h('pre', { className: 'sbs-pre' }, JSON.stringify(table?.rows ?? table, null, 2)))))
            : null,
          dynamic.length
            ? h('div', { className: 'sbs-muted' }, `动态未展开（${dynamic.length}）：${dynamic.map(entry => `${entry.reason || '动态'}${entry.line ? `（第 ${entry.line} 行）` : ''}`).join('；')}`)
            : null)
      }

      const candidateSummary = (group, item) => {
        if (!item || typeof item !== 'object') return JSON.stringify(item)
        const participantText = Array.isArray(item.participants) && item.participants.length
          ? `；参与：${item.participants.map(part => `${part.entityRef}${part.role ? `（${part.role}）` : ''}`).join('、')}`
          : ''
        const evidenceText = Array.isArray(item.evidence) && item.evidence.length
          ? `；引文：${item.evidence.map(entry => `${entry.source}「${entry.quote}」${entry.verified ? '已核验' : '未核验'}`).join('；')}`
          : ''
        const evidenceStatus = item.evidenceStatus && item.evidenceStatus !== 'verified'
          ? `（${WB_EVIDENCE_STATUS_LABEL[item.evidenceStatus] || item.evidenceStatus}）`
          : ''
        if (group === 'entities') {
          const aliases = Array.isArray(item.aliases) && item.aliases.length ? `（别名：${item.aliases.join('、')}）` : ''
          return `${entityTypeLabel(item)} · ${item.name}${aliases} · 键 ${item.key || '—'}`
        }
        if (group === 'facts') {
          const category = factCategoryOf(item.category)
          const label = category === 'relation' ? `关系·${item.relationType || '—'}` : FACT_LABEL[category]
          return `${label} · ${item.title}：${item.text}${participantText}${evidenceText}${evidenceStatus}`
        }
        if (group === 'events') return `事件 · ${item.title}：${item.text}${participantText}${evidenceText}${evidenceStatus}`
        if (group === 'roleViews') return `${item.ownerRef} 知道「${item.about}」${item.targetId ? `（${item.targetKind} ${item.targetId}）` : ''}${evidenceText}${evidenceStatus}`
        if (group === 'latentSettings') return `条件设定 · ${item.title}：${item.text}（条件：${item.condition || '—'}）${evidenceText}${evidenceStatus}`
        if (group === 'conditionGroups') return `条件变体组 · ${item.title}：${Array.isArray(item.cases) ? item.cases.length : 0} 个分支`
        if (group === 'entryClassifications') return `条目分类 · ${item.title || item.ref || item.id || '（无标题）'}：${ENTRY_KIND_LABEL[item.kind] || item.kind || '—'}${item.reason ? `（${item.reason}）` : ''}`
        return `预设节点 · ${item.title}：${item.text}（时间：${item.timeAnchor || '—'}，触发：${item.trigger || '—'}）${evidenceText}${evidenceStatus}`
      }
      const candidateBrief = (group, item) => {
        if (!item || typeof item !== 'object') return String(item)
        const evidenceStatus = item.evidenceStatus && item.evidenceStatus !== 'verified'
          ? ` · ${WB_EVIDENCE_STATUS_LABEL[item.evidenceStatus] || item.evidenceStatus}`
          : ''
        if (group === 'entities') return `${entityTypeLabel(item)} · ${item.name || '（无名）'}`
        if (group === 'facts') {
          const category = factCategoryOf(item.category)
          const label = category === 'relation' ? `关系·${item.relationType || '—'}` : FACT_LABEL[category]
          return `${label} · ${item.title || '（无标题）'}${evidenceStatus}`
        }
        if (group === 'events') return `事件 · ${item.title || '（无标题）'}${evidenceStatus}`
        if (group === 'roleViews') return `角色视角 · ${item.ownerRef || '—'} 知道「${item.about || '—'}」${evidenceStatus}`
        if (group === 'latentSettings') return `条件设定 · ${item.title || '（无标题）'}${evidenceStatus}`
        if (group === 'conditionGroups') return `条件变体组 · ${item.title || '（无标题）'} · ${Array.isArray(item.cases) ? item.cases.length : 0} 分支`
        if (group === 'entryClassifications') return `条目分类 · ${item.title || item.ref || item.id || '（无标题）'} · ${ENTRY_KIND_LABEL[item.kind] || item.kind || '—'}`
        return `预设节点 · ${item.title || '（无标题）'}${evidenceStatus}`
      }

      React.useEffect(() => {
        if (tab === 'recalls' && status?.ok) loadDebug()
      }, [tab, gameId, status?.ok])

      React.useEffect(() => {
        if (!status?.ok) return
        if (tab === 'transfer') loadBackups()
        if (tab === 'worldbook') {
          loadWorldbookSources()
          loadWorldbookBaselines()
          loadWorldbookSettings()
        }
        if (tab === 'baselineEdit') loadWorldbookBaselines()
        if (tab === 'logs' || tab === 'logEvents' || tab === 'recalls') loadLogs()
      }, [tab, gameId, status?.ok])

      React.useEffect(() => {
        if (!status?.ok || !ui) return undefined
        let alive = true
        const actionSeq = wbActionSeqRef.current
        ;(async () => {
          try {
            const current = await call(ui, 'worldbook-agent-current', { gameId })
            if (!alive || wbActionSeqRef.current !== actionSeq) return
            setWbAgentSessionStale(Boolean(current?.stale))
            const job = current?.job
            if (job?.taskId && job.status === 'running') {
              setWbAgentJob(prev => prev?.taskId === job.taskId ? prev : {
                taskId: job.taskId,
                id: job.id,
                name: job.name || '',
                rev: job.rev,
                status: 'running',
                startedAt: job.startedAt || '',
                progress: job.progress || { phase: 'check', percent: 0, message: '检查：准备数据' },
              })
              setNotice('检查与修复 Agent 运行中…')
              return
            }
            const draft = current?.draft
            if (draft?.draftId) {
              await loadWorldbookAgentDraft(draft.draftId)
              if (alive) await checkWorldbookQuality({ id: draft.baselineId, rev: draft.rev })
              return
            }
            const check = current?.check
            if (check?.id) {
              await checkWorldbookQuality({ id: check.id, rev: check.rev })
              if (alive) setNotice('已恢复上次检查结论与待处理问题')
            }
          } catch { /* 恢复检查与修复草稿不影响页面加载 */ }
        })()
        return () => { alive = false }
      }, [gameId, ui, status?.ok])

      // 重启酒馆或重开面板后，从插件临时槽恢复未确认的待保存修改（单槽，只对当前基线版本有效）。
      React.useEffect(() => {
        if (!status?.ok || !ui) return undefined
        let alive = true
        const actionSeq = wbActionSeqRef.current
        ;(async () => {
          try {
            const current = await callLarge(ui, 'worldbook-edit-pending-read', { gameId }, gameId)
            if (!alive || wbActionSeqRef.current !== actionSeq) return
            const pending = current?.pending
            const operations = Array.isArray(pending?.operations) ? pending.operations : []
            if (!operations.length || !pending.baselineId || !pending.rev) return
            if (wbEditOpsRef.current.length) return
            const view = await callLarge(ui, 'worldbook-read', { gameId, id: pending.baselineId, rev: pending.rev }, gameId)
            if (!alive || wbActionSeqRef.current !== actionSeq) return
            if (wbEditOpsRef.current.length || view?.version?.rev !== pending.rev) return
            setWbView(view)
            setWbDiff(null)
            setWbEditOps(operations)
            setWbEditPanelOpen(true)
            setNotice('已恢复上次未保存的世界书修改')
          } catch { /* 恢复待保存修改失败不影响页面加载 */ }
        })()
        return () => { alive = false }
      }, [gameId, ui, status?.ok])

      // 世界书页「基线编辑」子页签：切到页签或切换基线时，读取选中基线当前版本的完整视图。
      React.useEffect(() => {
        if (tab !== 'baselineEdit' || !status?.ok || !ui) return undefined
        const baseline = wbBaselines.find(item => item.id === wbBaselineEditId)
          || wbBaselines.find(item => item.activeRev) || wbBaselines[0] || null
        if (!baseline?.id) return undefined
        if (wbView && wbView.id === baseline.id && wbView.version?.rev === baseline.activeRev) return undefined
        let alive = true
        ;(async () => {
          try {
            const view = await callLarge(ui, 'worldbook-read', { gameId, id: baseline.id, rev: baseline.activeRev }, gameId)
            if (!alive) return
            setWbView(view)
            setWbDiff(null)
          } catch (failure) {
            if (alive) setError(errorText(failure))
          }
        })()
        return () => { alive = false }
      }, [tab, wbBaselines, wbBaselineEditId, wbActiveRefresh, status?.ok, ui, gameId])

      // §59 重启酒馆或重开面板后，从插件临时槽恢复记忆页未确认的本局待保存修改（单槽，只对当前对局有效）。
      React.useEffect(() => {
        if (!status?.ok || !ui) return undefined
        let alive = true
        const actionSeq = wbActionSeqRef.current
        ;(async () => {
          try {
            const current = await callLarge(ui, 'local-edit-pending-read', { gameId }, gameId)
            if (!alive || wbActionSeqRef.current !== actionSeq) return
            const pending = current?.pending
            const operations = Array.isArray(pending?.operations) ? pending.operations : []
            if (!operations.length) return
            if (wbLocalOpsRef.current.length) return
            setWbLocalOps(operations)
            wbLocalSeqRef.current = Math.max(wbLocalSeqRef.current, ...operations
              .filter(op => op?.op === 'add' && typeof op.tempId === 'string')
              .map(op => Number((/^local_(\d+)$/.exec(op.tempId) || [])[1]) || 0))
            setWbLocalPanelOpen(true)
            setNotice(`已恢复上次未保存的 ${operations.length} 项本局修改`)
          } catch { /* 恢复本局待保存修改失败不影响页面加载 */ }
        })()
        return () => { alive = false }
      }, [gameId, ui, status?.ok])

      React.useEffect(() => {
        if (!status?.ok || !ui) return undefined
        let alive = true
        const actionSeq = wbActionSeqRef.current
        ;(async () => {
          try {
            const current = await callLarge(ui, 'worldbook-draft-current', { gameId }, gameId)
            if (!alive || wbActionSeqRef.current !== actionSeq || !current?.draft?.draftId) return
            const draft = current.draft
            const parse = current.parse || { draftId: draft.draftId, status: 'idle' }
            if (parse.status === 'succeeded') {
              const preview = await callLarge(ui, 'worldbook-parse-result', { gameId, draftId: draft.draftId }, gameId)
              if (!alive || wbActionSeqRef.current !== actionSeq) return
              setWbDraft(draft)
              setWbParse(parse)
              setWbPreview(preview)
              setWbRuleEditing(null)
              setNotice(`已恢复《${draft.name || '世界书'}》的解析结果，请检查预览后确认导入`)
              setTab('worldbook')
              return
            }
              setWbDraft(draft)
              setWbParse(parse)
              if (parse.status === 'running') {
                setWbPreview(null)
                setNotice(`正在解析《${draft.name || '世界书'}》…`)
                setTab('worldbook')
              } else if (parse.status === 'paused') {
                setWbPreview(null)
                const pausedProgress = parse.phase === 'reconcile'
                  ? `跨批核对 ${parse.reconcileDone || 0}/${parse.reconcileTotal || 0} 批`
                  : parse.phase === 'finalize'
                    ? '整理解析结果'
                    : `批次 ${parse.batchesDone || 0}/${parse.batchesTotal || 0}`
                setNotice(`上次解析已中断，已完成${pausedProgress}，点击“继续解析”继续`)
                setTab('worldbook')
              }
          } catch { /* 恢复世界书草稿不影响页面加载 */ }
        })()
        return () => { alive = false }
      }, [gameId, ui, status?.ok])

      React.useEffect(() => {
        if (!status?.ok) {
          setWbActive([])
          return undefined
        }
        let alive = true
        setWbActiveLoading(true)
        ;(async () => {
          try {
            const result = await callLarge(ui, 'worldbook-active', { gameId }, gameId)
            if (alive) setWbActive(Array.isArray(result?.baselines) ? result.baselines : [])
          } catch (failure) {
            if (alive) setError(errorText(failure))
          } finally {
            if (alive) setWbActiveLoading(false)
          }
        })()
        return () => { alive = false }
      }, [gameId, ui, status?.ok, refreshToken, wbActiveRefresh])

      React.useEffect(() => {
        const draftId = wbDraft?.draftId
        const parse = wbParse
        if (!draftId || !parse || parse.draftId !== draftId || parse.status !== 'running') return undefined
        let alive = true
        let timer = null
        let pollErrors = 0
        const poll = async () => {
          try {
            const next = await call(ui, 'worldbook-parse-status', { gameId, draftId })
            if (!alive || !next) return
            if (next.draftId !== draftId) {
              setError('解析进度与当前草稿不一致，请刷新页面后重试')
              return
            }
            pollErrors = 0
            if (next.status === 'running') {
              setWbParse(next)
              timer = setTimeout(poll, 600)
              return
            }
            if (next.status === 'succeeded') {
              setWbParse(next)
              try {
                const parsed = await callLarge(ui, 'worldbook-parse-result', { gameId, draftId }, gameId)
                if (!alive) return
                setWbPreview(parsed)
                setWbRuleEditing(null)
                setError('')
                setNotice(`已解析《${wbDraft?.name || '世界书'}》，请检查预览后点击“确认导入”`)
              } catch (failure) {
                if (!alive) return
                setWbPreview(null)
                setNotice('')
                setError(`解析已完成，但读取结果失败：${errorText(failure)}；可点击“重新解析”重试`)
              }
              return
            }
            setWbParse(next)
            setNotice('')
            setError('')
            return
          } catch (failure) {
            if (!alive) return
            pollErrors += 1
            if (pollErrors <= 10) {
              timer = setTimeout(poll, 800)
              return
            }
            const message = errorText(failure)
            setWbParse(current => current && current.draftId === draftId
              ? { ...current, status: 'failed', error: message }
              : current)
            setError(`读取解析进度失败：${message}`)
          }
        }
        timer = setTimeout(poll, 250)
        return () => {
          alive = false
          if (timer) clearTimeout(timer)
        }
      }, [gameId, ui, wbDraft?.draftId, wbParse?.draftId, wbParse?.status])

      // §59 记忆页待保存修改队列的合并与叠加（纯函数）。队列项只写本局：add/update/delete 针对本局记录，
      // override/hide 针对世界书基线记录（本局覆盖，不改基线）。
      const LOCAL_ADD_KINDS = ['entity', 'fact', 'event', 'roleView', 'profileVariable', 'placeRule', 'item', 'latentSetting', 'presetNode', 'storyRule']
      const localKindOf = kind => kind === 'rule' ? 'storyRule' : kind
      const wbKindOfLocal = kind => kind === 'storyRule' ? 'rule' : kind
      const newLocalTempId = () => {
        wbLocalSeqRef.current += 1
        return `local_${wbLocalSeqRef.current}`
      }
      const mergeLocalOps = (ops, next) => {
        if (!next) return ops
        if (next.op === 'add') {
          return [...ops.filter(item => !(item.op === 'add' && item.tempId === next.tempId)), next]
        }
        if (next.op === 'update') {
          const hit = item => (item.op === 'add' && item.tempId === next.id) || (item.op === 'update' && item.kind === next.kind && item.id === next.id)
          if (!ops.some(hit)) return [...ops, next]
          return ops.map(item => hit(item)
            ? (item.op === 'add' ? { ...item, data: next.data } : { ...item, data: next.data })
            : item)
        }
        if (next.op === 'delete') {
          if (ops.some(item => item.op === 'add' && item.tempId === next.id)) {
            return ops.filter(item => !(item.op === 'add' && item.tempId === next.id))
          }
          return [...ops.filter(item => !((item.op === 'update' || item.op === 'delete') && item.kind === next.kind && item.id === next.id)), next]
        }
        if (next.op === 'override' || next.op === 'hide') {
          const sameKey = item => item.kind === next.kind && item.id === next.id && item.baselineId === next.baselineId
          // 重新覆盖/隐藏同一条记录时撤掉队列里同键的「还原基线」，避免重复提交。
          const rest = ops.filter(item => !(item.op === 'restore-baseline' && sameKey(item)))
          const hit = item => (item.op === 'override' || item.op === 'hide') && sameKey(item)
          if (!rest.some(hit)) return [...rest, next]
          return rest.map(item => hit(item) ? next : item)
        }
        if (next.op === 'restore-baseline') {
          // 还原基线要留在队列里：既移除未保存的同键覆盖/隐藏，也用来遮住已保存的 baselineOverride 记录。
          const sameKey = item => item.kind === next.kind && item.id === next.id && item.baselineId === next.baselineId
          const rest = ops.filter(item => !(sameKey(item) && (item.op === 'override' || item.op === 'hide' || item.op === 'restore-baseline')))
          return [...rest, next]
        }
        return [...ops, next]
      }
      const pushLocalOp = op => setWbLocalOps(prev => mergeLocalOps(prev, op))
      const applyLocalOpsToRecords = (list, ops) => {
        if (!Array.isArray(ops) || !ops.length) return list
        const next = list.slice()
        const indexOfId = id => next.findIndex(item => item.id === id)
        for (const op of ops) {
          if (op.op === 'add' && LOCAL_ADD_KINDS.includes(op.kind)) {
            const index = indexOfId(op.tempId)
            const item = { id: op.tempId, kind: op.kind, data: op.data, activeRev: 0, rev: 1, temp: true }
            if (index >= 0) next[index] = item
            else next.push(item)
          } else if (op.op === 'update') {
            const index = indexOfId(op.id)
            if (index >= 0) next[index] = { ...next[index], data: op.data }
          } else if (op.op === 'delete') {
            const index = indexOfId(op.id)
            if (index >= 0) next.splice(index, 1)
          }
        }
        return next
      }
      const applyLocalOverridesToActive = (activeList, ops) => {
        const overrides = (Array.isArray(ops) ? ops : []).filter(op => op.op === 'override' || op.op === 'hide')
        if (!activeList.length || !overrides.length) return activeList
        return activeList.map(baseline => {
          const relevant = overrides.filter(op => op.baselineId === baseline.id)
          if (!relevant.length) return baseline
          const parsed = { ...(baseline.parsed || {}) }
          let rules = Array.isArray(baseline.rules) ? baseline.rules.slice() : []
          for (const op of relevant) {
            if (op.kind === 'rule') {
              if (op.op === 'hide') rules = rules.filter(rule => rule?.id !== op.id)
              else rules = rules.map(rule => rule?.id === op.id ? { ...op.data, id: op.id } : rule)
              continue
            }
            const collection = WB_EDIT_COLLECTIONS[op.kind]
            if (!collection) continue
            const idKey = op.kind === 'entity' ? 'key' : 'id'
            const list = Array.isArray(parsed[collection]) ? parsed[collection] : []
            if (op.op === 'hide') {
              parsed[collection] = list.filter(item => item?.[idKey] !== op.id)
              continue
            }
            let found = false
            const replaced = list.map(item => {
              if (item?.[idKey] !== op.id) return item
              found = true
              return { ...op.data, [idKey]: op.id }
            })
            parsed[collection] = found ? replaced : [...replaced, { ...op.data, [idKey]: op.id }]
          }
          return { ...baseline, parsed, rules }
        })
      }

      // §59 记忆页：编辑/删除世界书基线记录 → 本局覆盖/隐藏（不改基线）；新增与修改本局记录 → 本局队列。
      // 已保存的覆盖存为本局 baselineOverride 记录，与队列里的待保存覆盖一并用于展示；effectiveOverrides 在其后计算。
      const localKindName = kind => ({ ...WB_EDIT_LABEL, storyRule: '规则与机制' }[kind] || kind)
      const localFormKind = kind => kind === 'storyRule' ? 'rule' : kind
      const localOverrideOf = (baselineId, kind, id) => effectiveOverrides.find(op =>
        (op.op === 'override' || op.op === 'hide') && op.baselineId === baselineId && op.kind === kind && op.id === id)
      const localEditorUpdate = update => setWbLocalEditor(prev => {
        if (!prev) return prev
        const next = typeof update === 'function' ? update(prev.draft) : update
        return next && next !== prev.draft ? { ...prev, draft: next } : prev
      })
      const openLocalOverrideEditor = (baseline, kind, record, options = {}) => {
        if (!baseline?.id || busyRef.current) return
        setError('')
        setNotice('')
        setWbLocalEditor({
          scope: 'override',
          baselineId: baseline.id,
          baselineName: baseline.name || '',
          kind,
          id: baselineRecordId(kind, record),
          origin: options.origin || '',
          draft: baselineDraftFromRecord(kind, record),
        })
      }
      const openNewLocalStructuredEditor = (kind, prefill = {}) => {
        if (busyRef.current) return
        setError('')
        setNotice('')
        setWbLocalEditor({ scope: 'new', kind, draft: { ...baselineDraftFromRecord(localFormKind(kind), {}), ...prefill } })
      }
      // 覆盖世界书条件变体组只改标题、存疑、分支正文与引用，保留基线里的条件、变量、数据表等字段。
      const mergeLocalConditionGroupOverride = (original, patch) => {
        const baseCases = Array.isArray(original?.cases) ? original.cases : []
        const cases = baseCases.map(branch => {
          const nextCase = (Array.isArray(patch?.cases) ? patch.cases : []).find(item => item && item.id === branch?.id)
          return nextCase ? { ...branch, text: nextCase.text } : branch
        })
        const next = { ...original, title: patch.title, uncertain: patch.uncertain === true, cases }
        if (Array.isArray(patch.refs) && patch.refs.length) next.refs = patch.refs
        else delete next.refs
        return next
      }
      const openLocalRecordEditor = row => {
        if (!row?.id || busyRef.current) return
        setError('')
        setNotice('')
        setWbLocalEditor({ scope: 'local', kind: row.kind, id: row.id, draft: baselineDraftFromRecord(localFormKind(row.kind), row.data || {}) })
      }
      const submitLocalEditor = () => {
        const editor = wbLocalEditor
        if (!editor) return
        const formKind = localFormKind(editor.kind)
        let data = baselineDraftToData(formKind, editor.draft)
        if (editor.scope === 'override' && editor.kind === 'conditionGroup') {
          const original = wbActive
            .flatMap(baseline => (Array.isArray(baseline.parsed?.conditionGroups) ? baseline.parsed.conditionGroups : []))
            .find(group => group?.id === editor.id)
          if (original) data = mergeLocalConditionGroupOverride(original, data)
        }
        if (editor.scope === 'new') pushLocalOp({ op: 'add', kind: editor.kind, tempId: newLocalTempId(), data })
        else if (editor.scope === 'local') pushLocalOp({ op: 'update', kind: editor.kind, id: editor.id, data })
        else pushLocalOp({ op: 'override', baselineId: editor.baselineId, kind: editor.kind, id: editor.id, data })
        setWbLocalEditor(null)
      }
      const hideLocalBaseline = (baseline, kind, record) => {
        const id = baselineRecordId(kind, record)
        const title = baselineRecordLabel(kind, record)
        if (typeof window.confirm === 'function'
          && !window.confirm(`在本局隐藏${WB_EDIT_LABEL[kind] || '记录'}“${title}”？确认保存前只在界面隐藏，不改世界书基线。`)) return
        pushLocalOp({ op: 'hide', baselineId: baseline.id, kind, id })
        if (wbLocalEditor && wbLocalEditor.scope === 'override' && wbLocalEditor.baselineId === baseline.id
          && wbLocalEditor.kind === kind && wbLocalEditor.id === id) setWbLocalEditor(null)
      }
      const restoreLocalBaseline = (baseline, kind, record) => {
        pushLocalOp({ op: 'restore-baseline', baselineId: baseline.id, kind, id: baselineRecordId(kind, record) })
      }
      const localFormEntities = () => {
        const parsed = wbActive.map(baseline => baseline.parsed).find(item => item && Array.isArray(item.entities)) || {}
        return Array.isArray(parsed.entities) ? parsed.entities : []
      }
      const renderLocalEditorForm = editor => {
        // 覆盖世界书基线记录时，表单里的引用与实体选项沿用该基线的解析数据；本局记录用首个可用基线的实体列表。
        const source = editor.baselineId ? wbActive.find(baseline => baseline.id === editor.baselineId) : null
        const parsed = source?.parsed || {}
        const entities = Array.isArray(parsed.entities) ? parsed.entities : localFormEntities()
        return h(BaselineRecordForm, {
          kind: localFormKind(editor.kind),
          draft: editor.draft,
          setDraft: localEditorUpdate,
          onSubmit: submitLocalEditor,
          onCancel: () => setWbLocalEditor(null),
          busy,
          entities,
          entries: source?.entries || [],
          parsed,
          isNew: editor.scope === 'new',
        })
      }
      const renderLocalOverrideEditor = (kind, record, baseline) => {
        const editor = wbLocalEditor
        const id = baselineRecordId(kind, record)
        if (!editor || editor.scope !== 'override' || editor.baselineId !== baseline?.id
          || editor.kind !== kind || editor.id !== id) return null
        return h('div', { className: 'sbs-subitem' },
          h('div', { className: 'sbs-muted' }, `本局覆盖：保存后只在本局生效，不改世界书基线《${baseline.name || editor.baselineName || ''}》。`),
          renderLocalEditorForm(editor),
          kind !== 'conditionGroup'
            ? h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => hideLocalBaseline(baseline, kind, record) }, '删除这条记录（本局隐藏）'))
            : null)
      }
      const renderLocalOverrideBadge = (baseline, kind, record) => {
        const op = localOverrideOf(baseline?.id, kind, baselineRecordId(kind, record))
        if (!op || op.op !== 'override') return null
        return h('div', { className: 'sbs-actions' },
          h('span', { className: 'sbs-badge' }, '本局覆盖'),
          h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => restoreLocalBaseline(baseline, kind, record) }, '还原基线'))
      }
      const renderLocalNewForm = kinds => {
        const editor = wbLocalEditor
        if (!editor || editor.scope !== 'new' || !kinds.includes(editor.kind)) return null
        return h('div', { className: 'sbs-card' },
          h('div', { className: 'sbs-card-title' }, `新增${localKindName(editor.kind)}（进入待保存修改）`),
          renderLocalEditorForm(editor))
      }

      const records = store?.manual?.records || {}
      const allVersions = record => Array.isArray(record?.versions)
        ? record.versions.filter(item => item && typeof item === 'object')
        : []
      const committedActive = []
      for (const [id, record] of Object.entries(records)) {
        if (!record || typeof record !== 'object') continue
        const version = allVersions(record).find(item => item.rev === record.activeRev)
        if (version && version.data && typeof version.data === 'object') {
          committedActive.push({ id, ...version, activeRev: record.activeRev, record })
        }
      }
      // 列表先把待保存修改叠加展示：新增的显示、修改的显示新内容、删除的先隐藏；确认保存才写入本局。
      const rawActive = applyLocalOpsToRecords(committedActive, wbLocalOps)
      const activeEntities = rawActive.filter(item => item.kind === 'entity')
      const activeEntityIds = new Set(activeEntities.map(item => item.id))
      // 端点被删除的关系连接从使用中隐藏；世界侧的事实、事件仍保留。
      const active = rawActive.filter(item => !(item.kind === 'fact' && item.data?.category === 'relation'
        && (Array.isArray(item.data.entityRefs) ? item.data.entityRefs : []).some(id => !activeEntityIds.has(id))))
      const facts = active.filter(item => item.kind === 'fact')
      const events = active.filter(item => item.kind === 'event')
      const profiles = active.filter(item => item.kind === 'profileVariable')
      const views = active.filter(item => item.kind === 'roleView')
      const rules = active.filter(item => item.kind === 'placeRule')
      const items = active.filter(item => item.kind === 'item')
      const localStoryRules = active.filter(item => item.kind === 'storyRule')
      const localLatentSettings = active.filter(item => item.kind === 'latentSetting')
      const localPresetNodes = active.filter(item => item.kind === 'presetNode')
      const localConditionGroups = active.filter(item => item.kind === 'conditionGroup')
      const persons = activeEntities.filter(item => entityTypesOf(item.data).includes('person'))
      const places = activeEntities.filter(item => entityTypesOf(item.data).includes('place'))

      const entityName = id => {
        const current = activeEntities.find(item => item.id === id)
        if (current) return current.data?.name || id || '（未关联）'
        const record = records[id]
        const versions = allVersions(record)
        const last = versions[versions.length - 1]
        return last?.data?.name || id || '（未关联）'
      }
      const factLabel = fact => {
        const category = factCategoryOf(fact.data?.category)
        return FACT_LABEL[category] || FACT_LABEL.fact
      }
      const participantText = participants => (Array.isArray(participants) ? participants : [])
        .map(item => `${entityName(item.entityId)}${item.role ? `（${item.role}）` : ''}`).join('、')
      const factsOfEntity = id => facts.filter(fact => Array.isArray(fact.data?.entityRefs) && fact.data.entityRefs.includes(id))
      const eventsOfEntity = id => events.filter(event => event.data?.placeId === id
        || (Array.isArray(event.data?.participants) && event.data.participants.some(item => item?.entityId === id)))

      const openEntity = id => {
        setExpandedId(current => current === id ? null : id)
        setProfileDraft(null)
        setViewDraft(null)
        setRuleDraft(null)
        setItemDraft(null)
      }
      const editEntity = row => {
        setTab('entities')
        const types = entityTypesOf(row.data)
        setEntityDraft({
          id: row.id, baseRev: row.activeRev,
          entityType: types[0] || row.data.entityType,
          types: types.length ? types : ['person'],
          name: row.data.name, aliases: joinList(row.data.aliases), note: row.data.note || '',
        })
      }
      const editFact = row => {
        setTab('facts')
        setFactDraft({
          id: row.id, baseRev: row.activeRev,
          category: factCategoryOf(row.data.category),
          title: row.data.title, text: row.data.text,
          entityRefs: Array.isArray(row.data.entityRefs) ? row.data.entityRefs : [],
          relationType: row.data.relationType || '',
          participants: Array.isArray(row.data.participants) ? row.data.participants.map(item => ({ entityId: item.entityId || '', role: item.role || '' })) : [],
          validFrom: row.data.validFrom || '', validTo: row.data.validTo || '', note: row.data.note || '',
          uncertain: row.data.uncertain === true,
        })
      }
      const editEvent = row => {
        setTab('facts')
        setEventDraft({
          id: row.id, baseRev: row.activeRev, title: row.data.title, text: row.data.text,
          occurredAt: row.data.occurredAt || '', placeId: row.data.placeId || '',
          participants: Array.isArray(row.data.participants) ? row.data.participants.map(item => ({ entityId: item.entityId || '', role: item.role || '' })) : [],
          result: row.data.result || '', note: row.data.note || '',
        })
      }
      const editProfile = row => setProfileDraft({ id: row.id, baseRev: row.activeRev, ownerId: row.data.ownerId || row.data.entityId || '', category: row.data.category, text: row.data.text })
      const editView = row => setViewDraft({ id: row.id, baseRev: row.activeRev, ownerId: row.data.ownerId || '', about: row.data.about || '', awareness: row.data.awareness || '', attitude: row.data.attitude || '', sourceRefs: joinList(row.data.sourceRefs), note: row.data.note || '' })
      const editRule = row => setRuleDraft({ id: row.id, baseRev: row.activeRev, ownerId: row.data.ownerId || '', title: row.data.title, text: row.data.text, note: row.data.note || '' })
      const editItem = row => setItemDraft({ id: row.id, baseRev: row.activeRev, ownerId: row.data.ownerId || '', name: row.data.name, quantity: row.data.quantity || '', note: row.data.note || '' })

      // §59 本局记录的新增与修改也先进入待保存修改，确认保存才真正写入本局。
      const pushRecordDraft = (kind, draft, data) => {
        if (draft.id) pushLocalOp({ op: 'update', kind, id: draft.id, data })
        else pushLocalOp({ op: 'add', kind, tempId: newLocalTempId(), data })
      }
      const saveEntity = async () => {
        if (!entityDraft) return
        const types = entityTypesOf(entityDraft)
        pushRecordDraft('entity', entityDraft, { entityType: types[0] || entityDraft.entityType, types, name: entityDraft.name, aliases: splitList(entityDraft.aliases), note: entityDraft.note })
        setEntityDraft(null)
      }
      const saveFact = async () => {
        if (!factDraft) return
        const category = factDraft.category || 'fact'
        const data = {
          category, title: factDraft.title, text: factDraft.text,
          entityRefs: category === 'relation' ? [] : factDraft.entityRefs,
          relationType: category === 'relation' ? factDraft.relationType : '',
          participants: factDraft.participants || [],
          validFrom: factDraft.validFrom, validTo: factDraft.validTo, note: factDraft.note,
          uncertain: factDraft.uncertain === true,
        }
        pushRecordDraft('fact', factDraft, data)
        setFactDraft(null)
      }
      const saveEvent = async () => {
        if (!eventDraft) return
        const data = {
          title: eventDraft.title, text: eventDraft.text, occurredAt: eventDraft.occurredAt,
          placeId: eventDraft.placeId, participants: eventDraft.participants, result: eventDraft.result, note: eventDraft.note,
        }
        pushRecordDraft('event', eventDraft, data)
        setEventDraft(null)
      }
      const saveProfile = async () => {
        if (!profileDraft) return
        const data = { ownerId: profileDraft.ownerId, category: profileDraft.category, text: profileDraft.text }
        pushRecordDraft('profileVariable', profileDraft, data)
        setProfileDraft(null)
      }
      const saveView = async () => {
        if (!viewDraft) return
        const data = { ownerId: viewDraft.ownerId, about: viewDraft.about, awareness: viewDraft.awareness, attitude: viewDraft.attitude, sourceRefs: splitList(viewDraft.sourceRefs), note: viewDraft.note }
        pushRecordDraft('roleView', viewDraft, data)
        setViewDraft(null)
      }
      const saveRule = async () => {
        if (!ruleDraft) return
        const data = { ownerId: ruleDraft.ownerId, title: ruleDraft.title, text: ruleDraft.text, note: ruleDraft.note }
        pushRecordDraft('placeRule', ruleDraft, data)
        setRuleDraft(null)
      }
      const saveItem = async () => {
        if (!itemDraft) return
        const data = { ownerId: itemDraft.ownerId, name: itemDraft.name, quantity: itemDraft.quantity, note: itemDraft.note }
        pushRecordDraft('item', itemDraft, data)
        setItemDraft(null)
      }

      const retire = async row => {
        const labels = {
          entity: `实体“${row.data.name}”`, fact: `事实“${row.data.title}”`, event: `事件“${row.data.title}”`,
          roleView: '角色视角条目', profileVariable: '人物档案条目', placeRule: '地点规则', item: `普通物品“${row.data.name}”`,
          latentSetting: `条件设定“${row.data.title}”`, presetNode: `预设节点“${row.data.title}”`, conditionGroup: `条件变体组“${row.data.title}”`, storyRule: `规则“${row.data.title}”`,
        }
        const warning = '确认保存前只在界面隐藏，保存后可恢复。'
        if (typeof window.confirm === 'function' && !window.confirm(`删除${labels[row.kind] || '记录'}？${warning}`)) return
        pushLocalOp({ op: 'delete', kind: row.kind, id: row.id })
        if (entityDraft?.id === row.id) setEntityDraft(null)
        if (factDraft?.id === row.id) setFactDraft(null)
        if (eventDraft?.id === row.id) setEventDraft(null)
        if (profileDraft?.id === row.id) setProfileDraft(null)
        if (viewDraft?.id === row.id) setViewDraft(null)
        if (ruleDraft?.id === row.id) setRuleDraft(null)
        if (itemDraft?.id === row.id) setItemDraft(null)
        if (row.kind === 'entity') {
          setProfileDraft(draft => draft?.ownerId === row.id ? null : draft)
          setViewDraft(draft => draft?.ownerId === row.id ? null : draft)
          setRuleDraft(draft => draft?.ownerId === row.id ? null : draft)
          setItemDraft(draft => draft?.ownerId === row.id ? null : draft)
          if (expandedId === row.id) setExpandedId(null)
        }
      }

      const restore = async (id, rev, baseRev) => {
        const result = await runWrite('restore', { gameId, id, rev, baseRev }, '已恢复到所选版本')
        if (result) {
          setEntityDraft(null); setFactDraft(null); setEventDraft(null)
          setProfileDraft(null); setViewDraft(null); setRuleDraft(null); setItemDraft(null)
        }
      }

      const promote = async row => {
        if (typeof window.confirm === 'function' && !window.confirm(`把普通物品“${row.data.name}”升为关键物品实体？原记录与历史保留，并自动建立“持有”关系。`)) return
        const result = await runWrite('promote-item', { gameId, id: row.id, baseRev: row.activeRev }, '已升为关键物品实体')
        if (result && itemDraft?.id === row.id) setItemDraft(null)
      }

      const tabButton = (id, label) => h('button', { key: id, type: 'button', className: `sbs-tab${tab === id ? ' sbs-tab-active' : ''}`, onClick: () => setTab(id) }, label)

      const subList = (rows, renderRow) => rows.length
        ? rows.map(renderRow)
        : h('div', { className: 'sbs-empty' }, '暂无')

      const profileSection = row => {
        const rows = profiles.filter(item => (item.data.ownerId || item.data.entityId) === row.id && item.id !== profileDraft?.id)
        return h('div', { className: 'sbs-section', key: `${row.id}-profiles` },
          h('div', { className: 'sbs-section-head' },
            h('div', { className: 'sbs-section-title' }, `人物档案（${rows.length}）`),
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => setProfileDraft({ ...EMPTY_PROFILE, ownerId: row.id }) }, '新增档案')),
          profileDraft && profileDraft.ownerId === row.id ? h(ProfileForm, { draft: profileDraft, setDraft: setProfileDraft, onSubmit: saveProfile, onCancel: () => setProfileDraft(null), busy, ownerName: row.data.name }) : null,
          subList(rows, item => h('div', { className: 'sbs-subitem', key: item.id },
            h('div', null, `${item.data.category}：${item.data.text}`),
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editProfile(item) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(item) }, '删除')))))
      }

      const viewSection = row => {
        const rows = views.filter(item => item.data.ownerId === row.id && item.id !== viewDraft?.id)
        return h('div', { className: 'sbs-section', key: `${row.id}-views` },
          h('div', { className: 'sbs-section-head' },
            h('div', { className: 'sbs-section-title' }, `角色视角（${rows.length}）`),
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => setViewDraft({ ...EMPTY_VIEW, ownerId: row.id }) }, '新增视角')),
          viewDraft && viewDraft.ownerId === row.id ? h(ViewForm, { draft: viewDraft, setDraft: setViewDraft, onSubmit: saveView, onCancel: () => setViewDraft(null), busy, ownerName: row.data.name }) : null,
          subList(rows, item => h('div', { className: 'sbs-subitem', key: item.id },
            h('div', { className: 'sbs-text' }, `${item.data.about}${item.data.awareness ? ` · 知晓：${item.data.awareness}` : ''}${item.data.attitude ? ` · 态度：${item.data.attitude}` : ''}`),
            item.data.sourceRefs?.length ? h('div', { className: 'sbs-muted' }, `来源引用：${joinList(item.data.sourceRefs)}`) : null,
            item.data.note ? h('div', { className: 'sbs-muted' }, `备注：${item.data.note}`) : null,
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editView(item) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(item) }, '删除')))))
      }

      const itemSection = row => {
        const rows = items.filter(item => item.data.ownerId === row.id && item.id !== itemDraft?.id)
        return h('div', { className: 'sbs-section', key: `${row.id}-items` },
          h('div', { className: 'sbs-section-head' },
            h('div', { className: 'sbs-section-title' }, `普通物品（${rows.length}）`),
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => setItemDraft({ ...EMPTY_ITEM, ownerId: row.id }) }, '新增物品')),
          itemDraft && itemDraft.ownerId === row.id ? h(ItemForm, { draft: itemDraft, setDraft: setItemDraft, onSubmit: saveItem, onCancel: () => setItemDraft(null), busy, ownerName: row.data.name }) : null,
          subList(rows, item => h('div', { className: 'sbs-subitem', key: item.id },
            h('div', null, `${item.data.name}${item.data.quantity ? ` × ${item.data.quantity}` : ''}`),
            item.data.note ? h('div', { className: 'sbs-muted' }, `备注：${item.data.note}`) : null,
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editItem(item) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => promote(item) }, '升为关键物品'),
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(item) }, '删除')))))
      }

      const ruleSection = row => {
        const rows = rules.filter(item => item.data.ownerId === row.id && item.id !== ruleDraft?.id)
        return h('div', { className: 'sbs-section', key: `${row.id}-rules` },
          h('div', { className: 'sbs-section-head' },
            h('div', { className: 'sbs-section-title' }, `地点规则（${rows.length}）`),
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => setRuleDraft({ ...EMPTY_RULE, ownerId: row.id }) }, '新增规则')),
          ruleDraft && ruleDraft.ownerId === row.id ? h(RuleForm, { draft: ruleDraft, setDraft: setRuleDraft, onSubmit: saveRule, onCancel: () => setRuleDraft(null), busy, ownerName: row.data.name }) : null,
          subList(rows, item => h('div', { className: 'sbs-subitem', key: item.id },
            h('div', null, h('span', { className: 'sbs-card-title' }, item.data.title), `：${item.data.text}`),
            item.data.note ? h('div', { className: 'sbs-muted' }, `备注：${item.data.note}`) : null,
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editRule(item) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(item) }, '删除')))))
      }

      const relatedSection = row => {
        const relFacts = factsOfEntity(row.id)
        const relEvents = eventsOfEntity(row.id)
        return h('div', { className: 'sbs-section', key: `${row.id}-related` },
          h('div', { className: 'sbs-section-title' }, '相关事实与事件（只读引用）'),
          relFacts.length
            ? relFacts.map(fact => h('div', { className: 'sbs-subitem', key: `fact-${fact.id}` },
              h('div', null, `事实（${factLabel(fact)}）· ${fact.data.title}：${fact.data.text}`)))
            : h('div', { className: 'sbs-muted' }, '相关事实：暂无'),
          relEvents.length
            ? relEvents.map(event => h('div', { className: 'sbs-subitem', key: `event-${event.id}` },
              h('div', null, `事件 · ${event.data.title}：${event.data.text}`),
              h('div', { className: 'sbs-muted' }, `${event.data.occurredAt ? `时间：${event.data.occurredAt} · ` : ''}${event.data.placeId ? `地点：${entityName(event.data.placeId)} · ` : ''}参与：${participantText(event.data.participants) || '无'}${event.data.result ? ` · 结果：${event.data.result}` : ''}`)))
            : h('div', { className: 'sbs-muted' }, '相关事件：暂无'))
      }

      const wbActiveKey = wbActive.map(baseline => `${baseline.id}:${baseline.activeRev}`).join('|')
      // 当前基线的展示数据先叠加待保存修改，保存生成本版本前也能在列表和表单里看到修改后的内容。
      const wbDisplayActive = (() => {
        if (!wbActive.length || !wbEditOps.length) return wbActive
        const target = pendingWorldbookEditTarget()
        if (!target) return wbActive
        return wbActive.map(baseline => {
          if (baseline.id !== target.baselineId || baseline.activeRev !== target.rev) return baseline
          const applied = applyPendingWorldbookEdits(baseline.parsed, baseline.rules, wbEditOps)
          return { ...baseline, parsed: applied.parsed, rules: applied.rules }
        })
      })()
      // §59 记忆页再叠加本局覆盖/隐藏：已保存的 baselineOverride 记录在前，队列里的待保存覆盖/隐藏在后（后者优先，
      // 队列里的「还原基线」会遮住已保存的覆盖）。覆盖的显示覆盖后的内容，隐藏的不显示；世界书基线本身不变。
      const storedOverrideOps = []
      for (const item of committedActive) {
        if (item.kind !== 'baselineOverride') continue
        const data = item.data || {}
        if (!data.baselineId || !data.kind || !data.recordId) continue
        storedOverrideOps.push({
          op: data.action === 'delete' ? 'hide' : 'override',
          baselineId: data.baselineId, kind: data.kind, id: data.recordId, data: data.data || {},
        })
      }
      const restoredOverrideKeys = new Set(wbLocalOps.filter(op => op.op === 'restore-baseline')
        .map(op => `${op.baselineId}\u0000${op.kind}\u0000${op.id}`))
      const effectiveOverrides = [
        ...storedOverrideOps.filter(op => !restoredOverrideKeys.has(`${op.baselineId}\u0000${op.kind}\u0000${op.id}`)),
        ...wbLocalOps.filter(op => op.op === 'override' || op.op === 'hide'),
      ]
      const wbMergedActive = applyLocalOverridesToActive(wbDisplayActive, effectiveOverrides)
      const wbActiveEntities = wbMergedActive.flatMap(baseline => (Array.isArray(baseline.parsed?.entities) ? baseline.parsed.entities : []).map(item => ({ item, baseline })))
      const wbActiveFacts = wbMergedActive.flatMap(baseline => (Array.isArray(baseline.parsed?.facts) ? baseline.parsed.facts : []).map(item => ({ item, baseline })))
      const wbActiveEvents = wbMergedActive.flatMap(baseline => (Array.isArray(baseline.parsed?.events) ? baseline.parsed.events : []).map(item => ({ item, baseline })))
      const visibleEntities = activeEntities
      const renderEntity = row => {
          if (entityDraft?.id === row.id) {
            return h('div', { className: 'sbs-card', key: row.id },
              h(EntityForm, { draft: entityDraft, setDraft: setEntityDraft, onSubmit: saveEntity, onCancel: () => setEntityDraft(null), busy }))
          }
          const open = expandedId === row.id
          const types = entityTypesOf(row.data)
          return h('div', { className: 'sbs-card', key: row.id },
            h('div', { className: 'sbs-card-title' }, `${entityTypeLabel(row.data)} · ${row.data.name}`),
            h('div', { className: 'sbs-muted' }, `别名：${joinList(row.data.aliases) || '无'} · 来源：人工录入／场外设定${row.data.note ? ` · 备注：${row.data.note}` : ''}`),
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', onClick: () => openEntity(row.id) }, open ? '收起' : '展开'),
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editEntity(row) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除')),
            open ? h('div', { className: 'sbs-detail' },
              types.includes('person') ? profileSection(row) : null,
              types.includes('person') ? viewSection(row) : null,
              types.includes('person') ? itemSection(row) : null,
              types.includes('place') ? ruleSection(row) : null,
              relatedSection(row)) : null)
      }
      const entitySection = (type, label, rows) => {
        return h('div', { className: 'sbs-section', key: type },
          h('div', { className: 'sbs-section-title' }, `${label}（${rows.length}）`),
          h(PagedList, {
            items: rows,
            renderItem: entry => entry.kind === 'manual' ? renderEntity(entry.row) : renderWbEntity(entry),
            resetKey: `${gameId}:${type}:${wbActiveKey}:${memoryQuery('entities')}:${memoryKind('entities')}`,
            emptyText: wbActiveLoading ? '读取世界书内容中…' : (memoryQuery('entities') ? '没有匹配的实体。' : '暂无'),
          }))
      }

      const renderFact = row => {
        if (factDraft?.id === row.id) {
          return h('div', { className: 'sbs-card', key: row.id },
            h(FactForm, { draft: factDraft, setDraft: setFactDraft, entities: activeEntities, onSubmit: saveFact, onCancel: () => setFactDraft(null), busy }))
        }
        const category = factCategoryOf(row.data.category)
        const relation = category === 'relation'
        return h('div', { className: 'sbs-card', key: row.id },
          h('div', { className: 'sbs-card-title' }, `${FACT_LABEL[category]} · ${row.data.title}`),
          h('div', { className: 'sbs-text' }, row.data.text),
          relation
            ? h('div', { className: 'sbs-muted' }, `关系类型：${row.data.relationType || '—'} · 参与：${participantText(row.data.participants) || '—'} · 来源：人工录入／场外设定${row.data.note ? ` · 备注：${row.data.note}` : ''}`)
            : h('div', { className: 'sbs-muted' }, `${Array.isArray(row.data.entityRefs) && row.data.entityRefs.length ? `关联实体：${row.data.entityRefs.map(entityName).join('、')}` : '未关联实体（只保存，不自动召回）'}${Array.isArray(row.data.participants) && row.data.participants.length ? ` · 参与：${participantText(row.data.participants)}` : ''} · 来源：人工录入／场外设定${row.data.validFrom || row.data.validTo ? ` · 有效：${row.data.validFrom || '—'}～${row.data.validTo || '—'}` : ''}${row.data.note ? ` · 备注：${row.data.note}` : ''}`),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editFact(row) }, '编辑'),
            h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除')))
      }
      const renderEvent = row => {
        if (eventDraft?.id === row.id) {
          return h('div', { className: 'sbs-card', key: row.id },
            h(EventForm, { draft: eventDraft, setDraft: setEventDraft, entities: activeEntities, places, onSubmit: saveEvent, onCancel: () => setEventDraft(null), busy }))
        }
        return h('div', { className: 'sbs-card', key: row.id },
          h('div', { className: 'sbs-card-title' }, `事件 · ${row.data.title}`),
          h('div', { className: 'sbs-text' }, row.data.text),
          h('div', { className: 'sbs-muted' }, `${row.data.occurredAt ? `时间：${row.data.occurredAt} · ` : ''}${row.data.placeId ? `地点：${entityName(row.data.placeId)} · ` : ''}参与：${participantText(row.data.participants) || '无'}${row.data.result ? ` · 结果：${row.data.result}` : ''}${row.data.note ? ` · 备注：${row.data.note}` : ''} · 来源：人工录入／场外设定`),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editEvent(row) }, '编辑'),
            h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除')))
      }
      const buildFactList = () => {
        const query = factFilter.trim().toLowerCase()
        const matches = values => !query || values.some(value => String(value ?? '').toLowerCase().includes(query))
        const factKind = category => factCategoryOf(category) === 'relation' ? 'relation' : 'fact'
        const entries = []
        for (const row of facts) {
          const category = factCategoryOf(row.data?.category)
          if (category === 'profile') continue
          if (!matches([
            row.data?.title, row.data?.text, row.data?.note, row.data?.relationType,
            participantText(row.data?.participants),
            ...(Array.isArray(row.data?.entityRefs) ? row.data.entityRefs.map(entityName) : []),
            joinList(row.sources),
          ])) continue
          entries.push({ kind: factKind(category), type: 'manual-fact', row })
        }
        for (const entry of wbActiveFacts) {
          const category = factCategoryOf(entry.item?.category)
          if (category === 'profile') continue
          const item = entry.item || {}
          if (!matches([
            item.title, item.text, item.note, item.relationType,
            wbParticipantText(item.participants), wbListText(item.entityRefs), wbListText(item.sources),
            item.uncertain ? '存疑' : '',
          ])) continue
          entries.push({ kind: factKind(category), type: 'wb-fact', ...entry })
        }
        for (const row of events) {
          if (!matches([
            row.data?.title, row.data?.text, row.data?.occurredAt, row.data?.placeId ? entityName(row.data.placeId) : '',
            participantText(row.data?.participants), row.data?.result, row.data?.note,
          ])) continue
          entries.push({ kind: 'event', type: 'manual-event', row })
        }
        for (const entry of wbActiveEvents) {
          const item = entry.item || {}
          if (!matches([
            item.title, item.text, item.occurredAt, item.placeRef, wbParticipantText(item.participants),
            item.result, item.note, wbListText(item.sources), item.uncertain ? '存疑' : '',
          ])) continue
          entries.push({ kind: 'event', type: 'wb-event', ...entry })
        }
        const ordered = [
          ...entries.filter(entry => entry.kind === 'fact'),
          ...entries.filter(entry => entry.kind === 'relation'),
          ...entries.filter(entry => entry.kind === 'event'),
        ]
        const counts = {
          all: ordered.length,
          fact: ordered.filter(entry => entry.kind === 'fact').length,
          relation: ordered.filter(entry => entry.kind === 'relation').length,
          event: ordered.filter(entry => entry.kind === 'event').length,
        }
        const visible = factKindFilter === 'all' ? ordered : ordered.filter(entry => entry.kind === factKindFilter)
        return { visible, counts }
      }

      const historyEntries = Object.entries(records)
        .filter(([, record]) => record && typeof record === 'object')
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      const operations = Array.isArray(store?.manual?.operations)
        ? store.manual.operations.filter(item => item && typeof item === 'object').slice().reverse()
        : []
      const historyTitle = version => {
        if (!version) return ''
        const data = version.data || {}
        if (version.kind === 'entity') return data.name || '（无名）'
        if (version.kind === 'fact') return data.title || '（无标题）'
        if (version.kind === 'event') return data.title || '（无标题）'
        if (version.kind === 'profileVariable') return `${entityName(data.ownerId || data.entityId)}（${data.category || ''}）`
        if (version.kind === 'roleView') return `${entityName(data.ownerId)} · ${data.about || ''}`
        if (version.kind === 'placeRule') return `${entityName(data.ownerId)} · ${data.title || ''}`
        if (version.kind === 'item') return `${entityName(data.ownerId)} · ${data.name || ''}`
        return ''
      }
      const versionPreview = version => {
        if (!version) return ''
        const data = version.data || {}
        if (version.kind === 'entity') return `${entityTypeLabel(data)} · ${data.name || ''}`
        if (version.kind === 'fact') return `${data.title || ''}：${data.text || ''}${data.category === 'relation' ? `（关系：${data.relationType || ''}）` : ''}`
        if (version.kind === 'event') return `${data.title || ''}：${data.text || ''}`
        if (version.kind === 'profileVariable') return `${data.category || ''}：${data.text || ''}`
        if (version.kind === 'roleView') return `${data.about || ''}${data.awareness ? ` · 知晓：${data.awareness}` : ''}${data.attitude ? ` · 态度：${data.attitude}` : ''}`
        if (version.kind === 'placeRule') return `${data.title || ''}：${data.text || ''}`
        if (version.kind === 'item') return `${data.name || ''}${data.quantity ? ` × ${data.quantity}` : ''}`
        return ''
      }
      const historyList = historyEntries.length
        ? historyEntries.map(([id, record]) => {
          const versions = allVersions(record).slice().reverse()
          const latest = versions[0]
          return h('div', { className: 'sbs-card', key: id },
            h('div', { className: 'sbs-card-title' }, `${kindLabel(record.kind)} · ${historyTitle(latest)}`, h('span', { className: 'sbs-badge' }, record.activeRev == null ? '已删除' : '使用中')),
            h('div', { className: 'sbs-muted' }, `记录 ${id} · 共 ${versions.length} 个版本`),
            versions.map(version => h('div', { className: 'sbs-version', key: version.rev },
              h('div', { className: 'sbs-muted' }, `v${version.rev} · ${kindLabel(version.kind)} · ${formatLocalDateTime(version.createdAt)}${record.activeRev === version.rev ? ' · 当前版本' : ''}`),
              h('div', { className: 'sbs-text' }, versionPreview(version)),
              record.activeRev === version.rev || version.kind !== record.kind
                ? null
                : h('div', { className: 'sbs-actions' }, h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => restore(id, version.rev, record.activeRev) }, '恢复此版本')))))
        })
        : h('div', { className: 'sbs-empty' }, '没有历史记录。')

      const wbCounts = wbPreview?.report?.counts || {}
      const wbSourceIndex = wbPreview?.sourceIndex || null
      const wbSourceRows = Array.isArray(wbSourceIndex?.rows) ? wbSourceIndex.rows : []
      const wbSourceTotals = wbSourceIndex?.totals || {}
      const wbSourceItemsFor = ref => {
        const parsed = wbPreview?.parsed || {}
        const items = []
        for (const [group, label] of WB_CANDIDATE_GROUPS) {
          if (group === 'entryClassifications') continue
          for (const item of Array.isArray(parsed[group]) ? parsed[group] : []) {
            if (!Array.isArray(item.sources) || !item.sources.includes(ref)) continue
            items.push(`${label} · ${candidateBrief(group, item)}`)
          }
        }
        for (const rule of Array.isArray(wbPreview?.rules) ? wbPreview.rules : []) {
          if (Array.isArray(rule.sources) && rule.sources.includes(ref)) {
            items.push(`规则与机制 · ${rule.title || rule.id || '（无标题）'}`)
          }
        }
        return items
      }
      const wbDirectKeys = new Set((wbDirect?.books || []).map(book => book.sourceKey))
      const wbOtherBooks = (wbCatalog?.worldbooks || []).filter(row => !wbDirectKeys.has(row.sourceKey))
      const renderCandidateList = (group, label) => {
        const items = Array.isArray(wbPreview?.parsed?.[group]) ? wbPreview.parsed[group] : []
        return h('details', { className: 'sbs-card sbs-details', key: group },
          h('summary', { className: 'sbs-card-title' }, `${label}（${items.length}）`),
          group === 'entryClassifications'
            ? h('div', { className: 'sbs-muted' }, '分类可选：设定、规则与机制、结构标记、混合。规则与机制条目会整条保留为规则；改为规则与机制或结构标记后，导入时会去掉只来自该条目的设定候选；改回设定后，可用补解析重新生成候选。')
            : null,
          h(PagedList, {
            items,
            resetKey: wbDraft?.draftId || '',
            emptyText: '暂无',
            renderItem: (item, index) => {
              const editing = wbEditing && wbEditing.group === group && wbEditing.index === index
              return h('details', { className: 'sbs-entry', key: `${group}-${index}`, open: editing ? true : undefined },
                h('summary', null, `${candidateBrief(group, item)} · 来源 ${Array.isArray(item.sources) ? item.sources.length : 0} 条${item.uncertain ? ' · 不确定' : ''}`),
                h('div', { className: 'sbs-entry-body' },
                  editing
                    ? h(React.Fragment, null,
                    h('textarea', {
                      className: 'sbs-textarea',
                      rows: 8,
                      value: wbEditing.text,
                      onChange: event => setWbEditing(prev => prev ? { ...prev, text: event.target.value } : prev),
                    }),
                    h('div', { className: 'sbs-actions' },
                      h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: saveEditCandidate }, '保存'),
                      h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => setWbEditing(null) }, '取消')))
                    : h(React.Fragment, null,
                    group === 'conditionGroups'
                      ? renderConditionGroupContent(item)
                      : h('div', { className: 'sbs-text' }, candidateSummary(group, item)),
                    item.uncertain ? h('div', { className: 'sbs-muted' }, '不确定') : null,
                    h('div', { className: 'sbs-muted' }, `证据状态：${WB_EVIDENCE_STATUS_LABEL[item.evidenceStatus] || (Array.isArray(item.evidence) && item.evidence.length ? '已提供引文' : '未提供引文')}`),
                    Array.isArray(item.evidence) && item.evidence.length
                      ? h('div', { className: 'sbs-muted' }, `引文：${item.evidence.map(entry => `${entry.source}「${entry.quote}」${entry.verified ? '已核验' : '未核验'}`).join('；')}`)
                      : null,
                    h('div', { className: 'sbs-actions' },
                      h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => startEditCandidate(group, index) }, '编辑'),
                      h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => deleteCandidate(group, index) }, '删除')))))
            },
          }))
      }

      const TAB_GROUPS = [
        {
          id: 'memory', label: '记忆',
          leaves: [['entities', '实体'], ['facts', '事实'], ['worldbookRules', '规则与机制'], ['worldbookSettings', '条件与分支']],
        },
        { id: 'worldbook', label: '世界书', leaves: [['worldbook', '导入与版本'], ['baselineEdit', '基线编辑']] },
        { id: 'transfer', label: '导入与备份', leaves: [['transfer', '导入与备份']] },
        {
          id: 'archive', label: '历史与日志',
          leaves: [['history', '人工记录版本'], ['operations', '操作历史'], ['logEvents', '操作事件'], ['logs', '运行日志'], ['recalls', '召回审计']],
        },
      ]
      const currentGroup = TAB_GROUPS.find(group => group.leaves.some(([leafId]) => leafId === tab)) || TAB_GROUPS[0]
      const switchGroup = groupId => {
        const group = TAB_GROUPS.find(item => item.id === groupId)
        if (!group || group.leaves.some(([leafId]) => leafId === tab)) return
        setTab(group.leaves[0][0])
      }

      const logEntries = Array.isArray(logs?.logs) ? logs.logs : []
      const visibleLogs = logLevel === 'all' ? logEntries : logEntries.filter(item => item.level === logLevel)
      const wbDiffTotals = wbDiff
        ? Object.values(wbDiff.counts || {}).reduce((sum, item) => ({
          added: sum.added + (item?.added || 0),
          modified: sum.modified + (item?.modified || 0),
          removed: sum.removed + (item?.removed || 0),
        }), { added: 0, modified: 0, removed: 0 })
        : { added: 0, modified: 0, removed: 0 }
      const wbActiveRoleViews = wbMergedActive.flatMap(baseline => (Array.isArray(baseline.parsed?.roleViews) ? baseline.parsed.roleViews : []).map(item => ({ item, baseline })))
      const wbRoleViewsByOwner = new Map()
      for (const entry of wbActiveRoleViews) {
        const owner = entry.item?.ownerRef
        if (!owner) continue
        if (!wbRoleViewsByOwner.has(owner)) wbRoleViewsByOwner.set(owner, [])
        wbRoleViewsByOwner.get(owner).push(entry)
      }
      const wbProfileByOwner = new Map()
      const wbExperienceByOwner = new Map()
      for (const entry of wbActiveFacts) {
        const category = factCategoryOf(entry.item?.category)
        if (category !== 'profile' && category !== 'fact') continue
        for (const ref of Array.isArray(entry.item?.entityRefs) ? entry.item.entityRefs : []) {
          if (!String(ref).startsWith('person:')) continue
          const target = category === 'profile' ? wbProfileByOwner : wbExperienceByOwner
          if (!target.has(ref)) target.set(ref, [])
          target.get(ref).push(entry)
        }
      }
      const wbActiveLatent = wbMergedActive.flatMap(baseline => (Array.isArray(baseline.parsed?.latentSettings) ? baseline.parsed.latentSettings : []).map(item => ({ item, baseline })))
      const wbActivePreset = wbMergedActive.flatMap(baseline => (Array.isArray(baseline.parsed?.presetNodes) ? baseline.parsed.presetNodes : []).map(item => ({ item, baseline })))
      const wbActiveConditionGroups = wbMergedActive.flatMap(baseline => (Array.isArray(baseline.parsed?.conditionGroups) ? baseline.parsed.conditionGroups : []).map(item => ({ item, baseline })))
      const wbConditionCasesByEntity = new Map()
      for (const entry of wbActiveConditionGroups) {
        for (const branch of Array.isArray(entry.item?.cases) ? entry.item.cases : []) {
          for (const ref of Array.isArray(branch.entityRefs) ? branch.entityRefs : []) {
            if (!wbConditionCasesByEntity.has(ref)) wbConditionCasesByEntity.set(ref, [])
            wbConditionCasesByEntity.get(ref).push({ baseline: entry.baseline, group: entry.item, case: branch })
          }
        }
      }
      const wbActiveRules = wbMergedActive.flatMap(baseline => (Array.isArray(baseline.rules) ? baseline.rules : []).map(rule => ({ rule, baseline })))
      const wbListText = value => (Array.isArray(value) && value.length ? value.join('、') : '—')
      const wbParticipantText = participants => (Array.isArray(participants) ? participants : [])
        .map(participant => `${participant.entityRef || '—'}${participant.role ? `（${participant.role}）` : ''}`).join('、') || '—'
      // 来源条目编号（entry:*）属于内部标识，不向用户展示；仅保留需要提醒的存疑状态。
      const wbSourceText = item => (item?.uncertain ? '存疑' : '')
      const wbSourceLine = item => {
        const text = wbSourceText(item)
        return text ? h('div', { className: 'sbs-muted' }, text) : null
      }
      const jumpToFact = title => {
        if (!title) return
        setFactFilter(String(title))
        setFactKindFilter('all')
        setTab('facts')
      }
      const renderWbRefBlocks = (refs, parsed) => {
        const list = Array.isArray(refs) ? refs : []
        if (!list.length) return null
        const labels = wbRefTexts(parsed, list)
        return h('div', { className: 'sbs-subitem' },
          labels.length ? h('div', { className: 'sbs-muted' }, `引用：${labels.join('；')}`) : null,
          list.map((ref, index) => {
            const target = resolveClientRef(parsed, ref)
            if (!target.exists) {
              return h('div', { className: 'sbs-warning', key: `ref-missing-${index}` }, `引用目标不存在：${target.title}`)
            }
            if (target.group && target.branch) {
              const basic = wbCaseBasicInfo(target.branch.text || '')
              return h('div', { className: 'sbs-subitem', key: `ref-case-${index}` },
                h('div', { className: 'sbs-muted' }, `来源条件组：${target.group.title || '条件组'} · ${wbCaseLabel(target.group, target.branch, index)} · 条件：${conditionGuardText(target.branch.conditions)}`),
                h('div', { className: 'sbs-text' }, basic || '（分支正文为空）'),
                h('div', { className: 'sbs-muted' }, '条件分支原文，未求值；条件满足时才生效，修改条件组后此处自动跟随。'),
                h('details', { className: 'sbs-details' },
                  h('summary', null, '展开整段分支原文'),
                  h('div', { className: 'sbs-text' }, target.branch.text || '（分支正文为空）')))
            }
            if (target.group) {
              const branches = Array.isArray(target.group.cases) ? target.group.cases : []
              return h('div', { className: 'sbs-muted', key: `ref-group-${index}` },
                `条件组：${target.group.title || target.group.id} · ${branches.length} 个分支 · 未求值`)
            }
            return null
          }))
      }
      const renderWbEntity = ({ item, baseline }) => {
        const isPerson = entityTypesOf(item).includes('person')
        const roleViews = isPerson ? (wbRoleViewsByOwner.get(item.key) || []) : []
        const conditionCases = wbConditionCasesByEntity.get(item.key) || []
        const profileFacts = isPerson ? (wbProfileByOwner.get(item.key) || []) : []
        const experienceFacts = isPerson
          ? (wbExperienceByOwner.get(item.key) || []).filter(entry => {
            const name = String(item.name || '')
            return name && String(entry.item?.title || '').includes(name)
          })
          : []
        const inlineEditor = renderLocalOverrideEditor('entity', item, baseline)
        if (inlineEditor) {
          return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.key}`, open: true },
            h('summary', null, `${entityTypeLabel(item)} · ${item.name || '（无名）'}`),
            h('div', { className: 'sbs-entry-body' }, inlineEditor))
        }
        return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.key}` },
          h('summary', null, `${entityTypeLabel(item)} · ${item.name || '（无名）'}`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(baseline, 'entity', item) }, '编辑')),
            renderLocalOverrideBadge(baseline, 'entity', item),
            Array.isArray(item.aliases) && item.aliases.length
              ? h('div', { className: 'sbs-muted' }, `别名：${item.aliases.join('、')}`)
              : null,
            item.note ? h('div', { className: 'sbs-text' }, item.note) : null,
            isPerson
              ? h('div', { className: 'sbs-section' },
                h('div', { className: 'sbs-section-head' },
                  h('div', { className: 'sbs-section-title' }, `人物档案（${profileFacts.length}）`)),
                h('div', { className: 'sbs-muted' }, '世界书实体的档案由导入与检查修复维护；本页可编辑或隐藏某条档案，记为本局覆盖。'),
                profileFacts.length ? profileFacts.map((entry, index) => {
                  const inline = renderLocalOverrideEditor('fact', entry.item, entry.baseline)
                  return h('div', { className: 'sbs-subitem', key: `profile-${entry.baseline.id}:${entry.item.id || index}` },
                    inline || h(React.Fragment, null,
                      h('div', null, entry.item.title || '（无标题）'),
                      entry.item.text ? h('div', { className: 'sbs-text' }, entry.item.text) : null,
                      renderWbRefBlocks(entry.item.refs, entry.baseline.parsed),
                      wbSourceLine(entry.item),
                      renderLocalOverrideBadge(entry.baseline, 'fact', entry.item),
                      h('div', { className: 'sbs-actions' },
                        h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(entry.baseline, 'fact', entry.item) }, '编辑'))))
                }) : h('div', { className: 'sbs-muted' }, '暂无人物档案'))
              : null,
            experienceFacts.length
              ? h('div', { className: 'sbs-section' },
                h('div', { className: 'sbs-muted' }, `人物经历（指向事实，${experienceFacts.length}）`),
                experienceFacts.map((entry, index) => {
                  const inline = renderLocalOverrideEditor('fact', entry.item, entry.baseline)
                  return h('div', { className: 'sbs-subitem', key: `experience-${entry.baseline.id}:${entry.item.id || index}` },
                    inline || h(React.Fragment, null,
                      h('div', null, `${entry.item.title || '（无标题）'} · ${entry.item.id || '—'}`),
                      wbSourceLine(entry.item),
                      renderLocalOverrideBadge(entry.baseline, 'fact', entry.item),
                      h('div', { className: 'sbs-actions' },
                        h('button', { type: 'button', className: 'sbs-btn', onClick: () => jumpToFact(entry.item.title) }, '查看事实'),
                        h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(entry.baseline, 'fact', entry.item) }, '编辑'))))
                }))
              : null,
            isPerson
              ? h('div', { className: 'sbs-section' },
                h('div', { className: 'sbs-section-head' },
                  h('div', { className: 'sbs-section-title' }, `角色视角（${roleViews.length}）`)),
                roleViews.length ? roleViews.map((entry, index) => {
                  const inline = renderLocalOverrideEditor('roleView', entry.item, entry.baseline)
                  return h('div', { className: 'sbs-subitem', key: `${entry.baseline.id}:${entry.item.id || index}` },
                    inline || h(React.Fragment, null,
                      h('div', null, `${entry.item.awareness || '知道'}「${entry.item.about || '—'}」${entry.item.targetKind ? ` · ${entry.item.targetKind} ${entry.item.targetId || '—'}` : ' · 未匹配共享命题'}`),
                      wbSourceLine(entry.item),
                      renderLocalOverrideBadge(entry.baseline, 'roleView', entry.item),
                      h('div', { className: 'sbs-actions' },
                        h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(entry.baseline, 'roleView', entry.item) }, '编辑'))))
                }) : h('div', { className: 'sbs-muted' }, '暂无角色视角'))
              : null,
            conditionCases.length
              ? h('div', { className: 'sbs-section' },
                h('div', { className: 'sbs-muted' }, `条件分支引用（${conditionCases.length}）`),
                conditionCases.map((entry, index) => {
                  const inline = renderLocalOverrideEditor('conditionGroup', entry.group, entry.baseline)
                  const referencedByProfile = profileFacts.some(profileEntry =>
                    (Array.isArray(profileEntry.item?.refs) ? profileEntry.item.refs : []).some(ref =>
                      ref?.kind === 'conditionCase' && ref.groupId === entry.group.id && ref.caseId === entry.case.id))
                  return h('div', { className: 'sbs-subitem', key: `condition-${entry.baseline.id}:${entry.group.id}:${index}` },
                    inline || h(React.Fragment, null,
                      h('div', null, `${entry.group.title || '条件组'} · ${wbCaseLabel(entry.group, entry.case, index)}${referencedByProfile ? ' · 已被人物档案引用' : ''}`),
                      h('div', { className: 'sbs-muted' }, `${conditionGuardText(entry.case.conditions)} · 《${entry.baseline.name}》`),
                      entry.case.text ? h('div', { className: 'sbs-text' }, entry.case.text) : null,
                      renderLocalOverrideBadge(entry.baseline, 'conditionGroup', entry.group),
                      h('div', { className: 'sbs-actions' },
                        h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(entry.baseline, 'conditionGroup', entry.group) }, '编辑条件组'))))
                }))
              : null,
            wbSourceLine(item)))
      }
      const renderWbFact = ({ item, baseline }) => {
        const category = factCategoryOf(item.category)
        const inlineEditor = renderLocalOverrideEditor('fact', item, baseline)
        if (inlineEditor) {
          return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}`, open: true },
            h('summary', null, `${FACT_LABEL[category]} · ${item.title || '（无标题）'}`),
            h('div', { className: 'sbs-entry-body' }, inlineEditor))
        }
        return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}` },
          h('summary', null, `${FACT_LABEL[category]} · ${item.title || '（无标题）'}${localOverrideOf(baseline.id, 'fact', item.id)?.op === 'override' ? ' · 本局覆盖' : ''}`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(baseline, 'fact', item) }, '编辑')),
            item.text ? h('div', { className: 'sbs-text' }, item.text) : null,
            renderWbRefBlocks(item.refs, baseline.parsed),
            category === 'relation'
              ? h('div', { className: 'sbs-muted' }, `关系类型：${item.relationType || '—'} · 参与：${wbParticipantText(item.participants)}`)
              : h('div', { className: 'sbs-muted' }, `关联实体：${wbListText(item.entityRefs)}${Array.isArray(item.participants) && item.participants.length ? ` · 参与：${wbParticipantText(item.participants)}` : ''}`),
            wbSourceLine(item),
            renderLocalOverrideBadge(baseline, 'fact', item)))
      }
      const renderWbEvent = ({ item, baseline }) => {
        const inlineEditor = renderLocalOverrideEditor('event', item, baseline)
        if (inlineEditor) {
          return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}`, open: true },
            h('summary', null, `事件 · ${item.title || '（无标题）'}`),
            h('div', { className: 'sbs-entry-body' }, inlineEditor))
        }
        return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}` },
          h('summary', null, `事件 · ${item.title || '（无标题）'}${localOverrideOf(baseline.id, 'event', item.id)?.op === 'override' ? ' · 本局覆盖' : ''}`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(baseline, 'event', item) }, '编辑')),
            h('div', { className: 'sbs-text' }, item.text || ''),
            h('div', { className: 'sbs-muted' }, `${item.occurredAt ? `时间：${item.occurredAt} · ` : ''}${item.placeRef ? `地点：${item.placeRef} · ` : ''}参与：${wbParticipantText(item.participants)}${item.result ? ` · 结果：${item.result}` : ''}`),
            wbSourceLine(item),
            renderLocalOverrideBadge(baseline, 'event', item)))
      }
      const renderWbLatent = ({ item, baseline }) => {
        const inlineEditor = renderLocalOverrideEditor('latentSetting', item, baseline)
        if (inlineEditor) {
          return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}`, open: true },
            h('summary', null, `条件设定 · ${item.title || '（无标题）'}`),
            h('div', { className: 'sbs-entry-body' }, inlineEditor))
        }
        return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}` },
          h('summary', null, `条件设定 · ${item.title || '（无标题）'}${localOverrideOf(baseline.id, 'latentSetting', item.id)?.op === 'override' ? ' · 本局覆盖' : ''}`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(baseline, 'latentSetting', item) }, '编辑')),
            h('div', { className: 'sbs-text' }, item.text || ''),
            h('div', { className: 'sbs-muted' }, `条件：${item.condition || '—'} · 关联实体：${wbListText(item.entityRefs)}`),
            wbSourceLine(item),
            renderLocalOverrideBadge(baseline, 'latentSetting', item)))
      }
      const renderWbPreset = ({ item, baseline }) => {
        const inlineEditor = renderLocalOverrideEditor('presetNode', item, baseline)
        if (inlineEditor) {
          return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}`, open: true },
            h('summary', null, `预设节点 · ${item.title || '（无标题）'}`),
            h('div', { className: 'sbs-entry-body' }, inlineEditor))
        }
        return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}` },
          h('summary', null, `预设节点 · ${item.title || '（无标题）'}${localOverrideOf(baseline.id, 'presetNode', item.id)?.op === 'override' ? ' · 本局覆盖' : ''}`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(baseline, 'presetNode', item) }, '编辑')),
            h('div', { className: 'sbs-text' }, item.text || ''),
            h('div', { className: 'sbs-muted' }, `时间锚点：${item.timeAnchor || '—'} · 触发：${item.trigger || '—'} · 分支：${item.branch || '—'} · 依赖：${wbListText(item.dependsOn)}`),
            wbSourceLine(item),
            renderLocalOverrideBadge(baseline, 'presetNode', item)))
      }
      const renderWbConditionGroup = ({ item, baseline }) => {
        const inlineEditor = renderLocalOverrideEditor('conditionGroup', item, baseline)
        if (inlineEditor) {
          return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}`, open: true },
            h('summary', null, `条件变体组 · ${item.title || '（无标题）'}`),
            h('div', { className: 'sbs-entry-body' }, inlineEditor))
        }
        const overridden = localOverrideOf(baseline.id, 'conditionGroup', item.id)?.op === 'override'
        return h('details', { className: 'sbs-entry', key: `${baseline.id}:${item.id}` },
          h('summary', null, `条件变体组 · ${item.title || '（无标题）'} · ${Array.isArray(item.cases) ? item.cases.length : 0} 分支${item.uncertain ? ' · 不确定' : ''}${overridden ? ' · 本局覆盖' : ''}`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(baseline, 'conditionGroup', item) }, '编辑标题与分支正文（本局覆盖）')),
            renderConditionGroupContent(item),
            Array.isArray(item.refs) && item.refs.length
              ? h('div', { className: 'sbs-muted' }, `引用其他记录：${wbRefTexts(baseline.parsed, item.refs).join('；')}`)
              : null,
            (() => {
              const referencedBy = wbRefBacklinks(baseline.parsed, item)
              return referencedBy.length ? h('div', { className: 'sbs-muted' }, `被引用：${referencedBy.join('；')}`) : null
            })(),
            wbSourceLine(item),
            renderLocalOverrideBadge(baseline, 'conditionGroup', item)))
      }
      const renderWbRule = ({ rule, baseline }) => {
        const inlineEditor = renderLocalOverrideEditor('rule', rule, baseline)
        if (inlineEditor) {
          return h('details', { className: 'sbs-entry', key: `${baseline.id}:${rule.id}`, open: true },
            h('summary', null, `${rule.kind === 'runtime' ? '运行规则' : '整条规则'} · ${rule.title || rule.id}`),
            h('div', { className: 'sbs-entry-body' }, inlineEditor))
        }
        const overridden = localOverrideOf(baseline.id, 'rule', rule.id)?.op === 'override'
        return h('details', { className: 'sbs-entry', key: `${baseline.id}:${rule.id}` },
          h('summary', null, `${rule.kind === 'runtime' ? '运行规则' : '整条规则'} · ${rule.title || rule.id} · ${String(rule.text || '').length} 字${rule.trigger ? ` · 触发：${rule.trigger}` : ''}${overridden ? ' · 本局覆盖' : ''}`),
          h('div', { className: 'sbs-entry-body' },
            rule.text ? h('pre', { className: 'sbs-pre' }, rule.text) : null,
            wbSourceLine(rule),
            renderLocalOverrideBadge(baseline, 'rule', rule),
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalOverrideEditor(baseline, 'rule', rule) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => injectWorldbookRule(rule, baseline) }, '注入下一轮'))))
      }
      // §59 本局四类（规则与机制、条件设定、预设节点、条件变体组）在记忆页的展示与编辑，新增/修改同样先进待保存修改。
      const renderLocalInlineEditor = row => {
        const editor = wbLocalEditor
        if (!editor || editor.scope !== 'local' || editor.kind !== row.kind || editor.id !== row.id) return null
        return h('details', { className: 'sbs-entry', key: `local-edit:${row.id}`, open: true },
          h('summary', null, `编辑${localKindName(row.kind)}（待保存修改）`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-muted' }, '修改先进入待保存修改，确认保存后写入本局记录。'),
            renderLocalEditorForm(editor)))
      }
      const renderLocalStoryRule = row => {
        const editing = renderLocalInlineEditor(row)
        if (editing) return editing
        const data = row.data || {}
        return h('details', { className: 'sbs-entry', key: `local:${row.id}` },
          h('summary', null, `${data.kind === 'runtime' ? '运行规则' : '整条规则'} · ${data.title || row.id} · ${String(data.text || '').length} 字${data.trigger ? ` · 触发：${data.trigger}` : ''} · 本局记录`),
          h('div', { className: 'sbs-entry-body' },
            data.text ? h('pre', { className: 'sbs-pre' }, data.text) : null,
            data.note ? h('div', { className: 'sbs-muted' }, `备注：${data.note}`) : null,
            h('div', { className: 'sbs-muted' }, `来源：本局记录${row.temp ? '（待保存新增）' : ''}`),
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalRecordEditor(row) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除'))))
      }
      const renderLocalLatent = row => {
        const editing = renderLocalInlineEditor(row)
        if (editing) return editing
        const data = row.data || {}
        return h('details', { className: 'sbs-entry', key: `local:${row.id}` },
          h('summary', null, `条件设定 · ${data.title || row.id} · 本局记录`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-text' }, data.text || ''),
            h('div', { className: 'sbs-muted' }, `条件：${data.condition || '—'} · 关联实体：${wbListText(data.entityRefs)}${data.note ? ` · 备注：${data.note}` : ''}`),
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalRecordEditor(row) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除'))))
      }
      const renderLocalPreset = row => {
        const editing = renderLocalInlineEditor(row)
        if (editing) return editing
        const data = row.data || {}
        return h('details', { className: 'sbs-entry', key: `local:${row.id}` },
          h('summary', null, `预设节点 · ${data.title || row.id} · 本局记录`),
          h('div', { className: 'sbs-entry-body' },
            h('div', { className: 'sbs-text' }, data.text || ''),
            h('div', { className: 'sbs-muted' }, `时间锚点：${data.timeAnchor || '—'} · 触发：${data.trigger || '—'} · 分支：${data.branch || '—'} · 依赖：${wbListText(data.dependsOn)}${data.note ? ` · 备注：${data.note}` : ''}`),
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalRecordEditor(row) }, '编辑'),
              h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除'))))
      }
      const renderLocalConditionGroup = row => {
        const editing = renderLocalInlineEditor(row)
        if (editing) return editing
        const data = row.data || {}
        const cases = Array.isArray(data.cases) ? data.cases : []
        return h('details', { className: 'sbs-entry', key: `local:${row.id}` },
          h('summary', null, `条件变体组 · ${data.title || row.id} · ${cases.length} 分支${data.uncertain ? ' · 不确定' : ''} · 本局记录`),
          h('div', { className: 'sbs-entry-body' },
            cases.length
              ? cases.map((branch, index) => h('div', { className: 'sbs-subitem', key: `local-case-${branch.id || index}` },
                h('div', { className: 'sbs-muted' }, `分支 ${index + 1} · 条件：${conditionGuardText(branch.conditions)}`),
                h('div', { className: 'sbs-text' }, branch.text || '（分支正文为空）')))
              : h('div', { className: 'sbs-muted' }, '暂无分支'),
            h('div', { className: 'sbs-muted' }, '条件变体组只能修改标题、存疑标记、分支正文与引用，不能新增或删除。'),
            h('div', { className: 'sbs-actions' },
              h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openLocalRecordEditor(row) }, '编辑标题与分支正文'))))
      }
      const renderWorldbookSection = (title, items, renderItem, emptyText) => h('div', { className: 'sbs-card' },
        h('div', { className: 'sbs-card-title' }, `${title}（${items.length}）`),
        wbActiveLoading
          ? h('div', { className: 'sbs-empty' }, '读取世界书内容中…')
          : h(PagedList, {
            items,
            renderItem,
            resetKey: `${wbActiveKey}:${memoryQuery(tab)}:${memoryKind(tab)}`,
            emptyText: wbActive.length || items.length
              ? (memoryQuery(tab) ? '没有匹配的记录。' : (emptyText || '暂无'))
              : '还没有已确认导入的世界书。',
          }))
      // 记忆页四个子页签共用一套 UI：搜索框 + 「全部／按类别」筛选按钮（按钮上的数量是搜索后结果数）。
      const renderMemoryFilterBar = (tabId, counts) => h('div', { className: 'sbs-panel' },
        h('div', { className: 'sbs-toolbar' },
          h('input', {
            className: 'sbs-input',
            type: 'search',
            placeholder: MEMORY_TAB_SEARCH[tabId],
            value: memorySearch[tabId] || '',
            onChange: event => setMemorySearchFor(tabId)(event.target.value),
          }),
          memorySearch[tabId] ? h('button', { type: 'button', className: 'sbs-btn', onClick: () => setMemorySearchFor(tabId)('') }, '清除搜索') : null),
        h('div', { className: 'sbs-toolbar' },
          (MEMORY_TAB_FILTERS[tabId] || []).map(([value, label]) => h('button', {
            key: value,
            type: 'button',
            className: `sbs-btn${memoryKind(tabId) === value ? ' sbs-btn-primary' : ''}`,
            onClick: () => setMemoryKindFor(tabId)(value),
          }, `${label}（${counts[value] ?? 0}）`))))
      const entityEntries = [
        ...visibleEntities.map(row => ({
          kind: 'manual', row, types: entityTypesOf(row.data),
          text: [row.data?.name, joinList(row.data?.aliases), row.data?.note, entityTypeLabel(row.data)],
        })),
        ...wbActiveEntities.map(entry => ({
          kind: 'worldbook', ...entry, types: entityTypesOf(entry.item),
          text: [entry.item?.name, Array.isArray(entry.item?.aliases) ? entry.item.aliases.join('、') : '', entry.item?.note, entityTypeLabel(entry.item)],
        })),
      ]
      const entityMatched = entityEntries.filter(entry => memoryMatch('entities', entry.text))
      const entityCounts = { all: entityMatched.length }
      for (const [type] of ENTITY_TYPES) entityCounts[type] = entityMatched.filter(entry => entry.types.includes(type)).length
      const entitySections = ENTITY_TYPES
        .filter(([type]) => memoryKind('entities') === 'all' || memoryKind('entities') === type)
        .map(([type, label]) => entitySection(type, label, entityMatched.filter(entry => entry.types.includes(type))))
      // §59 规则与机制、条件与分支：世界书基线记录与本局记录合并展示（本局记录标「本局记录」）。
      const ruleEntryData = entry => entry.source === 'local' ? (entry.row.data || {}) : (entry.wb.rule || {})
      const ruleEntries = [
        ...localStoryRules.map(row => ({ source: 'local', row })),
        ...wbActiveRules.map(wb => ({ source: 'worldbook', wb })),
      ]
      const ruleMatched = ruleEntries.filter(entry => memoryMatch('worldbookRules', [
        ruleEntryData(entry).title, ruleEntryData(entry).text, ruleEntryData(entry).trigger,
        ruleEntryData(entry).kind === 'runtime' ? '运行规则' : '整条规则',
        entry.source === 'local' ? '本局记录' : '',
      ]))
      const wbRuleCounts = {
        all: ruleMatched.length,
        whole: ruleMatched.filter(entry => (ruleEntryData(entry).kind || 'entry') !== 'runtime').length,
        runtime: ruleMatched.filter(entry => ruleEntryData(entry).kind === 'runtime').length,
      }
      const wbRuleVisible = memoryKind('worldbookRules') === 'all'
        ? ruleMatched
        : ruleMatched.filter(entry => (ruleEntryData(entry).kind === 'runtime') === (memoryKind('worldbookRules') === 'runtime'))
      const renderRuleEntry = entry => entry.source === 'local'
        ? renderLocalStoryRule(entry.row)
        : renderWbRule({ rule: entry.wb.rule, baseline: entry.wb.baseline })
      const wbSettingsSearchText = item => [
        item?.title, item?.text, item?.condition, item?.timeAnchor, item?.trigger, item?.branch,
        Array.isArray(item?.dependsOn) ? item.dependsOn.join('、') : '',
        Array.isArray(item?.entityRefs) ? item.entityRefs.join('、') : '',
        ...(Array.isArray(item?.cases) ? item.cases.map(branch => [branch?.text, conditionGuardText(branch?.conditions)]).flat() : []),
      ]
      const wbSettingsMatched = [
        ...localConditionGroups.map(row => ({ kind: 'conditionGroup', source: 'local', row, item: row.data || {} })),
        ...localLatentSettings.map(row => ({ kind: 'latentSetting', source: 'local', row, item: row.data || {} })),
        ...localPresetNodes.map(row => ({ kind: 'presetNode', source: 'local', row, item: row.data || {} })),
        ...wbActiveConditionGroups.map(entry => ({ kind: 'conditionGroup', source: 'worldbook', ...entry })),
        ...wbActiveLatent.map(entry => ({ kind: 'latentSetting', source: 'worldbook', ...entry })),
        ...wbActivePreset.map(entry => ({ kind: 'presetNode', source: 'worldbook', ...entry })),
      ].filter(entry => memoryMatch('worldbookSettings', wbSettingsSearchText(entry.item)))
      const wbSettingsCounts = { all: wbSettingsMatched.length }
      for (const [value] of SETTINGS_KIND_FILTERS.slice(1)) wbSettingsCounts[value] = wbSettingsMatched.filter(entry => entry.kind === value).length
      const wbSettingsOf = kind => (memoryKind('worldbookSettings') === 'all' || memoryKind('worldbookSettings') === kind)
        ? wbSettingsMatched.filter(entry => entry.kind === kind)
        : []
      const renderSettingsEntry = entry => entry.source === 'local'
        ? (entry.kind === 'conditionGroup' ? renderLocalConditionGroup(entry.row) : entry.kind === 'latentSetting' ? renderLocalLatent(entry.row) : renderLocalPreset(entry.row))
        : (entry.kind === 'conditionGroup' ? renderWbConditionGroup({ item: entry.item, baseline: entry.baseline })
          : entry.kind === 'latentSetting' ? renderWbLatent({ item: entry.item, baseline: entry.baseline })
            : renderWbPreset({ item: entry.item, baseline: entry.baseline }))
      const wbSettingsSections = [
        ['conditionGroup', '条件变体组', '世界书里没有条件变体组。'],
        ['latentSetting', '条件设定', '世界书里没有条件设定。'],
        ['presetNode', '预设节点', '世界书里没有预设节点。'],
      ].filter(([kind]) => wbSettingsOf(kind).length || memoryKind('worldbookSettings') === 'all' || memoryKind('worldbookSettings') === kind)
        .map(([kind, title, empty]) => renderWorldbookSection(
          title, wbSettingsOf(kind), renderSettingsEntry, memoryQuery('worldbookSettings') ? '没有匹配的记录。' : empty,
        ))
      const localOpLabel = op => ({ add: '新增', update: '修改', delete: '删除', override: '本局覆盖', hide: '本局隐藏' }[op.op] || op.op)
      const localOpKindLabel = op => ({ ...WB_EDIT_LABEL, storyRule: '规则与机制' }[op.kind] || op.kind)
      const localOpTitle = op => op.data?.name || op.data?.title || op.id || '新记录'
      // §59 确认保存：记忆页待保存修改一次写入本局记录（覆盖/隐藏世界书基线记录只在本局生效）。
      const applyLocalEdits = async () => {
        if (!wbLocalOps.length || busyRef.current) return
        busyRef.current = true
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await callWrite(ui, 'local-edit-apply', { gameId, operations: wbLocalOps })
          setWbLocalOps([])
          setNotice(`已保存到本局记录：共 ${result?.applied ?? wbLocalOps.length} 项修改`)
          try {
            const fresh = await readStore(ui, gameId)
            if (fresh?.store) setStore(fresh.store)
          } catch (refreshFailure) {
            setError(`保存成功，但刷新失败：${errorText(refreshFailure)}`)
          }
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }
      const renderLocalPendingBar = () => {
        if (!wbLocalOps.length) return null
        return h('details', {
          id: 'sbs-local-edit-panel',
          className: 'sbs-details',
          open: wbLocalPanelOpen,
          onToggle: event => setWbLocalPanelOpen(event.currentTarget.open),
        },
          h('summary', null, `待保存修改（${wbLocalOps.length} 项）· 保存到本局记录`),
          h('div', { className: 'sbs-muted' }, '确认前只在本页按修改后的样子展示；确认后写入当前对局，不改世界书基线。'),
          wbLocalOps.map((op, index) => h('div', { className: 'sbs-field-row', key: `local-op-${index}` },
            h('span', null, `${localOpKindLabel(op)} · ${localOpLabel(op)} · ${localOpTitle(op)}`),
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => setWbLocalOps(prev => prev.filter((_, itemIndex) => itemIndex !== index)) }, '移除'))),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: applyLocalEdits }, busy ? '处理中…' : '确认保存'),
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => setWbLocalOps([]) }, '清空修改')))
      }
      // §59 本局隐藏的世界书记录：隐藏后不在列表里，这里列出并可还原（恢复基线显示）。
      const renderHiddenLocalBar = () => {
        const hidden = effectiveOverrides.filter(op => op.op === 'hide')
        if (!hidden.length) return null
        return h('details', { className: 'sbs-details' },
          h('summary', null, `本局隐藏的世界书记录（${hidden.length} 项）`),
          h('div', { className: 'sbs-muted' }, '这些世界书基线记录只在当前对局隐藏；基线仍保留，可随时还原。'),
          hidden.map((op, index) => h('div', { className: 'sbs-field-row', key: `hidden-${op.baselineId}-${op.kind}-${op.id}-${index}` },
            h('span', null, `${localKindName(op.kind)} · ${op.id}`),
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => pushLocalOp({ op: 'restore-baseline', baselineId: op.baselineId, kind: op.kind, id: op.id }) }, '还原基线'))))
      }
      const renderWorldbookPendingBar = (options = {}) => {
        const isNewDraft = Boolean(wbEditDraft && wbEditDraft.isNew)
        const inlineNewDraft = Boolean(isNewDraft && ['profileSection', 'roleViewSection'].includes(wbEditDraft.origin))
        const showNewForm = isNewDraft && !inlineNewDraft
        const hasPending = wbEditOps.length > 0 || Boolean(wbEditPreview) || isNewDraft
        if (!hasPending) return null
        if (isNewDraft && inlineNewDraft && !wbEditOps.length && !wbEditPreview) return null
        if (options.issueOnly && !wbEditOps.length && !wbEditPreview && !isNewDraft) return null
        if (!wbView || wbView.version?.rev !== wbView.activeRev) return null
        const parsed = effectiveWorldbookView(wbView)?.version?.parsed || {}
        const entries = wbView.version?.book?.entries || []
        const entities = Array.isArray(parsed.entities) ? parsed.entities : []
        const editBusy = busy || wbEditBusy
        const previewTotals = wbEditPreview
          ? Object.values(wbEditPreview.diff?.counts || {}).reduce((sum, item) => ({
            added: sum.added + (item?.added || 0),
            modified: sum.modified + (item?.modified || 0),
            removed: sum.removed + (item?.removed || 0),
          }), { added: 0, modified: 0, removed: 0 })
          : { added: 0, modified: 0, removed: 0 }
        return h('details', {
          id: 'sbs-worldbook-edit-panel',
          className: 'sbs-details',
          open: wbEditPanelOpen,
          onToggle: event => setWbEditPanelOpen(event.currentTarget.open),
        },
          h('summary', null, showNewForm ? `新增${WB_EDIT_LABEL[wbEditDraft.kind] || '记录'}` : `待保存修改（${wbEditOps.length} 项）`),
          h('div', { className: 'sbs-muted' }, `当前基线：${wbView.name} v${wbView.version?.rev}。可连续修改多条，预览后一次保存为新版本；原版本保留。`),
          showNewForm
            ? h(BaselineRecordForm, {
              kind: wbEditDraft.kind,
              draft: wbEditDraft.draft,
              setDraft: updateBaselineDraft,
              onSubmit: submitWorldbookEdit,
              onCancel: () => setWbEditDraft(null),
              busy: editBusy,
              entities,
              entries,
              parsed,
              isNew: true,
            })
            : null,
          wbEditOps.length
            ? h('div', { className: 'sbs-subitem' },
              wbEditOps.map((op, index) => h('div', { className: 'sbs-field-row', key: `edit-op-${index}` },
                h('span', null, `${WB_EDIT_LABEL[op.kind] || op.kind} · ${{ add: '新增', update: '修改', delete: '删除' }[op.op] || op.op} · ${op.id || op.data?.name || op.data?.title || '新记录'}`),
                h('button', { type: 'button', className: 'sbs-btn', disabled: editBusy, onClick: () => removeWorldbookEditOp(index) }, '移除'))))
            : null,
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: editBusy || !wbEditOps.length, onClick: previewWorldbookEdits }, wbEditBusy ? '处理中…' : '预览修改'),
            wbEditPreview ? h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: editBusy || !wbEditOps.length, onClick: applyWorldbookEdits }, '确认保存为新版本') : null,
            wbEditOps.length ? h('button', { type: 'button', className: 'sbs-btn', disabled: editBusy, onClick: () => { setWbEditOps([]); setWbEditPreview(null) } }, '清空修改') : null),
          wbEditPreview ? h('details', { className: 'sbs-details', open: true },
            h('summary', null, `修改预览（新增 ${previewTotals.added} · 修改 ${previewTotals.modified} · 删除 ${previewTotals.removed}）`),
            h(PagedList, {
              items: Array.isArray(wbEditPreview.diff?.changes) ? wbEditPreview.diff.changes : [],
              resetKey: `edit-preview:${wbView.id}:${wbView.version?.rev}:${wbEditOps.length}`,
              emptyText: '没有变化。',
              renderItem: (change, index) => h('details', { className: 'sbs-entry', key: `edit-preview-${change.kind}-${change.change}-${change.id || index}-${index}` },
                h('summary', null, `${WB_DIFF_KIND_LABEL[change.kind] || change.kind} · ${WB_DIFF_CHANGE_LABEL[change.change] || change.change} · ${change.title || change.id || '—'}`),
                h('div', { className: 'sbs-entry-body' },
                  change.fields?.length ? h('div', { className: 'sbs-muted' }, `变化项：${change.fields.join('、')}`) : null,
                  change.before ? h('div', { className: 'sbs-muted' }, '修改前／删除前：', h('pre', { className: 'sbs-pre' }, JSON.stringify(change.before, null, 2))) : null,
                  change.after ? h('div', { className: 'sbs-muted' }, '修改后／新增：', h('pre', { className: 'sbs-pre' }, JSON.stringify(change.after, null, 2))) : null)),
            })) : null)
      }

      // 世界书页「基线编辑」子页签：直接编辑当前世界书基线版本（修改进入 wbEditOps，预览后保存为新版本）。
      const selectBaselineForEdit = baseline => {
        if (!baseline?.id || busyRef.current) return
        setWbBaselineEditId(baseline.id)
        setWbBaselineSubFilter('all')
        if (wbView && wbView.id === baseline.id && wbView.version?.rev === baseline.activeRev) return
        setWbView(null)
        setWbDiff(null)
        setWbEditDraft(null)
        setWbEditOps([])
        setWbEditPreview(null)
        setWbEditBusy(false)
      }
      const baselineEditMatch = (kind, record) => {
        const query = wbBaselineSearch.trim().toLowerCase()
        if (!query) return true
        const values = []
        if (kind === 'entity') values.push(record?.name, record?.note, record?.key, ...(Array.isArray(record?.aliases) ? record.aliases : []))
        else if (kind === 'fact') values.push(record?.title, record?.text, record?.relationType, record?.note, ...(Array.isArray(record?.entityRefs) ? record.entityRefs : []), ...(Array.isArray(record?.participants) ? record.participants.map(item => `${item?.entityRef || ''} ${item?.role || ''}`) : []))
        else if (kind === 'event') values.push(record?.title, record?.text, record?.occurredAt, record?.placeRef, record?.result, record?.note, ...(Array.isArray(record?.participants) ? record.participants.map(item => `${item?.entityRef || ''} ${item?.role || ''}`) : []))
        else if (kind === 'roleView') values.push(record?.ownerRef, record?.about, record?.awareness, record?.attitude, record?.note)
        else if (kind === 'latentSetting') values.push(record?.title, record?.text, record?.condition, record?.note, ...(Array.isArray(record?.entityRefs) ? record.entityRefs : []))
        else if (kind === 'presetNode') values.push(record?.title, record?.text, record?.timeAnchor, record?.trigger, record?.branch, record?.note, ...(Array.isArray(record?.dependsOn) ? record.dependsOn : []))
        else if (kind === 'conditionGroup') values.push(record?.title, ...(Array.isArray(record?.cases) ? record.cases.map(item => item?.text) : []))
        else values.push(record?.title, record?.text, record?.trigger, record?.note, record?.id)
        return values.some(value => String(value ?? '').toLowerCase().includes(query))
      }
      const renderBaselineEditBody = (kind, record, parsed) => {
        if (kind === 'entity') {
          return h(React.Fragment, null,
            Array.isArray(record.aliases) && record.aliases.length ? h('div', { className: 'sbs-muted' }, `别名：${record.aliases.join('、')}`) : null,
            record.note ? h('div', { className: 'sbs-text' }, record.note) : null,
            wbSourceLine(record))
        }
        if (kind === 'fact') {
          const category = factCategoryOf(record.category)
          return h(React.Fragment, null,
            record.text ? h('div', { className: 'sbs-text' }, record.text) : null,
            renderWbRefBlocks(record.refs, parsed),
            category === 'relation'
              ? h('div', { className: 'sbs-muted' }, `关系类型：${record.relationType || '—'} · 参与：${wbParticipantText(record.participants)}`)
              : h('div', { className: 'sbs-muted' }, `关联实体：${wbListText(record.entityRefs)}${Array.isArray(record.participants) && record.participants.length ? ` · 参与：${wbParticipantText(record.participants)}` : ''}`),
            wbSourceLine(record))
        }
        if (kind === 'event') {
          return h(React.Fragment, null,
            h('div', { className: 'sbs-text' }, record.text || ''),
            h('div', { className: 'sbs-muted' }, `${record.occurredAt ? `时间：${record.occurredAt} · ` : ''}${record.placeRef ? `地点：${record.placeRef} · ` : ''}参与：${wbParticipantText(record.participants)}${record.result ? ` · 结果：${record.result}` : ''}`),
            wbSourceLine(record))
        }
        if (kind === 'roleView') {
          return h(React.Fragment, null,
            h('div', null, `${record.awareness || '知道'}「${record.about || '—'}」${record.targetKind ? ` · ${record.targetKind} ${record.targetId || '—'}` : ''}`),
            record.attitude ? h('div', { className: 'sbs-text' }, record.attitude) : null,
            record.note ? h('div', { className: 'sbs-muted' }, `备注：${record.note}`) : null,
            wbSourceLine(record))
        }
        if (kind === 'latentSetting') {
          return h(React.Fragment, null,
            h('div', { className: 'sbs-text' }, record.text || ''),
            h('div', { className: 'sbs-muted' }, `条件：${record.condition || '—'} · 关联实体：${wbListText(record.entityRefs)}`),
            wbSourceLine(record))
        }
        if (kind === 'presetNode') {
          return h(React.Fragment, null,
            h('div', { className: 'sbs-text' }, record.text || ''),
            h('div', { className: 'sbs-muted' }, `时间锚点：${record.timeAnchor || '—'} · 触发：${record.trigger || '—'} · 分支：${record.branch || '—'} · 依赖：${wbListText(record.dependsOn)}`),
            wbSourceLine(record))
        }
        if (kind === 'conditionGroup') {
          const referencedBy = wbRefBacklinks(parsed, record)
          return h(React.Fragment, null,
            renderConditionGroupContent(record),
            Array.isArray(record.refs) && record.refs.length
              ? h('div', { className: 'sbs-muted' }, `引用其他记录：${wbRefTexts(parsed, record.refs).join('；')}`)
              : null,
            referencedBy.length ? h('div', { className: 'sbs-muted' }, `被引用：${referencedBy.join('；')}`) : null,
            wbSourceLine(record))
        }
        return h(React.Fragment, null,
          record.text ? h('pre', { className: 'sbs-pre' }, record.text) : null,
          wbSourceLine(record))
      }
      const renderBaselineEditRecord = (kind, record) => {
        const baseline = wbView
        if (!baseline) return null
        const id = baselineRecordId(kind, record)
        const inline = renderInlineWorldbookEditor(kind, record, baseline)
        const title = (() => {
          if (kind === 'entity') return `${entityTypeLabel(record)} · ${record.name || '（无名）'}`
          if (kind === 'fact') return `${FACT_LABEL[factCategoryOf(record.category)]} · ${record.title || '（无标题）'}`
          if (kind === 'event') return `事件 · ${record.title || '（无标题）'}`
          if (kind === 'roleView') return `角色视角 · ${record.ownerRef || '—'} → ${record.about || '—'}`
          if (kind === 'latentSetting') return `条件设定 · ${record.title || '（无标题）'}`
          if (kind === 'presetNode') return `预设节点 · ${record.title || '（无标题）'}`
          if (kind === 'conditionGroup') return `条件变体组 · ${record.title || '（无标题）'} · ${Array.isArray(record.cases) ? record.cases.length : 0} 分支${record.uncertain ? ' · 不确定' : ''}`
          if (kind === 'rule') return `${record.kind === 'runtime' ? '运行规则' : '整条规则'} · ${record.title || record.id} · ${String(record.text || '').length} 字${record.trigger ? ` · 触发：${record.trigger}` : ''}`
          return baselineRecordLabel(kind, record)
        })()
        return h('details', { className: 'sbs-entry', key: `baseline-edit:${kind}:${id}`, open: inline ? true : undefined },
          h('summary', null, title),
          h('div', { className: 'sbs-entry-body' },
            inline || h(React.Fragment, null,
              renderBaselineEditBody(kind, record, effectiveWorldbookView(baseline)?.version?.parsed || {}),
              h('div', { className: 'sbs-actions' },
                h('button', { type: 'button', className: 'sbs-btn', disabled: busy || wbEditBusy, onClick: () => beginWorldbookEdit(kind, record) }, '编辑'),
                kind !== 'conditionGroup'
                  ? h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy || wbEditBusy, onClick: () => deleteWorldbookRecord(kind, record) }, '删除')
                  : null))))
      }
      const renderWorldbookBaselineEdit = () => {
        const baselineEdit = wbBaselines.find(item => item.id === wbBaselineEditId)
          || wbBaselines.find(item => item.activeRev) || wbBaselines[0] || null
        const heading = h('div', { className: 'sbs-muted' }, '直接编辑当前世界书基线版本：修改先进入待保存修改，预览后一次保存为新版本；会影响所有使用该来源的对局。只影响本局的修改请到“记忆”页编辑（记为本局覆盖或隐藏）。')
        if (!baselineEdit) {
          return h(React.Fragment, null,
            heading,
            h('div', { className: 'sbs-empty' }, wbBaselinesLoading ? '读取中…' : '还没有已导入的世界书基线，请先在“导入与版本”页导入。'))
        }
        const viewReady = Boolean(wbView && wbView.id === baselineEdit.id
          && wbView.version?.rev === wbView.activeRev && wbView.version?.rev === baselineEdit.activeRev)
        const effective = viewReady ? effectiveWorldbookView(wbView) : null
        const parsed = effective?.version?.parsed || {}
        const rules = Array.isArray(effective?.version?.rules) ? effective.version.rules : []
        const groups = [
          ['entity', '实体', Array.isArray(parsed.entities) ? parsed.entities : [], '当前基线版本没有实体。'],
          ['fact', '事实与关系', Array.isArray(parsed.facts) ? parsed.facts : [], '当前基线版本没有事实与关系。'],
          ['event', '事件', Array.isArray(parsed.events) ? parsed.events : [], '当前基线版本没有事件。'],
          ['roleView', '角色视角', Array.isArray(parsed.roleViews) ? parsed.roleViews : [], '当前基线版本没有角色视角。'],
          ['conditionGroup', '条件变体组', Array.isArray(parsed.conditionGroups) ? parsed.conditionGroups : [], '当前基线版本没有条件变体组。'],
          ['latentSetting', '条件设定', Array.isArray(parsed.latentSettings) ? parsed.latentSettings : [], '当前基线版本没有条件设定。'],
          ['presetNode', '预设节点', Array.isArray(parsed.presetNodes) ? parsed.presetNodes : [], '当前基线版本没有预设节点。'],
          ['rule', '规则与机制', rules, '当前基线版本没有规则与机制。'],
        ]
        const subFilters = WB_BASELINE_SUB_FILTERS[wbBaselineKindFilter] || null
        const activeSub = subFilters ? wbBaselineSubFilter : 'all'
        const kindLabelMap = Object.fromEntries(WB_BASELINE_EDIT_FILTERS)
        const subLabelMap = subFilters ? Object.fromEntries(subFilters) : {}
        const searchScope = activeSub !== 'all' ? subLabelMap[activeSub] : (wbBaselineKindFilter === 'all' ? '当前基线版本' : kindLabelMap[wbBaselineKindFilter])
        const searchPlaceholder = wbBaselineKindFilter === 'all'
          ? '搜索当前基线版本（名称、标题、正文）'
          : `在「${searchScope || '当前分类'}」内搜索（名称、标题、正文）`
        const visibleGroups = groups
          .filter(([kind]) => wbBaselineKindFilter === 'all' || wbBaselineKindFilter === kind)
          .map(([kind, label, items, emptyText]) => {
            const matched = items
              .filter(item => baselineSubMatch(kind, kind === wbBaselineKindFilter ? activeSub : 'all', item))
              .filter(item => baselineEditMatch(kind, item))
            return h('div', { className: 'sbs-card', key: `baseline-edit-${kind}` },
              h('div', { className: 'sbs-card-title' }, `${label}（${matched.length}）`),
              matched.length
                ? h(PagedList, {
                  items: matched,
                  resetKey: `baseline-edit:${baselineEdit.id}:${baselineEdit.activeRev}:${wbBaselineKindFilter}:${activeSub}:${wbBaselineSearch}`,
                  emptyText,
                  renderItem: item => renderBaselineEditRecord(kind, item),
                })
                : h('div', { className: 'sbs-empty' }, wbBaselineSearch.trim() ? '没有匹配的记录。' : emptyText))
          })
        return h(React.Fragment, null,
          heading,
          wbBaselines.length > 1
            ? h('div', { className: 'sbs-card' },
              h('div', { className: 'sbs-card-title' }, '选择要编辑的世界书基线'),
              h('div', { className: 'sbs-actions' },
                wbBaselines.map(item => h('button', {
                  key: item.id,
                  type: 'button',
                  className: `sbs-btn${item.id === baselineEdit.id ? ' sbs-btn-primary' : ''}`,
                  disabled: busy,
                  onClick: () => selectBaselineForEdit(item),
                }, `《${item.name}》 v${item.activeRev}`))))
            : null,
          h('div', { className: 'sbs-card' },
            h('div', { className: 'sbs-card-title' }, `《${baselineEdit.name}》 · 当前 v${baselineEdit.activeRev}`),
            h('div', { className: 'sbs-muted' }, `来源：${baselineEdit.sourceKey || '—'}`),
            viewReady
              ? h(React.Fragment, null,
                h('div', { className: 'sbs-actions' },
                  [['entity', '新增实体'], ['fact', '新增事实'], ['event', '新增事件'], ['roleView', '新增角色视角'], ['latentSetting', '新增条件设定'], ['presetNode', '新增预设节点'], ['rule', '新增规则']].map(([kind, label]) =>
                    h('button', {
                      key: kind, type: 'button', className: 'sbs-btn', disabled: busy || wbEditBusy,
                      onClick: () => openNewBaselineRecordEditor(wbView, kind),
                    }, label))),
                h('div', { className: 'sbs-muted' }, '条件变体组只能修改标题、存疑、分支正文与引用，不能新增或删除。'),
                renderWorldbookPendingBar())
              : h('div', { className: 'sbs-empty' }, '读取基线内容中…')),
          viewReady
            ? h(React.Fragment, null,
              h('div', { className: 'sbs-toolbar' },
                h('input', {
                  className: 'sbs-input', type: 'search', placeholder: searchPlaceholder,
                  value: wbBaselineSearch, onChange: event => setWbBaselineSearch(event.target.value),
                }),
                wbBaselineSearch ? h('button', { type: 'button', className: 'sbs-btn', onClick: () => setWbBaselineSearch('') }, '清除搜索') : null),
              h('div', { className: 'sbs-toolbar' },
                WB_BASELINE_EDIT_FILTERS.map(([value, label]) => h('button', {
                  key: value, type: 'button',
                  className: `sbs-btn${wbBaselineKindFilter === value ? ' sbs-btn-primary' : ''}`,
                  onClick: () => { setWbBaselineKindFilter(value); setWbBaselineSubFilter('all') },
                }, label))),
              subFilters
                ? h('div', { className: 'sbs-toolbar' },
                  subFilters.map(([value, label]) => h('button', {
                    key: `sub-${value}`, type: 'button',
                    className: `sbs-btn${activeSub === value ? ' sbs-btn-primary' : ''}`,
                    onClick: () => setWbBaselineSubFilter(value),
                  }, label)))
                : null,
              ...visibleGroups)
            : null)
      }

      const renderWorldbookAgentPanel = () => {
        const statusLabels = {
          fixed: '已修复', ignored: '已忽略', resolved: '已解决', falsePositive: '误报', deferred: '稍后处理', pending: '待人工',
        }
        const actionLabels = {
          edit: '编辑记录', merge_entities: '合并实体', reclassify_profiles: '归入人物档案',
          merge_duplicate_records: '合并重复记录', link_role_views: '链接角色视角',
        }
        const job = wbAgentJob
        const draft = wbAgentDraft
        const jobRunning = job?.status === 'running'
        const progress = job?.progress || {}
        const percent = Math.max(0, Math.min(100, Math.round(Number(progress.percent) || 0)))
        const stageOrder = ['check', 'repair', 'verify', 'done']
        const stage = stageOrder.includes(progress.stage)
          ? progress.stage
          : stageOrder.includes(progress.phase) ? progress.phase : 'check'
        const stageIndex = stage === 'done' ? 2 : Math.max(0, stageOrder.indexOf(stage))
        const stageLabel = { check: '检查', repair: '修复', verify: '复核', done: '完成' }[stage] || '运行中'
        const checkPhaseLabels = { preparing: '准备数据', candidate: '候选检查', directory: '目录扫描', verify: '聚类核验', scan: '语义扫描', done: '检查完成' }
        const elapsed = formatElapsedText(job?.startedAt, jobRunning ? '' : job?.finishedAt)
        const progressDetail = (() => {
          if (stage === 'check') {
            const checkPhase = progress.checkPhase || progress.phase || 'preparing'
            return `检查阶段：${checkPhaseLabels[checkPhase] || checkPhase}${progress.total ? ` · ${progress.done ?? 0}/${progress.total}` : ''}`
          }
          if (stage === 'repair') {
            return `问题批次 ${progress.batch ?? 0}/${progress.batchesEstimated ?? '?'} · 已处理 ${progress.issuesProcessed ?? 0}/${progress.issuesTotal ?? '?'} 条 · 待处理约 ${progress.issuesRemaining ?? '?'} 条 · 动作 ${progress.actions ?? 0}（失败 ${progress.failedActions ?? 0}）${progress.lastBatchFailed ? ' · 上一批失败，继续处理剩余问题' : ''}`
          }
          if (stage === 'verify') {
            return `复核草稿 · 已处理 ${progress.issuesProcessed ?? 0}/${progress.issuesTotal ?? '?'} 条 · 动作 ${progress.actions ?? 0}（失败 ${progress.failedActions ?? 0}）`
          }
          return ''
        })()
        if (!draft && !jobRunning) {
          if (job?.status !== 'failed' && !wbAgentSessionStale) return null
          return h(React.Fragment, null,
            job?.status === 'failed' ? h('div', { className: 'sbs-error' }, `检查与修复失败：${job.error || '未知错误'}`) : null,
            wbAgentSessionStale ? h('div', { className: 'sbs-warning' }, '上次检查会话已失效（基线版本已变化），本版本尚未检查；可重新检查与修复或清除失效会话。') : null)
        }
        return h(React.Fragment, null,
          jobRunning
            ? h(React.Fragment, null,
              h('div', { className: 'sbs-muted' }, `${job.name || ''} v${job.rev ?? '—'} · 第 ${stage === 'done' ? 3 : stageIndex + 1}/3 步 ${stageLabel} · ${percent}%${elapsed ? ` · 已用时 ${elapsed}` : ''}`),
              h('div', { className: 'sbs-progress-steps' },
                ['检查', '修复', '复核'].map((label, index) => h('span', {
                  key: label,
                  className: `sbs-progress-step${stage === ['check', 'repair', 'verify'][index] ? ' sbs-progress-step-active' : (stage === 'done' || index < stageIndex ? ' sbs-progress-step-done' : '')}`,
                }, `${index + 1}. ${label}${stage === ['check', 'repair', 'verify'][index] ? '（当前）' : ''}`))),
              h('div', { className: 'sbs-muted' }, progress.message || '运行中…'),
              progressDetail ? h('div', { className: 'sbs-muted sbs-progress-detail' }, progressDetail) : null,
              h('div', {
                className: 'sbs-progress', role: 'progressbar', 'aria-label': '检查与修复 Agent 进度',
                'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent,
              }, h('div', { className: 'sbs-progress-fill', style: { width: `${percent}%` } })),
              h('div', { className: 'sbs-muted' }, '只生成草稿与逐条结论，运行中不会修改基线。'),
              h('div', { className: 'sbs-actions' },
                h('button', { type: 'button', className: 'sbs-btn', onClick: cancelWorldbookAgent }, '取消运行')))
            : null,
          draft
            ? h(React.Fragment, null,
              draft.invalid ? h('div', { className: 'sbs-warning' }, '这份草稿基于旧基线版本，已失效，不能确认应用；可放弃草稿并重新检查。') : null,
              h('div', { className: 'sbs-muted' }, `草稿：${draft.name} v${draft.rev} · 创建于 ${draft.createdAt || '—'} · 确认前不会修改当前基线`),
              h('div', { className: 'sbs-muted' }, `结论 ${draft.counts?.total || 0} 条：已修复 ${draft.counts?.fixed || 0} · 已忽略 ${draft.counts?.ignored || 0} · 已解决 ${draft.counts?.resolved || 0} · 误报 ${draft.counts?.falsePositive || 0} · 稍后处理 ${draft.counts?.deferred || 0} · 待人工 ${draft.counts?.pending || 0} · 数据改动 ${draft.changed || 0} 项`),
              (draft.counts?.pending || 0) > 0
                ? h('div', { className: 'sbs-warning' }, `草稿仍有 ${draft.counts.pending} 条待人工问题；确认后这些问题会继续保留在新版本的问题工作台。`)
                : null,
              draft.check ? h('div', { className: 'sbs-muted' }, `Agent 检查阶段参考：模型问题 ${draft.check.findings || 0} 条，候选判断 ${draft.check.candidateJudgments || 0} 条，跨批聚类 ${draft.check.crossBatchClusters || 0} 组`) : null,
              (draft.actions || []).length
                ? h('details', { className: 'sbs-details' },
                  h('summary', null, `Agent 修复动作（${draft.actions.length} 个，失败 ${draft.actions.filter(action => !action.ok).length} 个）`),
                  draft.actions.map((action, index) => h('div', { className: 'sbs-subitem', key: `agent-action-${index}` },
                    h('div', null, `${actionLabels[action.type] || action.type} · ${action.ok ? '已应用到草稿' : '未应用'}${action.changed ? ` · 变化 ${action.changed} 项` : ''}`),
                    action.reason ? h('div', { className: 'sbs-muted' }, action.reason) : null,
                    !action.ok && action.error ? h('div', { className: 'sbs-warning' }, action.error) : null)))
                : null,
              h('details', { className: 'sbs-details', open: true },
                h('summary', null, `Agent 逐条结论（${(draft.conclusions || []).length} 条）`),
                h(PagedList, {
                  items: draft.conclusions || [],
                  resetKey: `agent-conclusions:${draft.draftId}`,
                  emptyText: '没有需要处理的结论。',
                  renderItem: conclusion => h('details', { className: 'sbs-entry', key: conclusion.issueId },
                    h('summary', null, `${statusLabels[conclusion.status] || conclusion.status} · ${conclusion.title || conclusion.issueId}`),
                    h('div', { className: 'sbs-entry-body' },
                      conclusion.description ? h('div', { className: 'sbs-text' }, conclusion.description) : null,
                      conclusion.note ? h('div', { className: 'sbs-muted' }, `结论：${conclusion.note}`) : null,
                      conclusion.evidence ? h('div', { className: 'sbs-muted' }, `依据：${conclusion.evidence}`) : null,
                      (conclusion.targets || []).length
                        ? h('div', { className: 'sbs-muted' }, `相关记录：${conclusion.targets.map(target => target.label || target.id).join('、')}`)
                        : null)),
                })),
              draft.changed
                ? h('details', { className: 'sbs-details' },
                  h('summary', null, `Agent 草稿数据改动预览（${draft.changed} 项）`),
                  h(PagedList, {
                    items: Array.isArray(draft.diff?.changes) ? draft.diff.changes : [],
                    resetKey: `agent-diff:${draft.draftId}`,
                    emptyText: '没有数据改动。',
                    renderItem: (change, index) => h('details', { className: 'sbs-entry', key: `agent-diff-${change.kind}-${change.change}-${change.id || index}-${index}` },
                      h('summary', null, `${WB_DIFF_KIND_LABEL[change.kind] || change.kind} · ${WB_DIFF_CHANGE_LABEL[change.change] || change.change} · ${change.title || change.id || '—'}`),
                      h('div', { className: 'sbs-entry-body' },
                        change.fields?.length ? h('div', { className: 'sbs-muted' }, `变化项：${change.fields.join('、')}`) : null,
                        change.before ? h('div', { className: 'sbs-muted' }, '修改前／删除前：', h('pre', { className: 'sbs-pre' }, JSON.stringify(change.before, null, 2))) : null,
                        change.after ? h('div', { className: 'sbs-muted' }, '修改后／新增：', h('pre', { className: 'sbs-pre' }, JSON.stringify(change.after, null, 2))) : null))
                  }))
                : null,
              h('div', { className: 'sbs-actions' },
                h('button', {
                  type: 'button', className: 'sbs-btn sbs-btn-primary',
                  disabled: wbAgentBusy || busy || draft.invalid || Boolean(wbAgentJob?.status === 'running'),
                  onClick: applyWorldbookAgentDraft,
                }, wbAgentBusy ? '处理中…' : draft.changed ? '确认应用草稿（生成新版本）' : '确认保存结论与处置'),
                h('button', { type: 'button', className: 'sbs-btn', disabled: wbAgentBusy || busy, onClick: discardWorldbookAgentDraft }, '放弃草稿')))
            : null)
      }

      const renderWorldbookQuality = () => {
        if (!wbQuality) return wbQualityLoading
          ? h('div', { className: 'sbs-muted' }, '正在程序检查…')
          : null
        const missing = Array.isArray(wbQuality.missingEntries) ? wbQuality.missingEntries : []
        const unresolved = Array.isArray(wbQuality.unresolved) ? wbQuality.unresolved : []
        const profileCandidates = Array.isArray(wbQuality.characterProfileFacts) ? wbQuality.characterProfileFacts : []
        const sameName = Array.isArray(wbQuality.sameNameEntities) ? wbQuality.sameNameEntities : []
        const sharedAliases = Array.isArray(wbQuality.sharedAliases) ? wbQuality.sharedAliases : []
        const conditionIssues = Array.isArray(wbQuality.conditionGroupIssues) ? wbQuality.conditionGroupIssues : []
        const roleViewLinks = Array.isArray(wbQuality.roleViewLinks) ? wbQuality.roleViewLinks : []
        const roleViewIssueCount = roleViewLinks.filter(view => view.issue).length
        const variableDependencies = Array.isArray(wbQuality.variableDependencies) ? wbQuality.variableDependencies : []
        const groups = [
          ...(wbQuality.duplicateGroups?.facts || []).map(group => ({ ...group, kind: 'fact' })),
          ...(wbQuality.duplicateGroups?.events || []).map(group => ({ ...group, kind: 'event' })),
          ...(wbQuality.duplicateGroups?.presets || []).map(group => ({ ...group, kind: 'presetNode' })),
        ]
        const kindLabel = kind => kind === 'event' ? '事件' : kind === 'presetNode' ? '预设节点' : '事实'
        const busyQuality = wbQualityLoading || wbQualityBusy
        const modelCheck = wbModelCheck && wbModelCheck.id === wbQuality.id && wbModelCheck.rev === wbQuality.rev ? wbModelCheck : null
        const modelCheckRunning = wbModelCheckJob?.status === 'running'
        const modelFindings = Array.isArray(modelCheck?.findings) ? modelCheck.findings : []
        const modelJudgments = Array.isArray(modelCheck?.candidateJudgments) ? modelCheck.candidateJudgments : []
        const modelPlanItems = Array.isArray(wbModelRepairPlan?.items) ? wbModelRepairPlan.items : []
        const modelSelectedCount = modelPlanItems.filter(item => wbModelRepairSelected[item.id]).length
        const qualityIssues = Array.isArray(wbQuality.issues) ? wbQuality.issues : []
        const issueStatusOf = issue => issue?.disposition?.status || 'open'
        const issueCount = status => qualityIssues.filter(issue => issueStatusOf(issue) === status).length
        const filteredIssues = wbIssueFilter === 'all'
          ? qualityIssues
          : qualityIssues.filter(issue => issueStatusOf(issue) === wbIssueFilter)
        const programRepairCount = profileCandidates.length + sameName.length + groups.length + sharedAliases.length
        const canModelRepair = Boolean(modelCheck) || programRepairCount > 0
        const hasRepairActions = canModelRepair || missing.length > 0 || profileCandidates.length > 0 || groups.length > 0 || Boolean(wbModelRepairPlan) || wbModelRepairBusy
        const qualityBaseline = wbBaselines.find(baseline => baseline.id === wbQuality.id)
        const qualityStale = Boolean(qualityBaseline && qualityBaseline.activeRev !== wbQuality.rev)
        const qualityCheck = wbQuality.check || null
        const orphanReviews = Array.isArray(wbQuality.orphanReviews) ? wbQuality.orphanReviews : []
        return h(React.Fragment, null,
          h('div', { className: 'sbs-muted' }, `基线版本：${wbQuality.name} v${wbQuality.rev} · 漏解析条目 ${missing.length} · 未解析 ${unresolved.length} · 待归入人物档案 ${profileCandidates.length} · 重复项 ${groups.length} 组 · 同名多类型 ${sameName.length} 组 · 共享别名 ${sharedAliases.length} 个 · 条件组问题 ${conditionIssues.length} 处 · 角色视角问题 ${roleViewIssueCount} 条`),
          h('div', { className: 'sbs-muted' }, qualityCheck
            ? `上次检查：${WB_CHECK_KIND_LABEL[qualityCheck.kind] || qualityCheck.kind || '检查'} · ${formatLocalDateTime(qualityCheck.checkedAt)}（v${qualityCheck.rev}）`
            : '当前版本尚未检查。'),
          qualityStale ? h('div', { className: 'sbs-warning' }, `当前使用的基线版本已是 v${qualityBaseline.activeRev}，这里显示的是 v${wbQuality.rev} 的检查结果；请重新运行程序检查后再修复。`) : null,
          orphanReviews.length
            ? h('details', { className: 'sbs-details' },
              h('summary', null, `旧版处置记录 ${orphanReviews.length} 条`),
              h('div', { className: 'sbs-muted' }, '以下处置保存在当前版本中，对应的检查问题已不可恢复，仅保留供查阅，不会自动删除。'),
              orphanReviews.map(item => h('div', { className: 'sbs-subitem', key: item.id },
                h('div', null, `${item.id} · ${WB_ISSUE_STATUS_LABEL[item.status] || item.status || '待处理'}`),
                item.note ? h('div', { className: 'sbs-muted' }, `备注：${item.note}`) : null)))
            : null,
          h('details', { className: 'sbs-details' },
            h('summary', null, `检查问题（待处理 ${issueCount('open')} · 共 ${qualityIssues.length} 条）`),
            h('div', { className: 'sbs-actions' },
              WB_ISSUE_FILTERS.map(([value, label]) => h('button', {
                key: value,
                type: 'button',
                className: `sbs-btn${wbIssueFilter === value ? ' sbs-btn-primary' : ''}`,
                onClick: () => setWbIssueFilter(value),
              }, `${label} ${value === 'all' ? qualityIssues.length : issueCount(value)}`))),
            filteredIssues.length
              ? h(PagedList, {
                items: filteredIssues,
                resetKey: `${wbQuality.id}:${wbQuality.rev}:issues:${wbIssueFilter}`,
                emptyText: '当前筛选没有问题。',
                renderItem: issue => {
                  const status = issueStatusOf(issue)
                  const note = Object.hasOwn(wbIssueNotes, issue.id) ? wbIssueNotes[issue.id] : (issue.disposition?.note || '')
                  const editableTargets = (issue.targets || []).filter(target => target.editable && WB_EDIT_KINDS.includes(target.kind) && target.id)
                  const factTarget = editableTargets.find(target => target.kind === 'fact')
                  const entryTarget = (issue.targets || []).find(target => target.kind === 'entry')
                  const inlineTarget = wbEditDraft && wbEditDraft.origin === `issue:${issue.id}`
                    ? editableTargets.find(target => target.kind === wbEditDraft.kind && target.id === wbEditDraft.id)
                    : null
                  const inlineEditor = inlineTarget
                    ? renderInlineWorldbookEditor(
                      inlineTarget.kind,
                      { key: inlineTarget.id, id: inlineTarget.id },
                      { id: wbQuality.id, activeRev: wbQuality.rev },
                    )
                    : null
                  return h('details', { className: 'sbs-entry', key: issue.id },
                    h('summary', null, `${WB_ISSUE_SOURCE_LABEL[issue.source] || issue.source} · ${issue.title || '问题'} · ${WB_ISSUE_STATUS_LABEL[status] || status}`),
                    h('div', { className: 'sbs-entry-body' },
                      issue.description ? h('div', { className: 'sbs-text' }, issue.description) : null,
                      issue.evidence ? h('div', { className: 'sbs-muted' }, `依据：${issue.evidence}`) : null,
                      (issue.targets || []).length ? h('div', { className: 'sbs-muted' }, `相关记录：${issue.targets.map(target => target.label || target.id).join('、')}`) : null,
                      issue.suggestedAction ? h('div', { className: 'sbs-muted' }, `建议：${MODEL_ACTION_LABEL[issue.suggestedAction] || issue.suggestedAction}`) : null,
                      editableTargets.length && !inlineEditor
                        ? h('div', { className: 'sbs-actions' },
                          editableTargets.map(target => h('button', {
                            key: `${target.kind}:${target.id}`,
                            type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || qualityStale,
                            onClick: () => openIssueEditor(issue, target),
                          }, `编辑 ${target.label || target.id}`)))
                        : null,
                      inlineEditor,
                      issue.source === 'program' && issue.category === 'unresolved' && !editableTargets.length && entryTarget
                        ? h('div', { className: 'sbs-actions' },
                          h('button', {
                            type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || qualityStale,
                            onClick: () => openUnresolvedNewFact(issue),
                          }, '补录为手动事实'))
                        : null,
                      (issue.actions || []).includes('reclassify') && factTarget
                        ? h('div', { className: 'sbs-actions' },
                          h('button', {
                            type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || qualityStale,
                            onClick: () => reclassifyWorldbookProfiles([factTarget.id]),
                          }, '归入人物档案'))
                        : null,
                      (issue.actions || []).includes('reparse') && entryTarget
                        ? h('div', { className: 'sbs-actions' },
                          h('button', {
                            type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || qualityStale,
                            onClick: () => startWorldbookMissingRepair(wbQuality, [entryTarget.id]),
                          }, '补解析此条'))
                        : null,
                      h('div', { className: 'sbs-field-row' },
                        h('select', {
                          className: 'sbs-select', value: status, disabled: busy || wbQualityBusy || qualityStale,
                          onChange: event => reviewWorldbookIssue(issue, event.target.value, note),
                        }, WB_ISSUE_FILTERS.filter(([value]) => value !== 'all').map(([value, label]) => h('option', { key: value, value }, label))),
                        h('input', {
                          className: 'sbs-input', placeholder: '处理备注', value: note,
                          onChange: event => setWbIssueNotes(prev => ({ ...prev, [issue.id]: event.target.value })),
                        }),
                        h('button', {
                          type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || qualityStale,
                          onClick: () => reviewWorldbookIssue(issue, status, note),
                        }, '保存备注'))))
                },
              })
              : h('div', { className: 'sbs-empty' }, '当前筛选没有问题。')),
          h('details', { className: 'sbs-details' },
            h('summary', null, `漏解析条目（${missing.length}）`),
            h(PagedList, {
              items: missing,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:missing`,
              emptyText: '没有漏解析的启用条目。',
              renderItem: item => h('div', { className: 'sbs-subitem', key: item.ref },
                h('div', null, `${item.title} · ${item.ref} · ${item.chars} 字`),
                h('div', { className: 'sbs-actions' },
                  h('button', {
                    type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || wbModelRepairBusy || modelCheckRunning || qualityStale,
                    onClick: () => startWorldbookMissingRepair(wbQuality, [item.ref]),
                  }, '补解析此条'))),
            })),
          h('details', { className: 'sbs-details' },
            h('summary', null, `未解析报告（${unresolved.length}）`),
            h(PagedList, {
              items: unresolved,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:unresolved`,
              emptyText: '没有未解析记录；旧版本可能未保留清单。',
              renderItem: (item, index) => h('div', { className: 'sbs-subitem', key: `unresolved-${index}` },
                h('div', null, item?.reason || item?.text || '未解析记录'),
                item?.text ? h('div', { className: 'sbs-muted' }, item.text) : null),
            })),
          h('details', { className: 'sbs-details' },
            h('summary', null, `待归入人物档案（${profileCandidates.length}）`),
            h('div', { className: 'sbs-muted' }, '只迁移人物的基础信息、性格、能力、身份等直接属性；经历、出身与持有变化仍保留在事实中。'),
            h(PagedList, {
              items: profileCandidates,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:profile`,
              emptyText: '没有待归入人物档案的信息。',
              renderItem: item => {
                const inline = wbEditDraft && wbEditDraft.origin === `profileCandidate:${item.id}`
                  ? renderBaselineDraftForm()
                  : null
                return h('div', { className: 'sbs-subitem', key: item.id },
                  inline || h(React.Fragment, null,
                    h('div', null, `${item.title} · ${item.id}`),
                    h('div', { className: 'sbs-text' }, item.text || ''),
                    h('div', { className: 'sbs-muted' }, `原类别：事实 · 关联：${Array.isArray(item.entityRefs) && item.entityRefs.length ? item.entityRefs.join('、') : '—'}`),
                    h('div', { className: 'sbs-actions' },
                      h('button', {
                        type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || qualityStale,
                        onClick: () => openMemoryBaselineEditor(
                          { id: wbQuality.id, name: wbQuality.name, activeRev: wbQuality.rev },
                          'fact', { key: item.id, id: item.id }, wbQuality.rev,
                          { origin: `profileCandidate:${item.id}` },
                        ),
                      }, '编辑'),
                      h('button', {
                        type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || qualityStale,
                        onClick: () => reclassifyWorldbookProfiles([item.id]),
                      }, '归入人物档案'))))
              },
            })),
          h('details', { className: 'sbs-details' },
            h('summary', null, `同名跨类型实体（待判断，${sameName.length} 组）`),
            h('div', { className: 'sbs-muted' }, '同名不代表是同一实体；请核对说明和来源后再决定是否合并。'),
            h(PagedList, {
              items: sameName,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:samename`,
              emptyText: '没有同名跨类型的实体。',
              renderItem: (group, index) => h('details', { className: 'sbs-entry', key: `same-${index}` },
                h('summary', null, `${group.name} · ${group.count} 条`),
                h('div', { className: 'sbs-entry-body' },
                  (group.items || []).map((item, itemIndex) => h('div', { className: 'sbs-muted', key: `${item.key || 'entity'}-${itemIndex}` },
                    `${item.key}（${(item.types || [item.entityType]).map(type => TYPE_LABEL[type] || type).join('、')}）${item.note ? ` · 说明：${item.note}` : ''}`)),
                  h('div', { className: 'sbs-actions' },
                    h('button', {
                      type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || wbModelRepairBusy || modelCheckRunning || qualityStale,
                      onClick: () => mergeWorldbookMultiTypeGroup(group),
                    }, '合并此组')))),
            })),
          h('details', { className: 'sbs-details' },
            h('summary', null, `共享别名（${sharedAliases.length} 个）`),
            h(PagedList, {
              items: sharedAliases,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:aliases`,
              emptyText: '没有跨实体的共享别名。',
              renderItem: (group, index) => h('div', { className: 'sbs-subitem', key: `alias-${index}` },
                h('div', null, group.alias),
                h('div', { className: 'sbs-muted' }, (group.entities || []).map(entity => `${entity.key}（${entity.name}）`).join(' ｜ '))),
            })),
          h('details', { className: 'sbs-details' },
            h('summary', null, `条件变体组检查（${conditionIssues.length} 处）`),
            h('div', { className: 'sbs-muted' }, '只做本地结构检查，不调用模型：检查分支正文、条件、变量依赖、实体引用、来源和数据表。'),
            h(PagedList, {
              items: conditionIssues,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:condition-issues`,
              emptyText: '条件变体组没有发现结构问题。',
              renderItem: (item, index) => h('div', { className: 'sbs-subitem', key: `condition-issue-${index}` },
                h('div', null, `${item.groupTitle || item.groupId || '条件变体组'}${item.caseId ? ` · 分支 ${item.caseId}` : ''}：${item.issue}`),
                item.groupId ? h('div', { className: 'sbs-muted' }, `组标识：${item.groupId}${item.detail ? ` · ${item.detail}` : ''}`) : null),
            })),
          h('details', { className: 'sbs-details' },
            h('summary', null, `条件变量依赖（${variableDependencies.length} 条）`),
            h('div', { className: 'sbs-muted' }, '按变量汇总条件变体组的依赖，供后续条件判断参考。'),
            h(PagedList, {
              items: variableDependencies,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:variable-dependencies`,
              emptyText: '没有条件变量依赖记录。',
              renderItem: (item, index) => h('div', { className: 'sbs-subitem', key: `variable-dependency-${index}` },
                h('div', null, `${item.path || '—'}${item.kind ? ` · ${item.kind}` : ''}${item.dynamic ? ' · 动态' : ''}${item.fallback ? ' · 回退' : ''}${item.via?.length ? ` · 读取：${item.via.join('、')}` : ''}`),
                h('div', { className: 'sbs-muted' }, `所属条件组 ${item.groupCount ?? item.groups?.length ?? 0} 个${Array.isArray(item.groups) && item.groups.length ? `：${item.groups.map(group => group.title || group.id).join('、')}` : ''}`)),
            })),
          h('details', { className: 'sbs-details' },
            h('summary', null, `角色视角链接（待核对 ${roleViewIssueCount} 条 · 共 ${roleViewLinks.length} 条）`),
            h('div', { className: 'sbs-muted' }, '自动匹配只链接唯一目标；有多个同名目标时需在此选择要链接的条目，也可取消链接。'),
            h(PagedList, {
              items: roleViewLinks,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:role-view-links`,
              emptyText: '没有角色视角记录。',
              renderItem: view => {
                const currentValue = Object.hasOwn(wbRoleLinkDrafts, view.viewId)
                  ? wbRoleLinkDrafts[view.viewId]
                  : (view.targetKind && view.targetId ? `${view.targetKind}|${view.targetId}` : '')
                const options = [...(Array.isArray(view.candidates) ? view.candidates : [])]
                if (view.targetKind && view.targetId
                  && !options.some(candidate => candidate.kind === view.targetKind && candidate.id === view.targetId)) {
                  options.push({ kind: view.targetKind, id: view.targetId, title: view.targetTitle || view.targetId })
                }
                return h('div', { className: 'sbs-subitem', key: view.viewId || `${view.ownerRef}:${view.about}` },
                  h('div', null, `${view.ownerName || view.ownerRef} 知道「${view.about}」${view.issue === 'ambiguous' ? ' · 存在歧义' : view.issue === 'unlinked' ? ' · 未链接' : ''}`),
                  h('div', { className: 'sbs-muted' }, `当前：${view.targetKind
                    ? `${WB_TARGET_KIND_LABEL[view.targetKind] || view.targetKind} · ${view.targetTitle || view.targetId}`
                    : '未链接'}`),
                  h('div', { className: 'sbs-actions' },
                    h('select', {
                      className: 'sbs-input',
                      'aria-label': `角色视角目标：${view.about}`,
                      value: currentValue,
                      disabled: busy || wbQualityBusy || qualityStale,
                      onChange: event => setWbRoleLinkDrafts(prev => ({ ...prev, [view.viewId]: event.target.value })),
                    },
                      h('option', { value: '' }, '未链接（不指向共享条目）'),
                      options.map(candidate => h('option', {
                        key: `${candidate.kind}|${candidate.id}`,
                        value: `${candidate.kind}|${candidate.id}`,
                      }, `${WB_TARGET_KIND_LABEL[candidate.kind] || candidate.kind} · ${candidate.title || candidate.id}（${candidate.id}）`)))),
                )
              },
            }),
            h('div', { className: 'sbs-actions' },
              h('button', {
                type: 'button', className: 'sbs-btn sbs-btn-primary',
                disabled: busy || wbQualityBusy || qualityStale || !Object.keys(wbRoleLinkDrafts).length,
                onClick: applyWorldbookRoleLinks,
              }, '应用链接修改'))),
          h('details', { className: 'sbs-details' },
            h('summary', null, `重复项（${groups.length} 组）`),
            h(PagedList, {
              items: groups,
              resetKey: `${wbQuality.id}:${wbQuality.rev}:dupes`,
              emptyText: '没有同名重复项。',
              renderItem: (group, index) => h('details', { className: 'sbs-entry', key: `${group.kind}-${group.title}-${index}` },
                h('summary', null, `${kindLabel(group.kind)} · ${group.title} · ${group.count ?? group.items?.length ?? 0} 条`),
                h('div', { className: 'sbs-entry-body' },
                  (group.items || []).map((item, itemIndex) => h('div', { className: 'sbs-muted', key: `${item.id || 'item'}-${itemIndex}` },
                    `${item.id || '—'} · ${item.occurredAt || item.trigger || ''}${item.timeAnchor ? ` · 锚点：${item.timeAnchor}` : ''}`)))),
            })),
          false && modelCheck ? h('details', { className: 'sbs-details', open: true },
            h('summary', null, `模型检查候选判断（${modelJudgments.length} 条 · 问题 ${modelFindings.length} 条已列入检查问题）`),
            h('div', { className: 'sbs-muted' }, '模型检查只生成报告，不修改基线；问题可逐条处置或编辑相关记录。'),
            modelJudgments.length ? h('div', { className: 'sbs-muted' }, `候选判断（${modelJudgments.length}）`) : null,
            modelJudgments.length
              ? h(PagedList, {
                items: modelJudgments,
                resetKey: `${wbQuality.id}:${wbQuality.rev}:model-judgments`,
                emptyText: '没有候选判断。',
                renderItem: (item, index) => h('div', { className: 'sbs-subitem', key: `${item.kind || 'judgment'}-${index}` },
                  h('div', null, `${MODEL_JUDGMENT_LABEL[item.kind] || item.kind} · ${item.ref} · ${MODEL_DECISION_LABEL[item.decision] || item.decision}`),
                  h('div', { className: 'sbs-muted' }, item.reason || '')),
              }) : null,
          ) : null,
          false && h('div', { className: 'sbs-details sbs-repair-section' },
            h('div', { className: 'sbs-card-title' }, '修复操作'),
            h('div', { className: 'sbs-muted' }, '修复只生成新版本，原版本保留；模型修复需先生成预览并勾选确认。未勾选的项目会保留，可稍后修复或人工处理。'),
            hasRepairActions ? h('div', { className: 'sbs-actions' },
              canModelRepair ? h('button', {
                type: 'button', className: 'sbs-btn', disabled: busy || busyQuality || wbModelRepairBusy || modelCheckRunning || qualityStale || Boolean(wbModelRepairPlan),
                onClick: startWorldbookModelRepair,
              }, wbModelRepairBusy && !wbModelRepairPlan ? '生成预览中…' : '模型修复') : null,
              missing.length ? h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy || wbQualityBusy || wbModelRepairBusy || modelCheckRunning || qualityStale, onClick: () => startWorldbookMissingRepair(wbQuality) }, '补解析缺失条目') : null,
              profileCandidates.length ? h('button', { type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || wbModelRepairBusy || modelCheckRunning || qualityStale, onClick: reclassifyWorldbookProfiles }, '人物信息归入人物档案') : null,
              groups.length ? h('button', { type: 'button', className: 'sbs-btn', disabled: busy || wbQualityBusy || wbModelRepairBusy || modelCheckRunning || qualityStale, onClick: mergeWorldbookDuplicates }, '合并同名重复项') : null) : h('div', { className: 'sbs-empty' }, '当前没有可用的修复操作。'),
            wbModelRepairBusy ? h('div', { className: 'sbs-model-progress' },
              h('div', { className: 'sbs-muted' }, wbModelRepairPlan ? '正在应用所选修复…' : '正在生成模型修复预览，等待模型返回…'),
              h('div', {
                className: 'sbs-progress', role: 'progressbar', 'aria-label': '模型修复处理中', 'aria-busy': true,
              }, h('div', { className: 'sbs-progress-fill sbs-progress-indeterminate-fill' }))) : null,
            wbModelRepairPlan ? h('details', { className: 'sbs-details', open: true },
              h('summary', null, `模型修复预览（${modelPlanItems.length} 项，已选 ${modelSelectedCount} 项）`),
              h('div', { className: 'sbs-muted' }, '可修改每项修复内容，勾选后点击“确认应用所选修复”生成新版本，原版本保留。'),
              modelPlanItems.map(item => {
                const setChangeFields = (changeIndex, patch) => updateModelRepairItem(item.id, current => ({
                  ...current,
                  changes: (current.changes || []).map((change, index) => index === changeIndex
                    ? { ...change, fields: { ...(change.fields || {}), ...patch } }
                    : change),
                }))
                const fieldLabel = key => ({
                  title: '标题', text: '正文', note: '备注', validFrom: '开始时间', validTo: '结束时间',
                  relationType: '关系类型', uncertain: '存疑',
                }[key] || key)
                let editor = null
                if (item.type === 'merge_entities') {
                  editor = h('div', { className: 'sbs-field-row' },
                    h('div', { className: 'sbs-muted' }, `合并实体：${(item.keys || []).join(' ｜ ')}`),
                    h('select', {
                      className: 'sbs-select', value: item.primaryKey || '',
                      onChange: event => updateModelRepairItem(item.id, current => ({ ...current, primaryKey: event.target.value })),
                    }, (item.keys || []).map(key => h('option', { key, value: key }, `保留 ${key}`))))
                } else if (item.type === 'merge_duplicate_records') {
                  editor = h('div', { className: 'sbs-field-row' },
                    h('div', { className: 'sbs-muted' }, `合并记录：${(item.ids || []).join('、')}`),
                    h('select', {
                      className: 'sbs-select', value: item.primaryId || '',
                      onChange: event => updateModelRepairItem(item.id, current => ({ ...current, primaryId: event.target.value })),
                    }, (item.ids || []).map(id => h('option', { key: id, value: id }, `保留 ${id}`))))
                } else if (item.type === 'set_fact_categories') {
                  editor = h('div', null, (item.changes || []).map((change, changeIndex) => {
                    return h('div', { className: 'sbs-field-row', key: `${item.id}-${change.id}-${changeIndex}` },
                      h('span', { className: 'sbs-muted' }, change.id),
                      h('select', {
                        className: 'sbs-select', value: change.category || '',
                        onChange: event => updateModelRepairItem(item.id, current => ({
                          ...current,
                          changes: (current.changes || []).map((entry, index) => index === changeIndex ? { ...entry, category: event.target.value } : entry),
                        })),
                      }, ['fact', 'profile', 'relation'].map(value => h('option', { key: value, value }, FACT_LABEL[value] || value))))
                  }))
                } else if (item.type === 'update_fact') {
                  editor = h('div', null, (item.changes || []).map((change, changeIndex) => {
                    return h('div', { className: 'sbs-subitem', key: `${item.id}-${change.id}-${changeIndex}` },
                      h('div', { className: 'sbs-muted' }, change.id),
                      Object.entries(change.fields || {}).map(([key, value]) => {
                        const control = key === 'uncertain'
                          ? h('input', { type: 'checkbox', checked: Boolean(value), onChange: event => setChangeFields(changeIndex, { [key]: event.target.checked }) })
                          : key === 'text' || key === 'note'
                            ? h('textarea', { className: 'sbs-textarea', value: String(value ?? ''), onChange: event => setChangeFields(changeIndex, { [key]: event.target.value }) })
                            : h('input', { className: 'sbs-input', value: String(value ?? ''), onChange: event => setChangeFields(changeIndex, { [key]: event.target.value }) })
                        return h('label', { className: 'sbs-muted', key }, `${fieldLabel(key)}：`, control)
                      }))
                  }))
                } else if (item.type === 'update_condition_group') {
                  editor = h('div', null, (item.changes || []).map((change, changeIndex) => {
                    return h('div', { className: 'sbs-field-row', key: `${item.id}-${change.id}-${changeIndex}` },
                      h('span', { className: 'sbs-muted' }, change.id),
                      h('input', {
                        className: 'sbs-input', value: change.fields?.title ?? '', placeholder: '标题',
                        onChange: event => setChangeFields(changeIndex, { title: event.target.value }),
                      }),
                      h('label', { className: 'sbs-muted' },
                        h('input', {
                          type: 'checkbox', checked: change.fields?.uncertain === true,
                          onChange: event => setChangeFields(changeIndex, { uncertain: event.target.checked }),
                        }), ' 存疑'))
                  }))
                }
                return h('div', { className: 'sbs-subitem', key: item.id },
                  h('label', null,
                    h('input', {
                      type: 'checkbox',
                      checked: Boolean(wbModelRepairSelected[item.id]),
                      onChange: () => toggleWorldbookModelRepair(item.id),
                    }),
                    ` ${item.title || MODEL_REPAIR_LABEL[item.type] || item.type}`),
                  h('div', { className: 'sbs-muted' }, item.reason || ''),
                  editor)
              }),
              h('div', { className: 'sbs-actions' },
                h('button', {
                  type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy || wbModelRepairBusy || modelCheckRunning || qualityStale || !modelSelectedCount,
                  onClick: applyWorldbookModelRepair,
                }, wbModelRepairBusy ? '处理中…' : '确认应用所选修复'),
                h('button', { type: 'button', className: 'sbs-btn', disabled: wbModelRepairBusy, onClick: cancelWorldbookModelRepair }, '取消预览'))
            ) : null))
      }
      const renderWorldbookCheckCard = () => {
        const activeBaseline = (wbQuality && wbBaselines.find(baseline => baseline.id === wbQuality.id))
          || wbBaselines.find(baseline => baseline.activeRev)
          || null
        const target = activeBaseline
          ? { id: activeBaseline.id, name: activeBaseline.name, rev: activeBaseline.activeRev }
          : (wbQuality ? { id: wbQuality.id, name: wbQuality.name, rev: wbQuality.rev } : null)
        const job = wbAgentJob
        return h('div', { className: 'sbs-card' },
          h('div', { className: 'sbs-card-title' }, '检查与修复'),
          h('div', { className: 'sbs-muted' }, '「程序检查」为本地规则，不调用模型、不消耗额度；「检查与修复」会调用当前对局的后台模型，只生成草稿与逐条结论，确认后才会生成新版本。检查临时内容只防重启与切页丢失，不进入导出包。'),
          target
            ? h('div', { className: 'sbs-actions' },
              h('button', {
                type: 'button', className: 'sbs-btn',
                disabled: busy || wbQualityLoading || wbQualityBusy,
                onClick: () => checkWorldbookQuality(target),
              }, wbQualityLoading ? '正在程序检查…' : '程序检查'),
              h('button', {
                type: 'button', className: 'sbs-btn sbs-btn-primary',
                disabled: busy || wbAgentStarting || wbAgentJob?.status === 'running',
                onClick: () => startWorldbookAgent(target),
              }, wbAgentStarting ? '启动中…' : job?.status === 'failed' ? '重新检查与修复' : '检查与修复'),
              wbAgentSessionStale ? h('button', { type: 'button', className: 'sbs-btn', disabled: wbAgentBusy || busy, onClick: clearWorldbookAgentSession }, '清除失效会话') : null)
            : h('div', { className: 'sbs-empty' }, '还没有世界书基线。先导入世界书并确认解析，再进行检查与修复。'),
          renderWorldbookAgentPanel(),
          renderWorldbookQuality())
      }

      const wbParseState = wbDraft && wbParse && wbParse.draftId === wbDraft.draftId ? wbParse : null
      const wbParsing = wbParseState?.status === 'running'
      const wbPaused = wbParseState?.status === 'paused'
      const wbParsePhase = wbParseState?.phase || 'batches'
      const wbReconcileDone = Math.max(0, Number(wbParseState?.reconcileDone) || 0)
      const wbReconcileTotal = Math.max(0, Number(wbParseState?.reconcileTotal) || 0)
      const wbAgentStage = wbParseState?.agentStage || ''
      const wbAgentIssuesDone = Math.max(0, Number(wbParseState?.agentIssuesProcessed) || 0)
      const wbAgentIssuesTotal = Math.max(0, Number(wbParseState?.agentIssuesTotal) || 0)
      const wbAgentIssuesRemaining = Math.max(0, Number(wbParseState?.agentIssuesRemaining) || 0)
      const wbAgentBatches = Math.max(0, Number(wbParseState?.agentBatches) || 0)
      const wbAgentActions = Math.max(0, Number(wbParseState?.agentActions) || 0)
      const wbAgentFailedActions = Math.max(0, Number(wbParseState?.agentFailedActions) || 0)
      const wbParsePercent = (() => {
        if (wbParseState?.status === 'succeeded' || wbParsePhase === 'succeeded') return 100
        if (wbParsePhase === 'agent') {
          if (wbAgentStage === 'verify' || wbAgentStage === 'done') return 99
          const ratio = wbAgentIssuesTotal > 0 ? Math.min(1, wbAgentIssuesDone / wbAgentIssuesTotal) : 0
          return Math.min(99, Math.round(85 + ratio * 14))
        }
        if (wbParsePhase === 'reconcile') {
          const ratio = wbReconcileTotal > 0 ? Math.min(1, wbReconcileDone / wbReconcileTotal) : 0
          return Math.min(84, Math.round(70 + ratio * 14))
        }
        if (wbParsePhase === 'finalize') return 84
        const batchesTotal = Number(wbParseState?.batchesTotal) || 0
        const batchesDone = Number(wbParseState?.batchesDone) || 0
        return Math.min(70, Math.max(0, Math.round((batchesTotal > 0 ? batchesDone / batchesTotal : 0) * 70)))
      })()
      const wbReconcileText = wbReconcileTotal > 0 || wbReconcileDone > 0
        ? `${wbReconcileDone}/${wbReconcileTotal || '?'}`
        : '准备中'
      const wbAgentText = wbAgentIssuesTotal > 0 || wbAgentIssuesDone > 0
        ? `${wbAgentIssuesDone}/${wbAgentIssuesTotal || '?'} 条`
        : '准备中'
      const wbParseProgressText = wbParsePhase === 'reconcile'
        ? `正在跨批核对：${wbReconcileText} 批（${wbParsePercent}%）`
        : wbParsePhase === 'finalize'
          ? `正在整理解析结果（${wbParsePercent}%）`
          : wbParsePhase === 'agent'
            ? `正在 Agent 整理：问题 ${wbAgentText}${wbAgentIssuesRemaining ? ` · 待处理约 ${wbAgentIssuesRemaining} 条` : ''} · 批次 ${wbAgentBatches} · 动作 ${wbAgentActions}（失败 ${wbAgentFailedActions}）（${wbParsePercent}%）`
          : `正在解析：批次 ${wbParseState?.batchesDone || 0}/${wbParseState?.batchesTotal || 0} · 已处理 ${wbParseState?.entriesDone || 0}/${wbParseState?.entriesTotal || 0} 条（${wbParsePercent}%）${wbParseState?.concurrency ? ` · 同时 ${wbParseState.concurrency} 批` : ''}`
      const wbParsePausedText = wbParsePhase === 'reconcile'
        ? `解析已中断：跨批核对已完成 ${wbReconcileText} 批（${wbParsePercent}%）`
        : wbParsePhase === 'finalize'
          ? `解析已中断：正在整理解析结果（${wbParsePercent}%）`
          : wbParsePhase === 'agent'
            ? `解析已中断：Agent 整理问题 ${wbAgentText} · 批次 ${wbAgentBatches} · 动作 ${wbAgentActions}（${wbParsePercent}%）`
          : `解析已中断：批次已完成 ${wbParseState?.batchesDone || 0}/${wbParseState?.batchesTotal || 0} · 已处理 ${wbParseState?.entriesDone || 0}/${wbParseState?.entriesTotal || 0} 条（${wbParsePercent}%）`
      const wbParseStageIndex = wbParsePhase === 'reconcile'
        ? 1
        : wbParsePhase === 'agent'
          ? 3
          : (wbParsePhase === 'finalize' || wbParsePhase === 'succeeded' || wbParseState?.status === 'succeeded' ? 2 : 0)
      const wbParseFinished = wbParsePhase === 'succeeded' || wbParseState?.status === 'succeeded'
      const wbParseElapsed = wbParsing || wbParseState?.status === 'succeeded'
        ? formatDurationMs(wbParseState?.elapsedMs)
        : ''
      const wbParseBatchPercent = (() => {
        const total = Number(wbParseState?.batchesTotal) || 0
        const done = Number(wbParseState?.batchesDone) || 0
        return total > 0 ? Math.min(100, Math.round(done / total * 100)) : 0
      })()
      const wbParseReconcilePercent = wbReconcileTotal > 0 ? Math.min(100, Math.round(wbReconcileDone / wbReconcileTotal * 100)) : 0
      const wbParseStageLabel = wbParseFinished ? '完成' : ['批次解析', '跨批核对', '收尾合并', 'Agent 整理'][wbParseStageIndex]
      const wbDraftEntries = Array.isArray(wbDraft?.book?.entries) ? wbDraft.book.entries : []
      const wbEntryPageCount = Math.max(1, Math.ceil(wbDraftEntries.length / SBS_LIST_PAGE_SIZE))
      const wbEntryPageSafe = Math.min(Math.max(1, wbEntryPage), wbEntryPageCount)
      const wbEntryPageStart = (wbEntryPageSafe - 1) * SBS_LIST_PAGE_SIZE
      const wbEntryPageEntries = wbDraftEntries.slice(wbEntryPageStart, wbEntryPageStart + SBS_LIST_PAGE_SIZE)
      const goToWbEntryPage = value => {
        const page = Number(value)
        if (!Number.isInteger(page)) return
        setWbEntryPage(Math.min(wbEntryPageCount, Math.max(1, page)))
        setWbEntryPageJump('')
      }
      const wbModelCheckRunning = wbModelCheckJob?.status === 'running'
      const wbModelCheckPercent = Math.max(0, Math.min(100, Math.round(Number(wbModelCheckJob?.progress?.percent) || 0)))
      const wbModelCheckPhaseLabel = MODEL_PHASE_LABEL[wbModelCheckJob?.progress?.phase] || '准备数据'

      return h('div', { className: 'sbs-root sbs-panel' },
        h('style', null, CSS),
        h('div', { className: 'sbs-head' },
          h('h2', null, '沙盒记忆'),
          h('div', { className: 'sbs-toolbar' }, h('button', { type: 'button', className: 'sbs-btn', disabled: loading || busy, onClick: () => setRefreshToken(value => value + 1) }, '刷新'))),
        error ? h('div', { className: 'sbs-error' }, error)
          : notice ? h('div', { className: 'sbs-notice' }, notice) : null,
        loading ? h('div', { className: 'sbs-empty' }, '读取中…') : null,
        status && !status.ok
          ? h('div', { className: 'sbs-card' },
            h('div', { className: 'sbs-card-title' }, '当前环境缺少接口，沙盒记忆暂不可用'),
            h('div', { className: 'sbs-muted' }, `缺少：${(status.missing || []).join('、') || '未知'}。请更新 DSH Tavern；正文生成不受影响。`))
          : null,
        status?.ok && !loading
          ? h(React.Fragment, null,
            h('div', { className: 'sbs-tabs' }, TAB_GROUPS.map(group => h('button', {
              key: group.id, type: 'button',
              className: `sbs-tab${currentGroup.id === group.id ? ' sbs-tab-active' : ''}`,
              onClick: () => switchGroup(group.id),
            }, group.label))),
            currentGroup.leaves.length > 1
              ? h('div', { className: 'sbs-tabs sbs-subtabs' }, currentGroup.leaves.map(([id, label]) => tabButton(id, label)))
              : null,
            tab === 'entities' ? h('div', { className: 'sbs-panel' },
              renderLocalPendingBar(),
              renderHiddenLocalBar(),
              renderWorldbookPendingBar(),
              h('div', { className: 'sbs-toolbar' },
                h('button', {
                  type: 'button', className: 'sbs-btn', disabled: busy,
                  onClick: () => setEntityDraft({ ...EMPTY_ENTITY }),
                }, '新增实体')),
              renderMemoryFilterBar('entities', entityCounts),
              entityDraft && !entityDraft.id ? h(EntityForm, { draft: entityDraft, setDraft: setEntityDraft, onSubmit: saveEntity, onCancel: () => setEntityDraft(null), busy }) : null,
              ...entitySections) : null,
            tab === 'facts' ? h('div', { className: 'sbs-panel' },
              renderLocalPendingBar(),
              renderHiddenLocalBar(),
              renderWorldbookPendingBar(),
              h('div', { className: 'sbs-toolbar' },
                h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => addFactOrEvent('fact') }, '新增事实'),
                h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => addFactOrEvent('relation') }, '新增关系'),
                h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => addFactOrEvent('event') }, '新增事件')),
              (() => {
                const { visible, counts } = buildFactList()
                return h(React.Fragment, null,
                  renderMemoryFilterBar('facts', counts),
                  factDraft && !factDraft.id ? h(FactForm, { draft: factDraft, setDraft: setFactDraft, entities: activeEntities, onSubmit: saveFact, onCancel: () => setFactDraft(null), busy }) : null,
                  eventDraft && !eventDraft.id ? h(EventForm, { draft: eventDraft, setDraft: setEventDraft, entities: activeEntities, places, onSubmit: saveEvent, onCancel: () => setEventDraft(null), busy }) : null,
                  visible.length
                    ? h(PagedList, {
                      items: visible,
                      renderItem: entry => entry.type === 'manual-fact'
                        ? renderFact(entry.row)
                        : entry.type === 'wb-fact'
                          ? renderWbFact({ item: entry.item, baseline: entry.baseline })
                          : entry.type === 'manual-event'
                            ? renderEvent(entry.row)
                            : renderWbEvent({ item: entry.item, baseline: entry.baseline }),
                      resetKey: `${gameId}:${wbActiveKey}:${factKindFilter}:${factFilter}`,
                      emptyText: '没有匹配的事实、关系或事件。',
                    })
                    : h('div', { className: 'sbs-empty' }, factFilter ? '没有匹配的事实、关系或事件。' : '还没有事实、关系或事件。'))
              })()) : null,
            tab === 'worldbookRules' ? h('div', { className: 'sbs-panel' },
              renderLocalPendingBar(),
              renderHiddenLocalBar(),
              renderWorldbookPendingBar(),
              h('div', { className: 'sbs-toolbar' },
                h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openNewLocalStructuredEditor('storyRule') }, '新增规则')),
              h('div', { className: 'sbs-muted' }, '规则与机制：本局记录先进入待保存修改；世界书规则可编辑或隐藏（记为本局覆盖），仍可注入下一轮。'),
              renderMemoryFilterBar('worldbookRules', wbRuleCounts),
              renderLocalNewForm(['storyRule']),
              renderWorldbookSection('规则与机制', wbRuleVisible, renderRuleEntry, '世界书里没有规则与机制。')) : null,
            tab === 'worldbookSettings' ? h('div', { className: 'sbs-panel' },
              renderLocalPendingBar(),
              renderHiddenLocalBar(),
              renderWorldbookPendingBar(),
              h('div', { className: 'sbs-toolbar' },
                h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openNewLocalStructuredEditor('latentSetting') }, '新增条件设定'),
                h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => openNewLocalStructuredEditor('presetNode') }, '新增预设节点')),
              h('div', { className: 'sbs-muted' }, '条件与分支：本局记录先进入待保存修改；世界书的条件变体组、条件设定与预设节点可编辑或隐藏（记为本局覆盖）；条件变体组只能修改，不能新增或删除。'),
              renderMemoryFilterBar('worldbookSettings', wbSettingsCounts),
              renderLocalNewForm(['latentSetting', 'presetNode']),
              ...wbSettingsSections) : null,
            tab === 'history' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-muted' }, '这里管理人工记录的单条版本，可逐条恢复；世界书基线的整本版本在“世界书”页管理。'),
              h('div', { className: 'sbs-muted' }, `记录 ${historyEntries.length} 条`),
              historyList) : null,
            tab === 'operations' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-muted' }, '人工记录与世界书编辑的操作流水；世界书基线的版本在“世界书”页管理。'),
              h('div', { className: 'sbs-muted' }, `操作 ${operations.length} 条`),
              operations.length
                ? operations.map(operation => h('div', { className: 'sbs-muted', key: operation.seq }, `#${operation.seq} · ${formatLocalDateTime(operation.at)} · ${actionLabel(operation.action)} · ${operation.targetId} · ${operation.fromRev == null ? '—' : `v${operation.fromRev}`} → ${operation.toRev == null ? '—' : `v${operation.toRev}`}`))
                : h('div', { className: 'sbs-empty' }, '暂无操作记录。')) : null,
            tab === 'transfer' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, '导出当前对话的记忆'),
                h('div', { className: 'sbs-muted' }, '导出当前剧情线的记忆：全部记录、版本和操作历史，以及所有世界书基线。不含日志、备份、其他分支的内容和人物卡。'),
                h('div', { className: 'sbs-actions' },
                  h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: doExport }, busy ? '处理中…' : '生成导出'),
                  exportText ? h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: downloadExport }, '下载文件') : null,
                  exportText ? h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: copyExport }, '复制文本') : null),
                exportMeta
                  ? h('div', { className: 'sbs-muted' }, `导出内容：${exportMeta.records} 条记录 · ${exportMeta.versions} 个版本 · 世界书 ${exportMeta.worldbooks ?? 0} 本${exportMeta.characterCardName ? ` · 角色卡 ${exportMeta.characterCardName}` : ''}`)
                  : null,
                exportText
                  ? h('textarea', { className: 'sbs-textarea', readOnly: true, value: exportText, rows: 8 })
                  : null),
              h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, '导入并覆盖'),
                h('div', { className: 'sbs-muted' }, '选择导出文件或粘贴导出文本。导入会覆盖当前对话的沙盒记忆和已安装的世界书基线，并影响该对话的所有分支；导入前会自动备份。'),
                h('div', { className: 'sbs-actions' },
                  h('label', { className: 'sbs-btn' }, '选择文件',
                    h('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' }, onChange: pickImportFile })),
                  h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: doImport }, busy ? '处理中…' : '导入并覆盖')),
                h('textarea', { className: 'sbs-textarea', placeholder: '可在这里粘贴导出的内容', value: importText, onChange: event => setImportText(event.target.value) })),
              h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, '自动备份'),
                h('div', { className: 'sbs-actions' },
                  h('button', { type: 'button', className: 'sbs-btn', disabled: backupsLoading, onClick: loadBackups }, backupsLoading ? '读取中…' : '刷新备份')),
                backups.length
                  ? backups.map(backup => h('div', { className: 'sbs-subitem', key: backup.id },
                h('div', null, `${formatLocalDateTime(backup.at)} · ${backup.records} 条记录 · ${backup.versions} 个版本 · 世界书 ${backup.worldbooks ?? 0} 本`),
                    h('div', { className: 'sbs-actions' },
                      h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => restoreFromBackup(backup) }, '用此备份恢复'))))
                  : h('div', { className: 'sbs-empty' }, backupsLoading ? '读取中…' : '暂无自动备份。')),
              h('div', { className: 'sbs-muted' }, '导入、导出、恢复与备份的结果会记录在“日志”页。')) : null,
            tab === 'worldbook' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-muted' }, '这里可读取当前对局人物卡的世界书，也可从目录导入其他世界书；解析预览并确认后才会保存。世界书基线按来源跨对局共享，导入或修复会生成新版本，切换版本会影响所有使用该来源的对局。'),
              h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, '当前对局的世界书'),
                wbDirect?.card
                  ? h('div', { className: 'sbs-muted' }, `当前人物卡：${wbDirect.card.name || wbDirect.card.id || '—'}`)
                  : null,
                Array.isArray(wbDirect?.warnings) && wbDirect.warnings.length
                  ? h('div', { className: 'sbs-warning' }, wbDirect.warnings.join('；'))
                  : null,
                wbDirect === null
                  ? h('div', { className: 'sbs-empty' }, '尚未读取当前对局的世界书。')
                  : (wbDirect.books && wbDirect.books.length
                    ? wbDirect.books.map(book => h('div', { className: 'sbs-subitem', key: book.sourceKey },
                      h('div', null, `${book.name} · ${book.kind} · ${book.entryCount} 条（启用 ${book.enabledCount}）${book.fromSnapshot ? ' · 开局时读取' : ''}`),
                      h('div', { className: 'sbs-muted' }, `来源：${book.sourceKey}`),
                      h('div', { className: 'sbs-actions' },
                        h('button', { type: 'button', className: 'sbs-btn', disabled: busy || wbParsing, onClick: () => startWorldbookImport(book, true) }, '读取并解析'))))
                    : h('div', { className: 'sbs-empty' }, '当前对局没有可读取的世界书。')),
                h('div', { className: 'sbs-actions' },
                  h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: loadWorldbookSources }, '刷新可导入世界书'))),
              h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-actions' },
                  h('button', {
                    type: 'button', className: 'sbs-btn',
                    'aria-expanded': wbExtraOpen,
                    onClick: () => setWbExtraOpen(open => !open),
                  }, wbExtraOpen ? '收起其他世界书' : '导入其他世界书')),
                wbExtraOpen ? h(React.Fragment, null,
                  h('div', { className: 'sbs-muted' }, '当前对局角色卡之外的世界书：独立世界书和其他人物卡的内置世界书。'),
                  wbCatalog?.error ? h('div', { className: 'sbs-warning' }, wbCatalog.error) : null,
                  wbCatalog === null
                    ? h('div', { className: 'sbs-empty' }, '尚未读取世界书目录。')
                    : (wbOtherBooks.length
                      ? wbOtherBooks.map(row => h('div', { className: 'sbs-subitem', key: row.sourceKey },
                        h('div', null, `${row.name} · ${row.kind === 'standalone' ? '独立世界书' : `人物卡内置（${row.cardName || '—'}）`} · ${row.entryCount} 条（启用 ${row.enabledCount}）`),
                        h('div', { className: 'sbs-muted' }, `来源：${row.sourceKey}`),
                        h('div', { className: 'sbs-actions' },
                          h('button', { type: 'button', className: 'sbs-btn', disabled: busy || wbParsing, onClick: () => startWorldbookImport(row, false) }, '解析导入'))))
                      : h('div', { className: 'sbs-empty' }, '没有其他可导入的世界书。'))) : null),
              wbDraft ? h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, `待导入的世界书：${wbDraft.name || wbDraft.book?.name || '—'}（${wbDraft.sourceKey}）`),
                h('div', { className: 'sbs-muted' }, `${wbDraft.book?.entries?.length ?? 0} 条原条目，启用 ${(wbDraft.book?.entries || []).filter(entry => entry.enabled !== false).length} 条${wbDraft.fromSnapshot ? ' · 取自当前对局人物卡' : ''}`),
                wbParseState && (wbParsing || wbPaused || wbParseState.status === 'succeeded')
                  ? h('div', null,
                    h('div', { className: 'sbs-muted' }, wbParsing
                      ? wbParseProgressText
                      : wbPaused
                        ? wbParsePausedText
                        : `解析完成：${wbParseState.batchesDone}/${wbParseState.batchesTotal} 批 · ${wbParseState.entriesDone}/${wbParseState.entriesTotal} 条${wbAgentIssuesTotal ? ` · Agent 整理 ${wbAgentIssuesTotal} 条问题` : ''}`),
                    h('div', { className: 'sbs-progress-steps' },
                      ['批次解析', '跨批核对', '收尾合并', 'Agent 整理'].map((label, index) => h('span', {
                        key: label,
                        className: `sbs-progress-step${!wbParseFinished && index === wbParseStageIndex ? ' sbs-progress-step-active' : (wbParseFinished || index < wbParseStageIndex ? ' sbs-progress-step-done' : '')}`,
                      }, `${index + 1}. ${label}${!wbParseFinished && index === wbParseStageIndex ? '（当前）' : ''}`))),
                    h('div', { className: 'sbs-muted sbs-progress-detail' },
                      `当前阶段：${wbParseStageLabel} · 批次进度 ${wbParseState.batchesDone || 0}/${wbParseState.batchesTotal || 0}（${wbParseBatchPercent}%） · 条目进度 ${wbParseState.entriesDone || 0}/${wbParseState.entriesTotal || 0}${wbReconcileTotal ? ` · 跨批核对 ${wbReconcileDone || 0}/${wbReconcileTotal}（${wbParseReconcilePercent}%）` : ''}${wbAgentIssuesTotal || wbParsePhase === 'agent' ? ` · Agent 问题 ${wbAgentIssuesDone}/${wbAgentIssuesTotal || '?'} 条 · 动作 ${wbAgentActions}（失败 ${wbAgentFailedActions}）` : ''}${wbParseState.concurrency ? ` · 同时 ${wbParseState.concurrency} 批` : ''}${wbParseElapsed ? ` · 已用时 ${wbParseElapsed}` : ''}`),
                    h('div', { className: 'sbs-progress', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': wbParsePercent },
                      h('div', { className: 'sbs-progress-fill', style: { width: `${wbParsePercent}%` } })))
                  : null,
                wbPreview || wbParsing ? null
                  : wbPaused
                    ? h('div', { className: 'sbs-warning' }, '上次解析中断，进度已保留；点击“继续解析”才会继续，不会自动请求模型。')
                    : wbParseState?.status === 'failed'
                      ? h('div', { className: 'sbs-warning' }, `解析失败：${wbParseState.error || '未知错误'}。已保存的基线不受影响，可点“重新解析”重试。`)
                      : h('div', { className: 'sbs-warning' }, '尚无解析结果。解析失败不会影响已保存的基线。'),
                h('div', { className: 'sbs-actions' },
                  wbPreview ? null : h('button', { type: 'button', className: 'sbs-btn', disabled: busy || wbParsing, onClick: parseWorldbookDraft }, wbParsing ? '解析中…' : wbPaused ? '继续解析' : '重新解析'),
                  wbPreview ? h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy || wbParsing, onClick: commitWorldbook }, '确认导入') : null,
                  h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: cancelWorldbookDraft }, '取消导入')),
                h('details', { className: 'sbs-details' },
                  h('summary', null, `原条目（${wbDraftEntries.length}）`),
                  h('div', { className: 'sbs-pagination' },
                    h('div', { className: 'sbs-muted' }, `第 ${wbEntryPageSafe}/${wbEntryPageCount} 页 · 共 ${wbDraftEntries.length} 条`),
                    h('div', { className: 'sbs-actions' },
                      h('button', { type: 'button', className: 'sbs-btn', disabled: wbEntryPageSafe <= 1, onClick: () => goToWbEntryPage(1) }, '第一页'),
                      h('button', { type: 'button', className: 'sbs-btn', disabled: wbEntryPageSafe <= 1, onClick: () => goToWbEntryPage(wbEntryPageSafe - 1) }, '上一页'),
                      h('input', {
                        type: 'number',
                        className: 'sbs-input',
                        style: { width: '76px' },
                        min: 1,
                        max: wbEntryPageCount,
                        value: wbEntryPageJump,
                        placeholder: '页码',
                        'aria-label': '跳转页码',
                        onChange: event => setWbEntryPageJump(event.target.value),
                        onKeyDown: event => {
                          if (event.key !== 'Enter' || !wbEntryPageJump.trim()) return
                          event.preventDefault()
                          goToWbEntryPage(wbEntryPageJump)
                        },
                      }),
                      h('button', { type: 'button', className: 'sbs-btn', disabled: !wbEntryPageJump.trim(), onClick: () => goToWbEntryPage(wbEntryPageJump) }, '跳转'),
                      h('button', { type: 'button', className: 'sbs-btn', disabled: wbEntryPageSafe >= wbEntryPageCount, onClick: () => goToWbEntryPage(wbEntryPageSafe + 1) }, '下一页'),
                      h('button', { type: 'button', className: 'sbs-btn', disabled: wbEntryPageSafe >= wbEntryPageCount, onClick: () => goToWbEntryPage(wbEntryPageCount) }, '最后一页'))),
                  wbEntryPageEntries.map(entry => h('details', { className: 'sbs-entry', key: entry.ref },
                    h('summary', null, `${entry.enabled === false ? '停用' : '启用'} · ${entry.title || entry.comment || '（无标题）'} · ${entry.ref}`),
                    h('div', { className: 'sbs-entry-body' },
                      h('div', { className: 'sbs-muted' }, `键：${Array.isArray(entry.primaryKeys) && entry.primaryKeys.length ? entry.primaryKeys.join('、') : '—'}${Array.isArray(entry.secondaryKeys) && entry.secondaryKeys.length ? ` · 次键：${entry.secondaryKeys.join('、')}` : ''}`),
                      h('div', { className: 'sbs-text' }, entry.content || '')))))) : null,
              wbPreview ? h(React.Fragment, null,
                h('div', { className: 'sbs-card' },
                  h('div', { className: 'sbs-card-title' }, '解析预览（确认前可修改或删除）'),
                  h('div', { className: 'sbs-muted' }, worldbookCountsText(wbCounts)),
                  h('div', { className: 'sbs-muted' }, `报告：未解析 ${wbPreview.report?.unresolved?.length || 0} · 存疑 ${wbPreview.report?.uncertain?.length || 0} · 条件未触发 ${wbPreview.report?.conditionalUntriggered?.length || 0}`),
                  h('details', { className: 'sbs-details' },
                    h('summary', null, `按来源条目查看（启用 ${wbSourceTotals.entries ?? wbSourceRows.length} 条${(wbSourceTotals.withUnresolved ?? 0) ? ` · 有未解析 ${wbSourceTotals.withUnresolved}` : ''}）`),
                    h('div', { className: 'sbs-muted' }, `已产出 ${wbSourceTotals.covered ?? 0} 条 · 未覆盖 ${wbSourceTotals.missing ?? 0} 条 · 规则与结构 ${wbSourceTotals.nonMemory ?? 0} 条。先看每条启用条目的产出情况，展开可查看候选。`),
                    h(PagedList, {
                      items: wbSourceRows,
                      resetKey: `source-index:${wbDraft?.draftId || ''}`,
                      emptyText: '没有可查看的来源条目。',
                      renderItem: row => {
                        const sourceItems = wbSourceItemsFor(row.ref)
                        return h('details', { className: 'sbs-entry', key: row.ref },
                          h('summary', null, `${row.title || row.ref} · ${WB_SOURCE_STATUS_LABEL[row.status] || row.status || '—'}${row.kind ? ` · ${ENTRY_KIND_LABEL[row.kind] || row.kind}` : ''} · 未解析 ${row.unresolved || 0} · 存疑 ${row.uncertain || 0}`),
                          h('div', { className: 'sbs-entry-body' },
                            h('div', { className: 'sbs-muted' }, `实体 ${row.counts?.entities || 0} · 事实 ${row.counts?.facts || 0} · 事件 ${row.counts?.events || 0} · 角色视角 ${row.counts?.roleViews || 0} · 条件设定 ${row.counts?.latentSettings || 0} · 预设节点 ${row.counts?.presetNodes || 0} · 条件组 ${row.counts?.conditionGroups || 0} · 规则 ${row.counts?.rules || 0}`),
                            sourceItems.length
                              ? h('div', { className: 'sbs-text' }, sourceItems.map((text, index) => h('div', { key: `source-item-${index}` }, text)))
                              : h('div', { className: 'sbs-muted' }, '这条没有产出候选。')))
                      },
                    })),
                  h('details', { className: 'sbs-details' },
                    h('summary', null, '查看报告'),
                    h('pre', { className: 'sbs-pre' }, JSON.stringify({
                      unresolved: wbPreview.report?.unresolved || [],
                      uncertain: wbPreview.report?.uncertain || [],
                      conditionalUntriggered: wbPreview.report?.conditionalUntriggered || [],
                    }, null, 2)))),
                WB_CANDIDATE_GROUPS.map(([group, label]) => renderCandidateList(group, label)),
                h('details', { className: 'sbs-card sbs-details' },
                  h('summary', { className: 'sbs-card-title' }, `规则与机制（${(wbPreview.rules || []).length}）`),
                  h('div', { className: 'sbs-muted' }, '规则整条保留；运行规则不进入设定记忆。可直接编辑或删除；新增规则需填写标题、正文与来源条目。确认后可在基线中查看并注入下一轮。'),
                  h('div', { className: 'sbs-actions' },
                    h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: addRule }, '新增规则')),
                  h(PagedList, {
                    items: wbPreview.rules || [],
                    resetKey: wbDraft?.draftId || '',
                    emptyText: '本批没有规则与机制。',
                    renderItem: (rule, index) => {
                      const editing = wbRuleEditing && wbRuleEditing.index === index
                      return h('details', { className: 'sbs-entry', key: rule.id || `rule-${index}`, open: editing ? true : undefined },
                        h('summary', null, `${rule.kind === 'runtime' ? '运行规则' : '整条规则'} · ${rule.title || rule.id || '（无标题）'} · ${String(rule.text || '').length} 字${rule.trigger ? ` · 触发：${rule.trigger}` : ''}`),
                        h('div', { className: 'sbs-entry-body' },
                          editing
                            ? h(React.Fragment, null,
                              h('textarea', {
                                className: 'sbs-textarea',
                                rows: 10,
                                value: wbRuleEditing.text,
                                onChange: event => setWbRuleEditing(prev => prev ? { ...prev, text: event.target.value } : prev),
                              }),
                              h('div', { className: 'sbs-actions' },
                                h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: saveEditRule }, '保存'),
                                h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => setWbRuleEditing(null) }, '取消')))
                            : h(React.Fragment, null,
                              rule.text ? h('pre', { className: 'sbs-pre' }, rule.text) : h('div', { className: 'sbs-muted' }, '无正文'),
                              h('div', { className: 'sbs-actions' },
                                h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => startEditRule(index) }, '编辑'),
                                h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => deleteRule(index) }, '删除')))),
                      )
                    },
                  }))) : null,
              h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, '已导入的世界书基线版本'),
                h('div', { className: 'sbs-muted' }, '按来源跨对局共享；每个版本包含原条目、解析结果、规则与报告。切换版本会影响所有使用该来源的对局。'),
                h('div', { className: 'sbs-actions' },
                  h('button', { type: 'button', className: 'sbs-btn', disabled: wbBaselinesLoading, onClick: loadWorldbookBaselines }, wbBaselinesLoading ? '读取中…' : '刷新基线')),
                wbBaselines.length
                  ? wbBaselines.map(baseline => {
                    const { current: currentVersion, others: otherVersions } = splitBaselineVersions(baseline)
                    return h('div', { className: 'sbs-subitem', key: baseline.id },
                      h('div', null, `《${baseline.name}》 · 当前 v${baseline.activeRev} · ${baseline.sourceKey}`),
                      currentVersion
                        ? h('div', { className: 'sbs-version sbs-details sbs-muted' }, `当前版本 · v${currentVersion.rev} · ${formatLocalDateTime(currentVersion.at)} · 原条目 ${currentVersion.entries} 条 · 规则与机制 ${currentVersion.rules ?? 0} 条`)
                        : null,
                      otherVersions.length
                        ? h('details', { className: 'sbs-details' },
                          h('summary', { className: 'sbs-muted' }, `非当前版本（${otherVersions.length}）`),
                          otherVersions.map(version => h('details', {
                            className: 'sbs-version sbs-details',
                            key: `${baseline.id}-${version.rev}-${baseline.activeRev}`,
                          },
                          h('summary', { className: 'sbs-muted' }, `v${version.rev} · ${formatLocalDateTime(version.at)} · 原条目 ${version.entries} 条 · 规则与机制 ${version.rules ?? 0} 条`),
                          h('div', { className: 'sbs-actions' },
                            h('button', { type: 'button', className: 'sbs-btn', disabled: busy || wbAgentJob?.status === 'running' || wbAgentStarting || wbModelCheckRunning || wbModelRepairBusy, onClick: () => restoreWorldbookBaseline(baseline, version.rev) }, '回退到此基线版本')))))
                        : null)
                  })
                  : h('div', { className: 'sbs-empty' }, wbBaselinesLoading ? '读取中…' : '还没有导入过世界书。')),
              renderWorldbookPendingBar({ issueOnly: true }),
              renderWorldbookCheckCard(),
              h('details', { className: 'sbs-card sbs-details' },
                h('summary', { className: 'sbs-card-title' }, '解析设置'),
                h('div', { className: 'sbs-muted' }, '同时运行的模型请求数，默认 2。调高会更快，但可能触发限流；修改在下次解析生效。'),
                h('div', { className: 'sbs-field-row' },
                  h('label', { className: 'sbs-muted', htmlFor: 'sbs-wb-parse-concurrency' }, '解析并发数'),
                  h('select', {
                    id: 'sbs-wb-parse-concurrency',
                    className: 'sbs-input',
                    style: { maxWidth: '120px' },
                    value: String(wbParseConcurrency),
                    disabled: wbParseConcurrencySaving,
                    onChange: event => changeWorldbookParseConcurrency(Number(event.target.value)),
                  }, Array.from({ length: wbParseConcurrencyMax }, (_, index) => {
                    const value = index + 1
                    return h('option', { value: String(value), key: value }, String(value))
                  })),
                  wbParseConcurrencySaving ? h('span', { className: 'sbs-muted' }, '保存中…') : null),
                h('div', { className: 'sbs-muted' }, '单次请求的输入上限（粗略估算），默认 20K；数值越高批次越少，修改在下次解析生效。'),
                h('div', { className: 'sbs-field-row' },
                  h('label', { className: 'sbs-muted', htmlFor: 'sbs-wb-parse-budget' }, '单次请求输入上限（K token，估算）'),
                  h('input', {
                    id: 'sbs-wb-parse-budget',
                    type: 'number',
                    className: 'sbs-input',
                    style: { maxWidth: '120px' },
                    min: wbInputBudgetMin,
                    max: wbInputBudgetMax,
                    step: 1,
                    value: wbInputBudgetDraft,
                    disabled: wbInputBudgetSaving,
                    onChange: event => setWbInputBudgetDraft(event.target.value),
                    onKeyDown: event => {
                      if (event.key !== 'Enter') return
                      event.preventDefault()
                      changeWorldbookParseInputBudget()
                    },
                  }),
                  h('button', {
                    type: 'button',
                    className: 'sbs-btn',
                    disabled: wbInputBudgetSaving || Number(wbInputBudgetDraft) === wbInputBudget,
                    onClick: changeWorldbookParseInputBudget,
                  }, wbInputBudgetSaving ? '保存中…' : '保存')))
          ) : null,
            tab === 'baselineEdit' ? h('div', { className: 'sbs-panel' }, renderWorldbookBaselineEdit()) : null,
            tab === 'logEvents' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-actions' },
                h('button', { type: 'button', className: 'sbs-btn', disabled: logsLoading, onClick: loadLogs }, logsLoading ? '读取中…' : '刷新日志')),
              h('div', { className: 'sbs-muted' }, logs
                ? `操作事件 ${logs.events?.length || 0} 条；仅显示当前对话，重启后仍保留。`
                : '显示当前对话的操作事件。'),
              logs ? h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, '操作事件'),
                (logs.events || []).length
                  ? (logs.events || []).slice().reverse().map((item, index) => h('div', { className: 'sbs-subitem', key: `${item.at || ''}-${item.action || ''}-${index}` },
                    h('div', null, `${formatLocalDateTime(item.at)} · ${eventActionLabel(item.action)} · ${item.ok ? '成功' : '失败'}`),
                    h('div', { className: 'sbs-muted' }, item.error
                      ? `原因：${item.error}`
                      : (item.summary ? Object.entries(item.summary).map(([key, value]) => `${key}: ${value}`).join(' · ') : ''))))
                  : h('div', { className: 'sbs-empty' }, '暂无操作事件。')) : null) : null,
            tab === 'logs' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-actions' },
                h('button', { type: 'button', className: 'sbs-btn', disabled: logsLoading, onClick: loadLogs }, logsLoading ? '读取中…' : '刷新日志')),
              h('div', { className: 'sbs-muted' }, logs
                ? `运行日志 ${logEntries.length} 条；仅显示当前对话，重启后仍保留。`
                : '显示当前对话的运行日志。'),
              logs ? h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, '运行日志'),
                h('div', { className: 'sbs-actions' },
                  LOG_LEVELS.map(([value, label]) => h('button', {
                    key: value,
                    type: 'button',
                    className: `sbs-btn${logLevel === value ? ' sbs-btn-primary' : ''}`,
                    onClick: () => setLogLevel(value),
                  }, `${label} ${value === 'all' ? logEntries.length : logEntries.filter(item => item.level === value).length}`))),
                visibleLogs.length
                  ? visibleLogs.slice().reverse().map((item, index) => {
                    const level = LOG_LEVEL_LABEL[item.level] ? item.level : 'info'
                    return h('div', { className: 'sbs-subitem', key: `${item.at || ''}-${level}-${item.category || ''}-${index}` },
                      h('div', null, `${formatLocalDateTime(item.at)} `, h('span', { className: `sbs-badge sbs-log-level sbs-log-level-${level}` }, LOG_LEVEL_LABEL[level]),
                        ` · ${item.category || '日志'}${item.turn != null ? ` · 第 ${item.turn} 轮` : ''}`),
                      h('div', { className: 'sbs-muted' }, item.message || ''))
                  })
                  : h('div', { className: 'sbs-empty' }, logLevel === 'all' ? '暂无运行日志。' : '该等级暂无运行日志。')) : null) : null,
            tab === 'recalls' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-actions' },
                h('button', { type: 'button', className: 'sbs-btn', disabled: logsLoading, onClick: loadLogs }, logsLoading ? '读取中…' : '刷新日志')),
              h('div', { className: 'sbs-muted' }, logs
                ? `召回审计 ${logs.recalls?.length || 0} 条；仅显示当前对话，重启后仍保留。`
                : '显示当前对话的召回审计。'),
              logs ? h('div', { className: 'sbs-card' },
                h('div', { className: 'sbs-card-title' }, '召回审计'),
                (logs.recalls || []).length
                  ? (logs.recalls || []).slice().reverse().map((item, index) => h('details', { className: 'sbs-details', key: `${item.at || ''}-${item.turn ?? 'x'}-${index}` },
                    h('summary', null, `${formatLocalDateTime(item.at)} · 第 ${item.turn ?? '—'} 轮 · 版本 ${item.textVersion ?? '—'} · 命中实体 ${item.matchedEntities?.length || 0} · 入选 ${item.included?.length || 0} · 省略 ${item.omitted?.length || 0} · 输出 ${item.outputLength ?? 0} 字${item.error ? ' · 失败' : ''}`),
                    h('pre', { className: 'sbs-pre' }, JSON.stringify(formatRecallAuditForDisplay(item), null, 2))))
                  : h('div', { className: 'sbs-empty' }, '暂无召回审计。')) : null,
              h('details', { className: 'sbs-details' },
                h('summary', null, '最近一次召回（调试）'),
                h('div', { className: 'sbs-actions' }, h('button', { type: 'button', className: 'sbs-btn', disabled: debugLoading, onClick: loadDebug }, debugLoading ? '读取中…' : '刷新最近一次召回')),
                h('div', { className: 'sbs-muted' }, '只显示最近一次实际召回的记录；不写入记忆，重启后可能为空。'),
                debug ? h('pre', { className: 'sbs-pre' }, JSON.stringify(debug, null, 2)) : h('div', { className: 'sbs-empty' }, '还没有召回记录，发一轮消息后再看。'))) : null)
          : null)
    }

    return {
      name: PLUGIN,
      inject: ['tavernUi'],
      apply(ctx) {
        const ui = ctx?.tavernUi
        if (!ui || typeof ui.registerPanel !== 'function') return
        const supported = Number(ui.apiVersion) >= 2 && typeof ui.callHost === 'function'
        try {
          ui.registerPanel({
            id: 'sandbox-memory',
            title: '沙盒记忆',
            render: ({ gameId }) => supported
              ? h(Panel, { ui, gameId })
              : h('div', { className: 'sbs-root sbs-panel' },
                h('style', null, CSS),
                h('div', { className: 'sbs-card' },
                  h('div', { className: 'sbs-card-title' }, '当前环境缺少接口，沙盒记忆暂不可用'),
                  h('div', { className: 'sbs-muted' }, '需要 DSH Tavern 的侧栏面板与调用接口（第 2 版）；正文生成不受影响。'))),
          })
        } catch (error) {
          try { console.warn('[dsh-tavern-sandbox] 注册面板失败:', error?.message || error) } catch { /* ignore */ }
        }
      },
    }
  },
})
