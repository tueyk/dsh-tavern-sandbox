// dsh-tavern-sandbox 宿主侧入口。
// 初始世界根 + 按轮增量（带代次）；人工入口、实体召回、导出导入与日志、世界书导入。

import { HANDLER_PREFIX, RULE_INJECTION_SECTIONS, createMemoryService } from './lib/service.mjs'
import {
  WORLDBOOK_MODEL_SESSION_PREFIX,
  WORLDBOOK_CHECK_MODEL_SESSION_PREFIX,
  WORLDBOOK_REPAIR_MODEL_SESSION_PREFIX,
  WORLDBOOK_RECONCILE_MODEL_SESSION_PREFIX,
} from './lib/worldbook.mjs'
import { WORLDBOOK_AGENT_MODEL_SESSION_PREFIX } from './lib/worldbook-agent.mjs'

export const name = 'dsh-tavern-sandbox'
export const inject = ['tavern']

function warn(...args) {
  try { console.warn('[dsh-tavern-sandbox]', ...args) } catch { /* ignore */ }
}

const OPENCODE_SESSION_HEADER = 'x-opencode-session'
const WORLDBOOK_SESSION_PREFIXES = [
  WORLDBOOK_MODEL_SESSION_PREFIX,
  WORLDBOOK_CHECK_MODEL_SESSION_PREFIX,
  WORLDBOOK_REPAIR_MODEL_SESSION_PREFIX,
  WORLDBOOK_RECONCILE_MODEL_SESSION_PREFIX,
  WORLDBOOK_AGENT_MODEL_SESSION_PREFIX,
]

function isOpencodeEndpoint(baseURL) {
  const raw = baseURL instanceof URL ? baseURL.href : String(baseURL ?? '').trim()
  if (!raw) return false
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/\.$/, '')
    return host === 'opencode.ai' || host.endsWith('.opencode.ai')
  } catch {
    return false
  }
}

function isOpencodeRequest(request) {
  if (isOpencodeEndpoint(request?.baseURL ?? request?.baseUrl)) return true
  return /^opencode(?:$|[-_.])/i.test(String(request?.provider ?? ''))
}

function injectOpencodeSessionHeader(headers, sessionId) {
  if (!headers || typeof headers !== 'object') return false
  const value = String(sessionId ?? '').trim()
  if (!value || /[\r\n]/.test(value)) return false
  if (typeof headers.has === 'function' && typeof headers.set === 'function') {
    if (headers.has(OPENCODE_SESSION_HEADER)) return false
    headers.set(OPENCODE_SESSION_HEADER, value)
    return true
  }
  if (Object.keys(headers).some(key => key.toLowerCase() === OPENCODE_SESSION_HEADER)) return false
  headers[OPENCODE_SESSION_HEADER] = value
  return true
}

export function apply(ctx) {
  const tavern = ctx?.tavern
  if (!tavern || typeof tavern !== 'object') return

  let runtimeLlm = null
  if (typeof ctx?.inject === 'function') {
    try {
      ctx.inject(['llm'], scoped => {
        try {
          runtimeLlm = scoped?.llm || null
        } catch (error) {
          warn('获取 llm 服务失败:', error?.message || error)
          runtimeLlm = null
        }
        return () => { runtimeLlm = null }
      })
    } catch (error) {
      warn('获取 llm 服务失败:', error?.message || error)
    }
  }
  // DSH 的 Cordis 上下文禁止直接读取未 inject 的服务属性（ctx.llm 会抛
  // “cannot get property 'llm' without inject”）；llm 只能经上面的动态 inject 回调取得。
  const getLlm = () => runtimeLlm
  const service = createMemoryService(tavern, { getLlm })
  const dispose = () => {
    try { service.dispose() } catch (error) { warn('清理插件运行状态失败:', error?.message || error) }
  }
  if (typeof ctx?.on === 'function') {
    try { ctx.on('dispose', dispose) } catch (error) { warn('注册插件清理失败:', error?.message || error) }
  }

  if (typeof ctx?.on === 'function') {
    try {
      // opencode.ai 网关要求请求带 x-opencode-session；DSH 的 GenerateOptions
      // 没有自定义 header 字段，只能通过 pi-ai 的请求头 waterfall 补。这里只
      // 给世界书解析自己的模型请求补，避免依赖宿主是否已注册同名钩子。
      ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
        const current = next()
        try {
          const sessionId = String(request?.sessionId ?? '')
          if (!WORLDBOOK_SESSION_PREFIXES.some(prefix => sessionId.startsWith(prefix))) return current
          if (!isOpencodeRequest(request)) return current
          injectOpencodeSessionHeader(current, sessionId)
        } catch (error) {
          warn('注入 opencode 会话头失败:', error?.message || error)
        }
        return current
      }, { global: true })
    } catch (error) {
      warn('注册 opencode 会话头钩子失败:', error?.message || error)
    }
  }

  const registerHandle = (route, handler) => {
    if (typeof tavern.handle !== 'function') return
    try {
      tavern.handle(`${HANDLER_PREFIX}${route}`, async args => {
        try {
          return await handler(args)
        } catch (error) {
          try {
            // 服务层已写入带上下文的错误日志（error.logRecorded）时不再重复记录。
            if (error?.logRecorded !== true) {
              await service.recordFailure(args?.gameId, error?.category || route, error, args?.turn)
            }
          } catch { /* 记录失败不影响原错误 */ }
          throw error
        }
      })
    } catch (error) {
      warn('注册处理函数失败:', route, error?.message || error)
    }
  }

  registerHandle('status', async () => service.hostStatus())
  registerHandle('read', async args => service.readTransport(args))
  registerHandle('read-chunk', async args => service.readChunk(args))
  registerHandle('read-end', async args => service.readEnd(args))
  registerHandle('save-entity', async args => service.saveEntity(args))
  registerHandle('save-fact', async args => service.saveFact(args))
  registerHandle('save-event', async args => service.saveEvent(args))
  registerHandle('save-profile', async args => service.saveProfile(args))
  registerHandle('save-view', async args => service.saveView(args))
  registerHandle('save-rule', async args => service.saveRule(args))
  registerHandle('save-item', async args => service.saveItem(args))
  registerHandle('local-edit-apply', async args => service.localEditApply(args))
  registerHandle('promote-item', async args => service.promote(args))
  registerHandle('retire', async args => service.retire(args))
  registerHandle('restore', async args => service.restore(args))
  registerHandle('recall-debug', async args => service.recallDebug(args))
  registerHandle('export-memory', async args => service.exportMemory(args))
  registerHandle('import-memory', async args => service.importMemory(args))
  registerHandle('list-backups', async args => service.listBackups(args))
  registerHandle('restore-backup', async args => service.restoreBackup(args))
  registerHandle('read-logs', async args => service.readLogsTransport(args))
  registerHandle('report-error', async args => service.reportClientError(args))
  registerHandle('worldbook-catalog', async args => service.worldbookCatalog(args))
  registerHandle('worldbook-direct', async args => service.worldbookDirect(args))
  registerHandle('worldbook-prepare', async args => service.worldbookPrepare(args))
  registerHandle('worldbook-parse', async args => service.worldbookParse(args))
  registerHandle('worldbook-parse-start', async args => service.worldbookParseStart(args))
  registerHandle('worldbook-parse-status', async args => service.worldbookParseStatus(args))
  registerHandle('worldbook-parse-result', async args => service.worldbookParseResult(args))
  registerHandle('worldbook-draft-current', async args => service.worldbookDraftCurrent(args))
  registerHandle('worldbook-commit', async args => service.worldbookCommit(args))
  registerHandle('worldbook-cancel', async args => service.worldbookCancel(args))
  registerHandle('worldbook-settings', async args => service.worldbookSettings(args))
  registerHandle('worldbook-save-settings', async args => service.worldbookSaveSettings(args))
  registerHandle('worldbook-list', async args => service.worldbookList(args))
  registerHandle('worldbook-active', async args => service.worldbookActive(args))
  registerHandle('worldbook-quality', async args => service.worldbookQuality(args))
  registerHandle('worldbook-prepare-missing', async args => service.worldbookPrepareMissing(args))
  registerHandle('worldbook-repair-reclassify', async args => service.worldbookRepairReclassify(args))
  registerHandle('worldbook-repair-dedupe', async args => service.worldbookRepairDedupe(args))
  registerHandle('worldbook-repair-merge-entities', async args => service.worldbookRepairMergeEntities(args))
  registerHandle('worldbook-repair-link-roleviews', async args => service.worldbookRepairLinkRoleViews(args))
  registerHandle('worldbook-model-check-start', async args => service.worldbookModelCheckStart(args))
  registerHandle('worldbook-model-check-status', async args => service.worldbookModelCheckStatus(args))
  registerHandle('worldbook-model-check-current', async args => service.worldbookModelCheckCurrent(args))
  registerHandle('worldbook-model-repair-plan', async args => service.worldbookModelRepairPlan(args))
  registerHandle('worldbook-model-repair-apply', async args => service.worldbookModelRepairApply(args))
  registerHandle('worldbook-agent-start', async args => service.worldbookAgentStart(args))
  registerHandle('worldbook-agent-status', async args => service.worldbookAgentStatus(args))
  registerHandle('worldbook-agent-current', async args => service.worldbookAgentCurrent(args))
  registerHandle('worldbook-agent-draft', async args => service.worldbookAgentDraft(args))
  registerHandle('worldbook-agent-cancel', async args => service.worldbookAgentCancel(args))
  registerHandle('worldbook-agent-discard', async args => service.worldbookAgentDiscard(args))
  registerHandle('worldbook-agent-apply', async args => service.worldbookAgentApply(args))
  registerHandle('worldbook-read', async args => service.worldbookRead(args))
  registerHandle('worldbook-diff', async args => service.worldbookDiff(args))
  registerHandle('worldbook-restore', async args => service.worldbookRestore(args))
  registerHandle('worldbook-edit-preview', async args => service.worldbookEditPreview(args))
  registerHandle('worldbook-edit-apply', async args => service.worldbookEditApply(args))
  registerHandle('worldbook-edit-pending-read', async args => service.worldbookEditPendingRead(args))
  registerHandle('worldbook-edit-pending-save', async args => service.worldbookEditPendingSave(args))
  registerHandle('worldbook-edit-pending-clear', async args => service.worldbookEditPendingClear(args))
  registerHandle('local-edit-pending-read', async args => service.localEditPendingRead(args))
  registerHandle('local-edit-pending-save', async args => service.localEditPendingSave(args))
  registerHandle('local-edit-pending-clear', async args => service.localEditPendingClear(args))
  registerHandle('worldbook-issue-review', async args => service.worldbookIssueReview(args))
  registerHandle('worldbook-inject-rule', async args => service.worldbookInjectRule(args))
  registerHandle('draft-begin', async args => service.beginWrite(args))
  registerHandle('draft-chunk', async args => service.appendWrite(args))
  registerHandle('draft-commit', async args => service.commitWrite(args))
  registerHandle('draft-cancel', async args => service.cancelWrite(args))

  if (typeof tavern.onGameRemoved === 'function') {
    try {
      tavern.onGameRemoved(({ gameId } = {}) => service.forgetGame(gameId).catch(error => {
        warn('清理已删对话的日志与备份失败:', error?.message || error)
      }))
    } catch (error) {
      warn('注册删局清理失败:', error?.message || error)
    }
  }

  if (service.hostStatus().ok && typeof tavern.turnSection === 'function') {
    try {
      tavern.turnSection({
        name: 'sandbox-memory',
        writingReference: true,
        text: async args => service.recallText(args),
      })
    } catch (error) {
      warn('注册轮次注入失败:', error?.message || error)
    }
    for (let index = 1; index <= RULE_INJECTION_SECTIONS; index += 1) {
      try {
        tavern.turnSection({
          name: `sandbox-worldbook-rules-${index}`,
          position: 'last',
          writingReference: true,
          text: async args => service.takeRuleInjectionChunk(args),
        })
      } catch (error) {
        warn(`注册规则注入 ${index} 失败:`, error?.message || error)
      }
    }
  }
  return dispose
}
