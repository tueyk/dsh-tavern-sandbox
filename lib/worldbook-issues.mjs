// 世界书检查问题工作台：把程序检查与模型检查的结果整理为同一套问题条目。

export const ISSUE_STATUSES = Object.freeze(['open', 'resolved', 'ignored', 'falsePositive', 'deferred'])

const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value))
const isPlainObject = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const str = value => typeof value === 'string' ? value : (value === undefined || value === null ? '' : String(value))
const lower = value => str(value).trim().toLowerCase()

const EDITABLE_TARGET_KINDS = new Set([
  'entity', 'fact', 'event', 'roleView', 'latentSetting', 'presetNode', 'conditionGroup', 'rule',
])

function hashText(text) {
  let hash = 2166136261
  for (const ch of String(text ?? '')) {
    hash ^= ch.codePointAt(0)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function makeTargets(labelOf, kind, ids) {
  const out = []
  const seen = new Set()
  for (const raw of Array.isArray(ids) ? ids : [ids]) {
    const id = str(raw).trim()
    if (!id || seen.has(`${kind}:${id}`)) continue
    seen.add(`${kind}:${id}`)
    const target = { kind, id, label: labelOf(kind, id) || id }
    if (EDITABLE_TARGET_KINDS.has(kind)) target.editable = true
    out.push(target)
  }
  return out
}

function targetLabeler(parsed) {
  return (kind, id) => {
    if (kind === 'entity') {
      const entity = (parsed.entities || []).find(item => item?.key === id)
      return entity?.name || id
    }
    const collection = {
      fact: 'facts', event: 'events', roleView: 'roleViews',
      latentSetting: 'latentSettings', presetNode: 'presetNodes', conditionGroup: 'conditionGroups',
    }[kind]
    if (collection) {
      const item = (parsed[collection] || []).find(record => record?.id === id)
      return item?.title || item?.about || item?.name || id
    }
    if (kind === 'rule') return id
    return id
  }
}

function addUniqueId(issues, id) {
  let candidate = id
  let suffix = 2
  const used = new Set(issues.map(issue => issue.id))
  while (used.has(candidate)) candidate = `${id}:${suffix++}`
  return candidate
}

function dispositionOf(reviews, id) {
  const raw = isPlainObject(reviews?.[id]) ? reviews[id] : null
  return {
    status: raw && ISSUE_STATUSES.includes(raw.status) ? raw.status : 'open',
    note: raw ? str(raw.note) : '',
    updatedAt: raw ? str(raw.updatedAt) : '',
  }
}

export function buildWorldbookIssues({ parsed = {}, quality = {}, modelCheck = null, reviews = {} } = {}) {
  const labelOf = targetLabeler(parsed)
  const issues = []
  const push = (issue) => {
    const id = addUniqueId(issues, issue.id)
    issues.push({
      ...issue,
      id,
      actions: Array.isArray(issue.actions) ? issue.actions : [],
      targets: Array.isArray(issue.targets) ? issue.targets : [],
      disposition: dispositionOf(reviews, id),
    })
  }

  // 模型检查的 findings 优先呈现，便于先处理语义问题。
  for (const finding of Array.isArray(modelCheck?.findings) ? modelCheck.findings : []) {
    if (!isPlainObject(finding)) continue
    const category = str(finding.category) || 'other'
    const targets = [
      ...makeTargets(labelOf, 'entity', finding.relatedEntityKeys),
      ...makeTargets(labelOf, 'fact', finding.relatedFactIds),
      ...makeTargets(labelOf, 'event', finding.relatedEventIds),
      ...makeTargets(labelOf, 'conditionGroup', finding.relatedConditionGroupIds),
    ]
    const targetSeed = targets.map(target => `${target.kind}:${target.id}`).sort().join('|')
    const seed = targetSeed || `${str(finding.title)}|${str(finding.description)}`
    const base = `model:${category}:${hashText(seed)}`
    push({
      id: base,
      source: 'model',
      kind: 'model_finding',
      category,
      severity: str(finding.severity) || 'medium',
      title: str(finding.title) || '模型检查问题',
      description: str(finding.description),
      evidence: str(finding.evidence),
      suggestedAction: str(finding.suggestedAction),
      targets,
      actions: targets.some(target => target.editable) ? ['edit'] : [],
    })
  }

  for (const item of Array.isArray(quality.missingEntries) ? quality.missingEntries : []) {
    const ref = str(item?.ref)
    if (!ref) continue
    push({
      id: `program:missing:${ref}`,
      source: 'program',
      kind: 'missing_entry',
      category: 'missing_entry',
      title: `漏解析条目：${str(item?.title) || ref}`,
      description: `启用条目尚未产出解析结果（${Number(item?.chars) || 0} 字）`,
      evidence: ref,
      targets: [{ kind: 'entry', id: ref, label: str(item?.title) || ref }],
      actions: ['reparse'],
    })
  }

  for (const item of Array.isArray(quality.unresolved) ? quality.unresolved : []) {
    const text = str(item?.text) || str(item?.reason) || '未解析记录'
    const reason = str(item?.reason)
    const sources = Array.isArray(item?.sources) ? item.sources.map(String) : []
    const seed = `${text}|${reason}|${sources.join(',')}`
    const linkedTargets = []
    const linkedSeen = new Set()
    const addLinkedTarget = (kind, id) => {
      if (!id || linkedSeen.has(`${kind}:${id}`) || linkedTargets.length >= 8) return
      linkedSeen.add(`${kind}:${id}`)
      const target = { kind, id, label: labelOf(kind, id) || id }
      if (EDITABLE_TARGET_KINDS.has(kind)) target.editable = true
      linkedTargets.push(target)
    }
    const searchable = `${text}\n${reason}`
    for (const entity of Array.isArray(parsed.entities) ? parsed.entities : []) {
      if (entity?.key && searchable.includes(entity.key)) addLinkedTarget('entity', entity.key)
    }
    for (const [collection, kind] of [
      ['facts', 'fact'], ['events', 'event'], ['roleViews', 'roleView'],
      ['latentSettings', 'latentSetting'], ['presetNodes', 'presetNode'], ['conditionGroups', 'conditionGroup'],
    ]) {
      for (const record of Array.isArray(parsed[collection]) ? parsed[collection] : []) {
        if (record?.id && searchable.includes(record.id)) addLinkedTarget(kind, record.id)
      }
    }
    const sourceSet = new Set(sources)
    if (sourceSet.size) {
      for (const [collection, kind] of [
        ['entities', 'entity'], ['facts', 'fact'], ['events', 'event'], ['roleViews', 'roleView'],
        ['latentSettings', 'latentSetting'], ['presetNodes', 'presetNode'], ['conditionGroups', 'conditionGroup'],
      ]) {
        for (const record of Array.isArray(parsed[collection]) ? parsed[collection] : []) {
          const recordSources = Array.isArray(record?.sources) ? record.sources : []
          if (recordSources.some(ref => sourceSet.has(String(ref)))) {
            addLinkedTarget(kind, kind === 'entity' ? record.key : record.id)
          }
        }
      }
    }
    push({
      id: `program:unresolved:${hashText(seed)}`,
      source: 'program',
      kind: 'unresolved',
      category: 'unresolved',
      title: `未解析：${text.slice(0, 120)}`,
      description: reason || '未解析记录',
      evidence: sources.join('、'),
      targets: linkedTargets.length ? linkedTargets : sources.map(ref => ({ kind: 'entry', id: ref, label: ref })),
      actions: linkedTargets.some(target => target.editable) ? ['edit'] : [],
    })
  }

  for (const item of Array.isArray(quality.characterProfileFacts) ? quality.characterProfileFacts : []) {
    const id = str(item?.id)
    if (!id) continue
    push({
      id: `program:profile:${id}`,
      source: 'program',
      kind: 'profile_candidate',
      category: 'profile_candidate',
      title: `人物档案候选：${str(item?.title) || id}`,
      description: '此条事实可能更适合放入人物档案。',
      evidence: Array.isArray(item?.sources) ? item.sources.join('、') : '',
      targets: makeTargets(labelOf, 'fact', id),
      actions: ['edit', 'reclassify'],
    })
  }

  for (const group of Array.isArray(quality.sameNameEntities) ? quality.sameNameEntities : []) {
    const keys = (Array.isArray(group?.items) ? group.items : []).map(item => item?.key).filter(Boolean)
    if (!keys.length) continue
    push({
      id: `program:same_name:${hashText(str(group?.name))}`,
      source: 'program',
      kind: 'same_name_entity',
      category: 'same_name_entity',
      title: `同名跨类型实体：${str(group?.name) || keys[0]}`,
      description: `同名实体 ${keys.length} 个，请核对是否为同一对象。`,
      evidence: keys.join('、'),
      targets: makeTargets(labelOf, 'entity', keys),
      actions: ['edit', 'merge_same_name'],
    })
  }

  for (const group of Array.isArray(quality.sharedAliases) ? quality.sharedAliases : []) {
    const keys = (Array.isArray(group?.entities) ? group.entities : []).map(item => item?.key).filter(Boolean)
    if (!keys.length) continue
    push({
      id: `program:shared_alias:${hashText(lower(group?.alias))}`,
      source: 'program',
      kind: 'shared_alias',
      category: 'shared_alias',
      title: `共享别名：${str(group?.alias)}`,
      description: `同一别名被 ${keys.length} 个实体使用。`,
      evidence: keys.join('、'),
      targets: makeTargets(labelOf, 'entity', keys),
      actions: ['edit'],
    })
  }

  for (const item of Array.isArray(quality.conditionGroupIssues) ? quality.conditionGroupIssues : []) {
    const groupId = str(item?.groupId)
    if (!groupId) continue
    const seed = `${groupId}|${str(item?.caseId)}|${str(item?.issue)}|${str(item?.detail)}`
    push({
      id: `program:condition:${hashText(seed)}`,
      source: 'program',
      kind: 'condition_group_issue',
      category: 'condition_group_issue',
      title: `${str(item?.groupTitle) || groupId}：${str(item?.issue) || '结构问题'}`,
      description: [str(item?.caseId) ? `分支 ${item.caseId}` : '', str(item?.detail)].filter(Boolean).join(' · '),
      evidence: groupId,
      targets: makeTargets(labelOf, 'conditionGroup', groupId),
      actions: ['edit'],
    })
  }

  for (const view of Array.isArray(quality.roleViewLinks) ? quality.roleViewLinks : []) {
    if (!view?.issue) continue
    const viewId = str(view.viewId)
    if (!viewId) continue
    push({
      id: `program:role_view:${viewId}:${view.issue}`,
      source: 'program',
      kind: 'role_view_link',
      category: 'role_view_link',
      title: `角色视角链接：${str(view.ownerName) || str(view.ownerRef)} → ${str(view.about)}`,
      description: view.issue === 'ambiguous' ? '存在多个同名链接目标，需要人工选择。' : '尚未链接到共享条目。',
      evidence: `候选 ${(Array.isArray(view.candidates) ? view.candidates.length : 0)} 个`,
      targets: makeTargets(labelOf, 'roleView', viewId),
      actions: ['edit', 'link_role_view'],
    })
  }

  for (const [key, kind] of [['facts', 'fact'], ['events', 'event'], ['presets', 'presetNode']]) {
    for (const group of Array.isArray(quality.duplicateGroups?.[key]) ? quality.duplicateGroups[key] : []) {
      const ids = (Array.isArray(group?.items) ? group.items : []).map(item => item?.id).filter(Boolean)
      if (!ids.length) continue
      push({
        id: `program:duplicate:${kind}:${hashText(`${str(group?.title)}|${ids.join(',')}`)}`,
        source: 'program',
        kind: 'duplicate_record',
        category: 'duplicate_record',
        title: `重复${kind === 'fact' ? '事实' : kind === 'event' ? '事件' : '预设节点'}：${str(group?.title) || ids[0]}`,
        description: `共 ${ids.length} 条记录，核心字段一致，可考虑合并。`,
        evidence: ids.join('、'),
        targets: makeTargets(labelOf, kind, ids),
        actions: ['edit', 'merge_duplicate'],
      })
    }
  }

  for (const item of Array.isArray(quality.duplicateEntityNotes) ? quality.duplicateEntityNotes : []) {
    const key = str(item?.key)
    if (!key) continue
    const duplicates = Array.isArray(item?.duplicates) ? item.duplicates : []
    push({
      id: `program:duplicate_note:${hashText(key)}`,
      source: 'program',
      kind: 'duplicate_entity_note',
      category: 'duplicate_entity_note',
      title: `实体描述重复：${str(item?.name) || key}`,
      description: `实体说明中有 ${duplicates.length} 段重复或互为包含，建议合并去重。`,
      evidence: duplicates.join('；').slice(0, 200),
      targets: makeTargets(labelOf, 'entity', key),
      actions: ['edit'],
    })
  }

  for (const item of Array.isArray(quality.timeBoundProfiles) ? quality.timeBoundProfiles : []) {
    const id = str(item?.id)
    if (!id) continue
    push({
      id: `program:time_bound:${id}`,
      source: 'program',
      kind: 'profile_time_bound',
      category: 'profile_time_bound',
      title: `人物档案含当前时点年龄：${str(item?.title) || id}`,
      description: '人物档案含「当前 N 岁」等时点性数值，请补时点语境，或改为引用／动态表述。',
      evidence: (Array.isArray(item?.sources) ? item.sources : []).join('、') || str(item?.text).slice(0, 120),
      targets: makeTargets(labelOf, 'fact', id),
      actions: ['edit'],
    })
  }

  for (const item of Array.isArray(quality.titleAliases) ? quality.titleAliases : []) {
    const key = str(item?.key)
    if (!key) continue
    const aliases = Array.isArray(item?.aliases) ? item.aliases : []
    push({
      id: `program:alias_title:${hashText(key)}`,
      source: 'program',
      kind: 'alias_title',
      category: 'alias_title',
      title: `头衔型别名：${str(item?.name) || key}`,
      description: `别名 ${aliases.join('、')} 属于头衔、职务或身份，不宜作为指代别名，建议迁入人物档案。`,
      evidence: aliases.join('、'),
      targets: makeTargets(labelOf, 'entity', key),
      actions: ['edit'],
    })
  }

  for (const item of Array.isArray(quality.entityNoteProfiles) ? quality.entityNoteProfiles : []) {
    const key = str(item?.key)
    if (!key) continue
    push({
      id: `program:entity_note_profile:${hashText(key)}`,
      source: 'program',
      kind: 'entity_note_profile',
      category: 'entity_note_profile',
      title: `实体说明承载人物档案：${str(item?.name) || key}`,
      description: item?.reason === 'overlap'
        ? '实体说明与人物档案内容重复，建议保留在人物档案并从说明移除。'
        : '实体说明含种族、身份、等阶等描述性内容，建议迁入人物档案，说明只留消歧信息。',
      evidence: (Array.isArray(item?.factIds) ? item.factIds : []).join('、') || str(item?.note).slice(0, 120),
      targets: [
        ...makeTargets(labelOf, 'entity', key),
        ...makeTargets(labelOf, 'fact', Array.isArray(item?.factIds) ? item.factIds : []),
      ],
      actions: ['edit'],
    })
  }

  for (const item of Array.isArray(quality.refIssues?.brokenRefs) ? quality.refIssues.brokenRefs : []) {
    const ownerId = str(item?.ownerId)
    const ownerKind = str(item?.ownerKind)
    if (!ownerId || !['fact', 'conditionGroup'].includes(ownerKind)) continue
    push({
      id: `program:broken_ref:${hashText(`${ownerKind}:${ownerId}:${str(item?.refKey)}`)}`,
      source: 'program',
      kind: 'broken_ref',
      category: 'broken_ref',
      title: `引用目标不存在：${str(item?.ownerTitle) || ownerId}`,
      description: `记录引用的目标已不存在（${str(item?.refKey)}），请改引用或移除。`,
      evidence: str(item?.refKey),
      targets: makeTargets(labelOf, ownerKind, ownerId),
      actions: ['edit'],
    })
  }

  for (const cycle of Array.isArray(quality.refIssues?.refCycles) ? quality.refIssues.refCycles : []) {
    const ids = (Array.isArray(cycle) ? cycle : []).map(String).filter(Boolean)
    if (!ids.length) continue
    push({
      id: `program:ref_cycle:${hashText(ids.join('→'))}`,
      source: 'program',
      kind: 'ref_cycle',
      category: 'ref_cycle',
      title: `条件组引用成环：${ids.join(' → ')}`,
      description: '条件组的引用形成循环，引用只做关联，请去掉造成循环的引用。',
      evidence: ids.join('、'),
      targets: makeTargets(labelOf, 'conditionGroup', ids),
      actions: ['edit'],
    })
  }

  return issues
}
