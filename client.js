// dsh-tavern-sandbox 浏览器侧：实体目录、人工事实／人物档案、历史回滚与召回调试。
// 数据读写都通过宿主处理器，不直接访问宿主数据文件。

window.__ModuleLoader__.load({
  id: 'dsh-tavern-sandbox',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const PLUGIN = 'dsh-tavern-sandbox'
    const CATEGORIES = ['原动力', '长期目标', '倾向', '底线', '人格']
    const ENTITY_TYPES = [['person', '人物'], ['place', '地点'], ['object', '物件'], ['organization', '组织']]
    const TYPE_LABEL = Object.fromEntries(ENTITY_TYPES)
    const EMPTY_ENTITY = { id: '', baseRev: null, entityType: 'person', name: '', aliases: '', note: '' }
    const EMPTY_FACT = { id: '', baseRev: null, title: '', text: '', entityRefs: [], validFrom: '', validTo: '', note: '' }
    const EMPTY_PROFILE = { id: '', baseRev: null, entityId: '', category: '倾向', text: '' }
    const CALL_ARGS_GUARD = 200 * 1024
    const DRAFT_CHUNK_CHARS = 32 * 1024

    const call = (ui, path, args) => ui.callHost(`${PLUGIN}/${path}`, args)
    const readStore = async (ui, gameId) => {
      const first = await call(ui, 'read', { gameId })
      if (first?.store) return first
      if (typeof first?.pageToken !== 'string' || !first.pageToken) throw new Error('宿主返回的读取结果无效')
      const chunks = []
      let offset = 0
      try {
        while (offset < first.length) {
          const part = await call(ui, 'read-chunk', { gameId, pageToken: first.pageToken, offset })
          if (typeof part?.chunk !== 'string' || !part.chunk.length) throw new Error('读取分页数据不完整')
          chunks.push(part.chunk)
          offset = Number.isFinite(Number(part.nextOffset)) ? Number(part.nextOffset) : offset + part.chunk.length
        }
      } finally {
        try { await call(ui, 'read-end', { gameId, pageToken: first.pageToken }) } catch { /* ignore */ }
      }
      let store
      try {
        store = JSON.parse(chunks.join(''))
      } catch {
        throw new Error('读取分页数据无法解析')
      }
      return { store, meta: first.meta }
    }
    const callWrite = async (ui, path, args) => {
      if (JSON.stringify(args).length <= CALL_ARGS_GUARD) return call(ui, path, args)
      const gameId = args?.gameId
      const started = await call(ui, 'draft-begin', { gameId })
      const draftId = started?.draftId
      if (typeof draftId !== 'string' || !draftId) throw new Error('宿主未返回草稿 ID')
      try {
        const staged = JSON.stringify({ action: path, args })
        for (let offset = 0; offset < staged.length; offset += DRAFT_CHUNK_CHARS) {
          await call(ui, 'draft-chunk', { gameId, draftId, chunk: staged.slice(offset, offset + DRAFT_CHUNK_CHARS) })
        }
        return await call(ui, 'draft-commit', { gameId, draftId })
      } catch (failure) {
        try { await call(ui, 'draft-cancel', { gameId, draftId }) } catch { /* ignore */ }
        throw failure
      }
    }
    const errorText = error => String(error?.message || error || '未知错误')
    const splitList = value => String(value || '').split(/[,，、\n]/).map(item => item.trim()).filter(Boolean)
    const joinList = values => (Array.isArray(values) ? values.join('、') : '')
    const kindLabel = kind => ({ entity: '实体', fact: '世界事实／设定', profileVariable: '人物档案', event: '事件', roleView: '角色视角' }[kind] || String(kind || ''))
    const actionLabel = action => ({ add: '新增', edit: '修改', retire: '删除', restore: '恢复' }[action] || action)

    const CSS = `
.sbs-panel { display: flex; flex-direction: column; gap: 12px; color: var(--dsw-alias-label-primary, inherit); font-size: 13px; }
.sbs-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.sbs-head h2 { margin: 0; font-size: 16px; }
.sbs-toolbar { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.sbs-tabs { display: flex; flex-wrap: wrap; gap: 6px; border-bottom: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 16%, transparent)); padding-bottom: 8px; }
.sbs-tab { border: 0; background: transparent; color: inherit; padding: 6px 10px; border-radius: 6px; cursor: pointer; opacity: .75; }
.sbs-tab-active { background: color-mix(in srgb, currentColor 10%, transparent); opacity: 1; font-weight: 600; }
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
.sbs-check { flex-direction: row; align-items: center; gap: 6px; }
.sbs-empty { opacity: .7; padding: 10px 0; }
.sbs-error { color: #c73a3a; white-space: pre-wrap; }
.sbs-notice { color: #2e7d49; }
.sbs-warning { color: #a35c00; font-size: 12px; }
.sbs-pre { white-space: pre-wrap; word-break: break-word; background: color-mix(in srgb, currentColor 5%, transparent); border-radius: 6px; padding: 8px; max-height: 360px; overflow: auto; }
.sbs-details { border-top: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 12%, transparent)); padding-top: 8px; }
.sbs-details summary { cursor: pointer; font-weight: 600; }
.sbs-version { border-left: 2px solid color-mix(in srgb, currentColor 18%, transparent); padding-left: 8px; margin-top: 6px; }
.sbs-badge { display: inline-block; border: 1px solid currentColor; border-radius: 999px; padding: 0 6px; font-size: 11px; opacity: .7; margin-left: 4px; }
`

    function Field({ label, children }) {
      return h('label', { className: 'sbs-field' }, h('span', null, label), children)
    }

    function FormActions({ busy, onCancel, label = '保存' }) {
      return h('div', { className: 'sbs-actions' },
        h('button', { type: 'submit', className: 'sbs-btn sbs-btn-primary', disabled: busy }, busy ? '保存中…' : label),
        h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: onCancel }, '取消'))
    }

    function EntityForm({ draft, setDraft, onSubmit, onCancel, busy }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, draft.id ? '编辑实体' : '新增实体'),
        h('div', { className: 'sbs-field-row' },
          h(Field, { label: '类型' }, h('select', { className: 'sbs-select', value: draft.entityType, onChange: event => set('entityType', event.target.value) },
            ENTITY_TYPES.map(([value, label]) => h('option', { key: value, value }, label)))),
          h(Field, { label: '名称' }, h('input', { className: 'sbs-input', value: draft.name, required: true, onChange: event => set('name', event.target.value) }))),
        h(Field, { label: '别名（逗号或换行分隔）' }, h('input', { className: 'sbs-input', value: draft.aliases, onChange: event => set('aliases', event.target.value) })),
        h(Field, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h(FormActions, { busy, onCancel }))
    }

    function FactForm({ draft, setDraft, entities, onSubmit, onCancel, busy }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, draft.id ? '编辑世界事实／设定' : '新增世界事实／设定'),
        h(Field, { label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
        h(Field, { label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
        h(Field, { label: '关联实体（可多选）；不选实体时只保存，不自动召回' },
          h('select', {
            className: 'sbs-select sbs-multi', multiple: true, size: Math.min(6, Math.max(2, entities.length)),
            value: draft.entityRefs,
            onChange: event => set('entityRefs', Array.from(event.target.selectedOptions).map(option => option.value)),
          }, entities.map(entity => h('option', { key: entity.id, value: entity.id }, `${entity.data.name}（${TYPE_LABEL[entity.data.entityType] || entity.data.entityType}）`)))),
        h('div', { className: 'sbs-field-row' },
          h(Field, { label: '故事内起（可空）' }, h('input', { className: 'sbs-input', value: draft.validFrom, onChange: event => set('validFrom', event.target.value) })),
          h(Field, { label: '故事内止（可空）' }, h('input', { className: 'sbs-input', value: draft.validTo, onChange: event => set('validTo', event.target.value) }))),
        h(Field, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h(FormActions, { busy, onCancel }))
    }

    function ProfileForm({ draft, setDraft, persons, onSubmit, onCancel, busy }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, draft.id ? '编辑人物档案慢变量' : '新增人物档案慢变量'),
        persons.length
          ? h(Field, { label: '人物实体' }, h('select', { className: 'sbs-select', value: draft.entityId, required: true, onChange: event => set('entityId', event.target.value) },
            h('option', { value: '' }, '请选择人物实体'),
            persons.map(entity => h('option', { key: entity.id, value: entity.id }, entity.data.name))))
          : h('div', { className: 'sbs-warning' }, '还没有人物实体，请先到“实体”页创建。'),
        h(Field, { label: '类别' }, h('select', { className: 'sbs-select', value: draft.category, onChange: event => set('category', event.target.value) },
          CATEGORIES.map(category => h('option', { key: category, value: category }, category)))),
        h(Field, { label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
        h(FormActions, { busy, onCancel }))
    }

    function Panel({ ui, gameId }) {
      const [status, setStatus] = React.useState(null)
      const [store, setStore] = React.useState(null)
      const [meta, setMeta] = React.useState(null)
      const [loading, setLoading] = React.useState(true)
      const [error, setError] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [refreshToken, setRefreshToken] = React.useState(0)
      const [tab, setTab] = React.useState('entities')
      const [entityDraft, setEntityDraft] = React.useState(null)
      const [factDraft, setFactDraft] = React.useState(null)
      const [profileDraft, setProfileDraft] = React.useState(null)
      const [debug, setDebug] = React.useState(null)
      const [debugLoading, setDebugLoading] = React.useState(false)
      const busyRef = React.useRef(false)

      React.useEffect(() => {
        let alive = true
        setLoading(true)
        setError('')
        setNotice('')
        setStatus(null)
        setStore(null)
        setMeta(null)
        setEntityDraft(null)
        setFactDraft(null)
        setProfileDraft(null)
        setDebug(null)
        ;(async () => {
          try {
            const nextStatus = await call(ui, 'status', {})
            if (!alive) return
            setStatus(nextStatus)
            if (!nextStatus?.ok) return
            const result = await readStore(ui, gameId)
            if (!alive) return
            setStore(result.store)
            setMeta(result.meta)
          } catch (failure) {
            if (alive) setError(errorText(failure))
          } finally {
            if (alive) setLoading(false)
          }
        })()
        return () => { alive = false }
      }, [gameId, ui, refreshToken])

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
            if (fresh?.meta) setMeta(fresh.meta)
          } catch (refreshFailure) {
            setError(`保存已成功，但刷新读取失败：${errorText(refreshFailure)}`)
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

      React.useEffect(() => {
        if (tab === 'debug' && status?.ok) loadDebug()
      }, [tab, gameId, status?.ok])

      const records = store?.manual?.records || {}
      const allVersions = version => Array.isArray(version?.versions)
        ? version.versions.filter(item => item && typeof item === 'object')
        : []
      const active = []
      for (const [id, record] of Object.entries(records)) {
        if (!record || typeof record !== 'object') continue
        const version = allVersions(record).find(item => item.rev === record.activeRev)
        if (version && version.data && typeof version.data === 'object') {
          active.push({ id, ...version, activeRev: record.activeRev, record })
        }
      }
      const activeEntities = active.filter(item => item.kind === 'entity')
      const facts = active.filter(item => item.kind === 'fact')
      const profiles = active.filter(item => item.kind === 'profileVariable')
      const persons = activeEntities.filter(item => item.data?.entityType === 'person')

      const entityName = id => {
        const current = activeEntities.find(item => item.id === id)
        if (current) return current.data?.name || id || '（未关联）'
        const record = records[id]
        const last = allVersions(record).at(-1)
        return last?.data?.name || id || '（未关联）'
      }

      const editEntity = row => {
        setTab('entities')
        setEntityDraft({ id: row.id, baseRev: row.activeRev, entityType: row.data.entityType, name: row.data.name, aliases: joinList(row.data.aliases), note: row.data.note || '' })
      }
      const editFact = row => {
        setTab('facts')
        setFactDraft({
          id: row.id, baseRev: row.activeRev, title: row.data.title, text: row.data.text,
          entityRefs: Array.isArray(row.data.entityRefs) ? row.data.entityRefs : [],
          validFrom: row.data.validFrom || '', validTo: row.data.validTo || '', note: row.data.note || '',
        })
      }
      const editProfile = row => {
        setTab('profiles')
        setProfileDraft({ id: row.id, baseRev: row.activeRev, entityId: row.data.entityId, category: row.data.category, text: row.data.text })
      }

      const saveEntity = async () => {
        if (!entityDraft) return
        const args = { gameId, data: { entityType: entityDraft.entityType, name: entityDraft.name, aliases: splitList(entityDraft.aliases), note: entityDraft.note } }
        if (entityDraft.id) Object.assign(args, { id: entityDraft.id, baseRev: entityDraft.baseRev })
        const result = await runWrite('save-entity', args, '实体已保存')
        if (result) setEntityDraft(null)
      }

      const saveFact = async () => {
        if (!factDraft) return
        const args = {
          gameId,
          data: { title: factDraft.title, text: factDraft.text, entityRefs: factDraft.entityRefs, validFrom: factDraft.validFrom, validTo: factDraft.validTo, note: factDraft.note },
        }
        if (factDraft.id) Object.assign(args, { id: factDraft.id, baseRev: factDraft.baseRev })
        const result = await runWrite('save-fact', args, '世界事实／设定已保存')
        if (result) setFactDraft(null)
      }

      const saveProfile = async () => {
        if (!profileDraft) return
        const args = { gameId, data: { entityId: profileDraft.entityId, category: profileDraft.category, text: profileDraft.text } }
        if (profileDraft.id) Object.assign(args, { id: profileDraft.id, baseRev: profileDraft.baseRev })
        const result = await runWrite('save-profile', args, '人物档案已保存')
        if (result) setProfileDraft(null)
      }

      const retire = async row => {
        const label = row.kind === 'entity' ? `实体“${row.data.name}”` : row.kind === 'fact' ? `事实“${row.data.title}”` : '人物档案条目'
        const warning = row.kind === 'entity'
          ? '关联的事实和人物档案不会删除，但在实体恢复前不会参与召回。'
          : '历史会保留，可从历史页恢复。'
        if (typeof window.confirm === 'function' && !window.confirm(`删除${label}？${warning}`)) return
        const result = await runWrite('retire', { gameId, id: row.id, baseRev: row.activeRev }, '已删除，可在历史页恢复')
        if (!result) return
        if (entityDraft?.id === row.id) setEntityDraft(null)
        if (factDraft?.id === row.id) setFactDraft(null)
        if (profileDraft?.id === row.id) setProfileDraft(null)
      }

      const restore = async (id, rev, baseRev) => {
        const result = await runWrite('restore', { gameId, id, rev, baseRev }, '已恢复到所选版本')
        if (result) {
          if (entityDraft?.id === id) setEntityDraft(null)
          if (factDraft?.id === id) setFactDraft(null)
          if (profileDraft?.id === id) setProfileDraft(null)
        }
      }

      const tabButton = (id, label) => h('button', { key: id, type: 'button', className: `sbs-tab${tab === id ? ' sbs-tab-active' : ''}`, onClick: () => setTab(id) }, label)

      const entityList = activeEntities.length
        ? activeEntities.map(row => h('div', { className: 'sbs-card', key: row.id },
          h('div', { className: 'sbs-card-title' }, `${TYPE_LABEL[row.data.entityType] || row.data.entityType} · ${row.data.name}`),
          h('div', { className: 'sbs-muted' }, `别名：${joinList(row.data.aliases) || '无'} · 来源：人工录入／场外设定${row.data.note ? ` · 备注：${row.data.note}` : ''}`),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editEntity(row) }, '编辑'),
            h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除'))))
        : h('div', { className: 'sbs-empty' }, '还没有实体。先建人物、地点、物件或组织，事实和人物档案才能按实体被召回。')

      const factList = facts.length
        ? facts.map(row => h('div', { className: 'sbs-card', key: row.id },
          h('div', { className: 'sbs-card-title' }, row.data.title),
          h('div', { className: 'sbs-text' }, row.data.text),
          h('div', { className: 'sbs-muted' }, `${Array.isArray(row.data.entityRefs) && row.data.entityRefs.length ? `关联实体：${row.data.entityRefs.map(entityName).join('、')}` : '未关联实体（只保存，不自动召回）'} · 来源：人工录入／场外设定${row.data.validFrom || row.data.validTo ? ` · 有效：${row.data.validFrom || '—'}～${row.data.validTo || '—'}` : ''}${row.data.note ? ` · 备注：${row.data.note}` : ''}`),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editFact(row) }, '编辑'),
            h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除'))))
        : h('div', { className: 'sbs-empty' }, '还没有世界事实或设定。')

      const profileList = profiles.length
        ? profiles.map(row => h('div', { className: 'sbs-card', key: row.id },
          h('div', { className: 'sbs-card-title' }, `${entityName(row.data.entityId)} · ${row.data.category}`),
          h('div', { className: 'sbs-text' }, row.data.text),
          h('div', { className: 'sbs-muted' }, '来源：人工录入／场外设定'),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editProfile(row) }, '编辑'),
            h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除'))))
        : h('div', { className: 'sbs-empty' }, '还没有人物档案慢变量。')

      const historyEntries = Object.entries(records)
        .filter(([, record]) => record && typeof record === 'object')
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      const operations = Array.isArray(store?.manual?.operations)
        ? store.manual.operations.filter(item => item && typeof item === 'object').slice().reverse()
        : []
      const historyTitle = version => {
        if (!version) return ''
        if (version.kind === 'entity') return version.data?.name || '（无名）'
        if (version.kind === 'fact') return version.data?.title || '（无标题）'
        if (version.kind === 'profileVariable') return `${entityName(version.data?.entityId)}（${version.data?.category || ''}）`
        return ''
      }
      const historyList = historyEntries.length
        ? historyEntries.map(([id, record]) => {
          const versions = allVersions(record).slice().reverse()
          return h('div', { className: 'sbs-card', key: id },
            h('div', { className: 'sbs-card-title' }, `${kindLabel(record.kind)} · ${historyTitle(versions[0])}`, h('span', { className: 'sbs-badge' }, record.activeRev == null ? '已删除' : '使用中')),
            h('div', { className: 'sbs-muted' }, `记录 ${id} · 共 ${versions.length} 个版本`),
            versions.map(version => h('div', { className: 'sbs-version', key: version.rev },
              h('div', { className: 'sbs-muted' }, `v${version.rev} · ${version.createdAt}${record.activeRev === version.rev ? ' · 当前版本' : ''}`),
              h('div', { className: 'sbs-text' }, version.data?.text || (version.kind === 'entity' ? `${TYPE_LABEL[version.data?.entityType] || version.data?.entityType} · ${version.data?.name || ''}` : '')),
              record.activeRev === version.rev ? null : h('div', { className: 'sbs-actions' }, h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => restore(id, version.rev, record.activeRev) }, '恢复此版本')))))
        })
        : h('div', { className: 'sbs-empty' }, '没有历史记录。')

      const tabs = [
        ['entities', '实体'], ['facts', '世界事实／设定'], ['profiles', '人物档案'], ['history', '历史与回滚'], ['debug', '召回调试'],
      ]

      return h('div', { className: 'sbs-panel' },
        h('style', null, CSS),
        h('div', { className: 'sbs-head' },
          h('h2', null, '沙盒记忆'),
          h('div', { className: 'sbs-toolbar' }, h('button', { type: 'button', className: 'sbs-btn', disabled: loading || busy, onClick: () => setRefreshToken(value => value + 1) }, '刷新'))),
        h('div', { className: 'sbs-muted' }, '首版只管理人工录入的实体、世界事实／设定和人物档案慢变量；普通聊天不会写入。'),
        h('div', { className: 'sbs-muted' }, '使用 SillyTavern 兼容请求模式时，轮次注入不会生效；这不是插件错误。'),
        error ? h('div', { className: 'sbs-error' }, error) : null,
        notice ? h('div', { className: 'sbs-notice' }, notice) : null,
        loading ? h('div', { className: 'sbs-empty' }, '读取中…') : null,
        status && !status.ok
          ? h('div', { className: 'sbs-card' },
            h('div', { className: 'sbs-card-title' }, '当前宿主缺少接口，沙盒记忆暂不可用'),
            h('div', { className: 'sbs-muted' }, `缺少：${(status.missing || []).join('、') || '未知'}。需要 DSH Tavern 的整局数据、历史读取和轮次注入接口；正文生成仍可继续。`))
          : null,
        status?.ok && !loading
          ? h(React.Fragment, null,
            h('div', { className: 'sbs-tabs' }, tabs.map(([id, label]) => tabButton(id, label))),
            meta ? h('div', { className: 'sbs-muted' }, `整局数据 ${meta.bytes} 字节 · 召回预算 ${meta.recallBudget} 字`) : null,
            tab === 'entities' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-toolbar' }, h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: () => setEntityDraft({ ...EMPTY_ENTITY }) }, '新增实体')),
              entityDraft ? h(EntityForm, { draft: entityDraft, setDraft: setEntityDraft, onSubmit: saveEntity, onCancel: () => setEntityDraft(null), busy }) : null,
              entityList) : null,
            tab === 'facts' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-toolbar' }, h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: () => setFactDraft({ ...EMPTY_FACT }) }, '新增世界事实／设定')),
              factDraft ? h(FactForm, { draft: factDraft, setDraft: setFactDraft, entities: activeEntities, onSubmit: saveFact, onCancel: () => setFactDraft(null), busy }) : null,
              factList) : null,
            tab === 'profiles' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-toolbar' }, h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: () => setProfileDraft({ ...EMPTY_PROFILE }) }, '新增人物档案慢变量')),
              profileDraft ? h(ProfileForm, { draft: profileDraft, setDraft: setProfileDraft, persons, onSubmit: saveProfile, onCancel: () => setProfileDraft(null), busy }) : null,
              profileList) : null,
            tab === 'history' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-muted' }, `记录 ${historyEntries.length} 条 · 操作 ${operations.length} 条`),
              historyList,
              h('details', { className: 'sbs-details' },
                h('summary', null, '操作历史'),
                operations.length
                  ? operations.map(operation => h('div', { className: 'sbs-muted', key: operation.seq }, `#${operation.seq} · ${operation.at} · ${actionLabel(operation.action)} · ${operation.targetId} · ${operation.fromRev == null ? '—' : `v${operation.fromRev}`} → ${operation.toRev == null ? '—' : `v${operation.toRev}`}`))
                  : h('div', { className: 'sbs-empty' }, '暂无操作记录。'))) : null,
            tab === 'debug' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-actions' }, h('button', { type: 'button', className: 'sbs-btn', disabled: debugLoading, onClick: loadDebug }, debugLoading ? '读取中…' : '刷新最近一次召回')),
              h('div', { className: 'sbs-muted' }, '这里只显示最近一次实际召回的记录；不写入整局数据，重启后可能为空。'),
              debug ? h('pre', { className: 'sbs-pre' }, JSON.stringify(debug, null, 2)) : h('div', { className: 'sbs-empty' }, '本轮尚未召回，发一轮消息后再看。')) : null)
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
              : h('div', { className: 'sbs-panel' },
                h('style', null, CSS),
                h('div', { className: 'sbs-card' },
                  h('div', { className: 'sbs-card-title' }, '当前宿主缺少接口，沙盒记忆暂不可用'),
                  h('div', { className: 'sbs-muted' }, '需要 DSH Tavern 的侧栏面板与宿主调用接口（tavernUi 第 2 版）；正文生成仍可继续。'))),
          })
        } catch (error) {
          try { console.warn('[dsh-tavern-sandbox] 注册面板失败:', error?.message || error) } catch { /* ignore */ }
        }
      },
    }
  },
})
