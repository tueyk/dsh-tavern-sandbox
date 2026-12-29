// dsh-tavern-sandbox 浏览器侧：人工入口、历史回滚与召回调试。
// 数据读写都通过宿主处理器，不直接访问宿主数据文件。

window.__ModuleLoader__.load({
  id: 'dsh-tavern-sandbox',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement
    const PLUGIN = 'dsh-tavern-sandbox'
    const CATEGORIES = ['原动力', '长期目标', '倾向', '底线', '人格']
    const EMPTY_FACT = { id: '', baseRev: null, title: '', text: '', keys: '', constant: false, validFrom: '', validTo: '', note: '' }
    const EMPTY_PROFILE = { id: '', baseRev: null, name: '', aliases: '', category: '倾向', text: '', keys: '', constant: false }

    const call = (ui, path, args) => ui.callHost(`${PLUGIN}/${path}`, args)
    const errorText = error => String(error?.message || error || '未知错误')
    const splitKeys = value => String(value || '').split(/[,，\n]/).map(item => item.trim()).filter(Boolean)
    const joinKeys = values => (Array.isArray(values) ? values.join('、') : '')
    const kindLabel = kind => kind === 'fact' ? '世界事实／设定' : '人物档案'
    const actionLabel = action => ({ add: '新增', edit: '修改', retire: '删除', restore: '恢复' }[action] || action)
    const versionLabel = version => version.kind === 'fact'
      ? (version.data?.title || '（无标题）')
      : `${version.data?.character?.name || '（无名）'} · ${version.data?.category || ''}`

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
.sbs-check { flex-direction: row; align-items: center; gap: 6px; }
.sbs-check input { accent-color: currentColor; }
.sbs-empty { opacity: .7; padding: 10px 0; }
.sbs-error { color: #c73a3a; white-space: pre-wrap; }
.sbs-notice { color: #2e7d49; }
.sbs-pre { white-space: pre-wrap; word-break: break-word; background: color-mix(in srgb, currentColor 5%, transparent); border-radius: 6px; padding: 8px; max-height: 360px; overflow: auto; }
.sbs-details { border-top: 1px solid var(--dsw-alias-border-l2, color-mix(in srgb, currentColor 12%, transparent)); padding-top: 8px; }
.sbs-details summary { cursor: pointer; font-weight: 600; }
.sbs-version { border-left: 2px solid color-mix(in srgb, currentColor 18%, transparent); padding-left: 8px; margin-top: 6px; }
.sbs-badge { display: inline-block; border: 1px solid currentColor; border-radius: 999px; padding: 0 6px; font-size: 11px; opacity: .7; margin-left: 4px; }
`

    function FormField({ label, children }) {
      return h('label', { className: 'sbs-field' }, h('span', { className: 'sbs-label' }, label), children)
    }

    function FactForm({ draft, setDraft, onSubmit, onCancel, busy }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, draft.id ? '编辑世界事实／设定' : '新增世界事实／设定'),
        h(FormField, { label: '标题' }, h('input', { className: 'sbs-input', value: draft.title, required: true, onChange: event => set('title', event.target.value) })),
        h(FormField, { label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
        h(FormField, { label: '关键词（逗号或换行分隔；空着时只有常驻会命中）' }, h('input', { className: 'sbs-input', value: draft.keys, onChange: event => set('keys', event.target.value) })),
        h('div', { className: 'sbs-field-row' },
          h(FormField, { label: '故事内起（可空）' }, h('input', { className: 'sbs-input', value: draft.validFrom, onChange: event => set('validFrom', event.target.value) })),
          h(FormField, { label: '故事内止（可空）' }, h('input', { className: 'sbs-input', value: draft.validTo, onChange: event => set('validTo', event.target.value) }))),
        h(FormField, { label: '备注（可空）' }, h('input', { className: 'sbs-input', value: draft.note, onChange: event => set('note', event.target.value) })),
        h('label', { className: 'sbs-field sbs-check' }, h('input', { type: 'checkbox', checked: Boolean(draft.constant), onChange: event => set('constant', event.target.checked) }), '常驻（每次召回都带上）'),
        h('div', { className: 'sbs-actions' },
          h('button', { type: 'submit', className: 'sbs-btn sbs-btn-primary', disabled: busy }, busy ? '保存中…' : '保存'),
          h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: onCancel }, '取消')))
    }

    function ProfileForm({ draft, setDraft, onSubmit, onCancel, busy }) {
      const set = (key, value) => setDraft(prev => ({ ...prev, [key]: value }))
      return h('form', { className: 'sbs-form', onSubmit: event => { event.preventDefault(); onSubmit() } },
        h('div', { className: 'sbs-card-title' }, draft.id ? '编辑人物档案慢变量' : '新增人物档案慢变量'),
        h('div', { className: 'sbs-field-row' },
          h(FormField, { label: '角色名' }, h('input', { className: 'sbs-input', value: draft.name, required: true, onChange: event => set('name', event.target.value) })),
          h(FormField, { label: '别名（逗号或换行分隔）' }, h('input', { className: 'sbs-input', value: draft.aliases, onChange: event => set('aliases', event.target.value) }))),
        h(FormField, { label: '类别' }, h('select', { className: 'sbs-select', value: draft.category, onChange: event => set('category', event.target.value) }, CATEGORIES.map(category => h('option', { key: category, value: category }, category)))),
        h(FormField, { label: '内容' }, h('textarea', { className: 'sbs-textarea', value: draft.text, required: true, onChange: event => set('text', event.target.value) })),
        h(FormField, { label: '补充关键词（逗号或换行分隔）' }, h('input', { className: 'sbs-input', value: draft.keys, onChange: event => set('keys', event.target.value) })),
        h('label', { className: 'sbs-field sbs-check' }, h('input', { type: 'checkbox', checked: Boolean(draft.constant), onChange: event => set('constant', event.target.checked) }), '常驻（每次召回都带上）'),
        h('div', { className: 'sbs-actions' },
          h('button', { type: 'submit', className: 'sbs-btn sbs-btn-primary', disabled: busy }, busy ? '保存中…' : '保存'),
          h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: onCancel }, '取消')))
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
      const [tab, setTab] = React.useState('facts')
      const [factDraft, setFactDraft] = React.useState(null)
      const [profileDraft, setProfileDraft] = React.useState(null)
      const [debug, setDebug] = React.useState(null)
      const [debugLoading, setDebugLoading] = React.useState(false)

      React.useEffect(() => {
        let alive = true
        setLoading(true)
        setError('')
        setNotice('')
        setStatus(null)
        setStore(null)
        setMeta(null)
        setFactDraft(null)
        setProfileDraft(null)
        setDebug(null)
        ;(async () => {
          try {
            const nextStatus = await call(ui, 'status', {})
            if (!alive) return
            setStatus(nextStatus)
            if (!nextStatus?.ok) return
            const result = await call(ui, 'read', { gameId })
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
        setBusy(true)
        setError('')
        setNotice('')
        try {
          const result = await call(ui, path, args)
          if (result?.store) setStore(result.store)
          if (result?.meta) setMeta(result.meta)
          setNotice(message)
          return result
        } catch (failure) {
          setError(errorText(failure))
          return null
        } finally {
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
      const active = []
      for (const [id, record] of Object.entries(records)) {
        const version = Array.isArray(record.versions)
          ? record.versions.find(item => item.rev === record.activeRev)
          : null
        if (version) active.push({ id, ...version, activeRev: record.activeRev, record })
      }
      const facts = active.filter(item => item.kind === 'fact')
      const profiles = active.filter(item => item.kind === 'profileVariable')

      const editFact = row => {
        setTab('facts')
        setFactDraft({
          id: row.id,
          baseRev: row.activeRev,
          title: row.data?.title || '',
          text: row.data?.text || '',
          keys: joinKeys(row.data?.keys),
          constant: Boolean(row.data?.constant),
          validFrom: row.data?.validFrom || '',
          validTo: row.data?.validTo || '',
          note: row.data?.note || '',
        })
      }
      const editProfile = row => {
        setTab('profiles')
        setProfileDraft({
          id: row.id,
          baseRev: row.activeRev,
          name: row.data?.character?.name || '',
          aliases: joinKeys(row.data?.character?.aliases),
          category: row.data?.category || '倾向',
          text: row.data?.text || '',
          keys: joinKeys(row.data?.keys),
          constant: Boolean(row.data?.constant),
        })
      }

      const saveFact = async () => {
        if (!factDraft) return
        const args = {
          gameId,
          data: {
            title: factDraft.title,
            text: factDraft.text,
            keys: splitKeys(factDraft.keys),
            constant: Boolean(factDraft.constant),
            validFrom: factDraft.validFrom,
            validTo: factDraft.validTo,
            note: factDraft.note,
          },
        }
        if (factDraft.id) {
          args.id = factDraft.id
          args.baseRev = factDraft.baseRev
        }
        const result = await runWrite('save-fact', args, '世界事实／设定已保存')
        if (result) setFactDraft(null)
      }

      const saveProfile = async () => {
        if (!profileDraft) return
        const args = {
          gameId,
          data: {
            character: { name: profileDraft.name, aliases: splitKeys(profileDraft.aliases) },
            category: profileDraft.category,
            text: profileDraft.text,
            keys: splitKeys(profileDraft.keys),
            constant: Boolean(profileDraft.constant),
          },
        }
        if (profileDraft.id) {
          args.id = profileDraft.id
          args.baseRev = profileDraft.baseRev
        }
        const result = await runWrite('save-profile', args, '人物档案已保存')
        if (result) setProfileDraft(null)
      }

      const retire = async row => {
        if (typeof window.confirm === 'function' && !window.confirm(`删除“${versionLabel(row)}”？历史会保留，可从历史页恢复。`)) return
        const result = await runWrite('retire', { gameId, id: row.id, baseRev: row.activeRev }, '已删除，可在历史页恢复')
        if (!result) return
        if (factDraft?.id === row.id) setFactDraft(null)
        if (profileDraft?.id === row.id) setProfileDraft(null)
      }

      const restore = async (id, rev) => {
        const result = await runWrite('restore', { gameId, id, rev }, '已恢复到所选版本')
        if (result) {
          if (factDraft?.id === id) setFactDraft(null)
          if (profileDraft?.id === id) setProfileDraft(null)
        }
      }

      const tabButton = (id, label) => h('button', {
        key: id,
        type: 'button',
        className: `sbs-tab${tab === id ? ' sbs-tab-active' : ''}`,
        onClick: () => setTab(id),
      }, label)

      const factList = facts.length
        ? facts.map(row => h('div', { className: 'sbs-card', key: row.id },
          h('div', { className: 'sbs-card-title' }, row.data.title, row.data.constant ? h('span', { className: 'sbs-badge' }, '常驻') : null),
          h('div', { className: 'sbs-text' }, row.data.text),
          h('div', { className: 'sbs-muted' }, `来源：人工录入／场外设定 · 写入：${row.createdAt}${row.data.validFrom || row.data.validTo ? ` · 有效：${row.data.validFrom || '—'}～${row.data.validTo || '—'}` : ''}${row.data.note ? ` · 备注：${row.data.note}` : ''}`),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editFact(row) }, '编辑'),
            h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除'))))
        : h('div', { className: 'sbs-empty' }, '还没有人工世界事实或设定。')

      const profileList = profiles.length
        ? profiles.map(row => h('div', { className: 'sbs-card', key: row.id },
          h('div', { className: 'sbs-card-title' }, `${row.data.character?.name || '（无名）'} · ${row.data.category}`, row.data.constant ? h('span', { className: 'sbs-badge' }, '常驻') : null),
          h('div', { className: 'sbs-text' }, row.data.text),
          h('div', { className: 'sbs-muted' }, `来源：人工录入／场外设定 · 别名：${joinKeys(row.data.character?.aliases) || '无'} · 写入：${row.createdAt}`),
          h('div', { className: 'sbs-actions' },
            h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => editProfile(row) }, '编辑'),
            h('button', { type: 'button', className: 'sbs-btn sbs-btn-danger', disabled: busy, onClick: () => retire(row) }, '删除'))))
        : h('div', { className: 'sbs-empty' }, '还没有人物档案慢变量。')

      const historyEntries = Object.entries(records).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      const operations = Array.isArray(store?.manual?.operations) ? store.manual.operations.slice().reverse() : []

      const historyList = historyEntries.length
        ? historyEntries.map(([id, record]) => {
          const versions = Array.isArray(record.versions) ? record.versions.slice().reverse() : []
          const title = versions[0] ? versionLabel(versions[0]) : id
          return h('div', { className: 'sbs-card', key: id },
            h('div', { className: 'sbs-card-title' }, `${kindLabel(record.kind)} · ${title}`, h('span', { className: 'sbs-badge' }, record.activeRev == null ? '已删除' : '使用中')),
            h('div', { className: 'sbs-muted' }, `记录 ${id} · 共 ${versions.length} 个版本`),
            versions.map(version => h('div', { className: 'sbs-version', key: version.rev },
              h('div', { className: 'sbs-muted' }, `v${version.rev} · ${version.createdAt}${record.activeRev === version.rev ? ' · 当前版本' : ''}`),
              h('div', { className: 'sbs-text' }, version.data?.text || ''),
              record.activeRev === version.rev
                ? null
                : h('div', { className: 'sbs-actions' }, h('button', { type: 'button', className: 'sbs-btn', disabled: busy, onClick: () => restore(id, version.rev) }, '恢复此版本')))))
        })
        : h('div', { className: 'sbs-empty' }, '没有历史记录。')

      const panel = h('div', { className: 'sbs-panel' },
        h('style', null, CSS),
        h('div', { className: 'sbs-head' },
          h('h2', null, '沙盒记忆'),
          h('div', { className: 'sbs-toolbar' }, h('button', { type: 'button', className: 'sbs-btn', disabled: loading || busy, onClick: () => setRefreshToken(value => value + 1) }, '刷新'))),
        h('div', { className: 'sbs-muted' }, '首版只管理人工录入的世界事实／设定和人物档案慢变量；普通聊天不会写入。'),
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
            h('div', { className: 'sbs-tabs' }, tabButton('facts', '世界事实／设定'), tabButton('profiles', '人物档案'), tabButton('history', '历史与回滚'), tabButton('debug', '召回调试')),
            meta ? h('div', { className: 'sbs-muted' }, `整局数据 ${meta.bytes} / ${meta.maxBytes} 字节 · 召回预算 ${meta.recallBudget} 字`) : null,
            tab === 'facts' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-toolbar' }, h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: () => setFactDraft({ ...EMPTY_FACT }) }, '新增世界事实／设定')),
              factDraft ? h(FactForm, { draft: factDraft, setDraft: setFactDraft, onSubmit: saveFact, onCancel: () => setFactDraft(null), busy }) : null,
              factList) : null,
            tab === 'profiles' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-toolbar' }, h('button', { type: 'button', className: 'sbs-btn sbs-btn-primary', disabled: busy, onClick: () => setProfileDraft({ ...EMPTY_PROFILE }) }, '新增人物档案慢变量')),
              profileDraft ? h(ProfileForm, { draft: profileDraft, setDraft: setProfileDraft, onSubmit: saveProfile, onCancel: () => setProfileDraft(null), busy }) : null,
              profileList) : null,
            tab === 'history' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-muted' }, `记录 ${historyEntries.length} 条 · 操作 ${operations.length} 条`),
              historyList,
              h('details', { className: 'sbs-details' },
                h('summary', null, '操作历史'),
                operations.length
                  ? operations.map(operation => h('div', { className: 'sbs-muted', key: operation.seq }, `#${operation.seq} · ${operation.at} · ${actionLabel(operation.action)} · ${operation.targetId}${operation.toRev == null ? '' : ` → v${operation.toRev}`}`))
                  : h('div', { className: 'sbs-empty' }, '暂无操作记录。'))) : null,
            tab === 'debug' ? h('div', { className: 'sbs-panel' },
              h('div', { className: 'sbs-actions' }, h('button', { type: 'button', className: 'sbs-btn', disabled: debugLoading, onClick: loadDebug }, debugLoading ? '读取中…' : '刷新最近一次召回')),
              h('div', { className: 'sbs-muted' }, '这里只显示最近一次实际召回的记录；不写入整局数据，重启后可能为空。'),
              debug ? h('pre', { className: 'sbs-pre' }, JSON.stringify(debug, null, 2)) : h('div', { className: 'sbs-empty' }, '本轮尚未召回，发一轮消息后再看。')) : null)
          : null)
      return panel
    }

    return {
      name: PLUGIN,
      inject: ['tavernUi'],
      apply(ctx) {
        const ui = ctx?.tavernUi
        if (!ui || Number(ui.apiVersion) < 2) return
        if (typeof ui.registerPanel !== 'function') return
        try {
          ui.registerPanel({
            id: 'sandbox-memory',
            title: '沙盒记忆',
            render: ({ gameId }) => h(Panel, { ui, gameId }),
          })
        } catch (error) {
          try { console.warn('[dsh-tavern-sandbox] 注册面板失败:', error?.message || error) } catch { /* ignore */ }
        }
      },
    }
  },
})
