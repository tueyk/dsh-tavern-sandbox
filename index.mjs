// dsh-tavern-sandbox 宿主侧入口。
// 初始世界根 + 按轮增量（带代次）；人工入口、实体召回、导出导入与日志、世界书导入。

import { HANDLER_PREFIX, createMemoryService } from './lib/service.mjs'
import { WORLDBOOK_MODEL_SESSION_PREFIX } from './lib/worldbook.mjs'

export const name = 'dsh-tavern-sandbox'
export const inject = ['tavern']

function warn(...args) {
  try { console.warn('[dsh-tavern-sandbox]', ...args) } catch { /* ignore */ }
}

const OPENCODE_SESSION_HEADER = 'x-opencode-session'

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

function hasOpencodeSessionHeader(headers) {
  if (!headers || typeof headers !== 'object') return false
  if (typeof headers.has === 'function') return headers.has(OPENCODE_SESSION_HEADER)
  return Object.keys(headers).some(key => key.toLowerCase() === OPENCODE_SESSION_HEADER)
}

function wbdebug(event, request, extra = {}) {
  try {
    const raw = String(request?.sessionId ?? '')
    const worldbook = raw.startsWith(WORLDBOOK_MODEL_SESSION_PREFIX)
    const line = {
      at: new Date().toISOString(),
      event,
      sessionIdPresent: raw !== '',
      sessionIdLength: raw.length,
      worldbookSession: worldbook,
      ...(worldbook ? { sessionId: raw } : {}),
      provider: request?.provider ?? null,
      model: request?.model ?? null,
      baseURL: request?.baseURL ?? request?.baseUrl ?? null,
      purpose: request?.purpose ?? null,
      ...extra,
    }
    console.warn('[dsh-tavern-sandbox][wbdbg]', JSON.stringify(line))
  } catch { /* ignore */ }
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

  if (typeof ctx?.on === 'function') {
    try {
      // opencode.ai 网关要求请求带 x-opencode-session；DSH 的 GenerateOptions
      // 没有自定义 header 字段，只能通过 pi-ai 的请求头 waterfall 补。这里只
      // 给世界书解析自己的模型请求补，避免依赖宿主是否已注册同名钩子。
      ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
        wbdebug('request-headers-enter', request)
        const current = next()
        try {
          const sessionId = String(request?.sessionId ?? '')
          const prefixMatch = sessionId.startsWith(WORLDBOOK_MODEL_SESSION_PREFIX)
          const opencodeRequest = isOpencodeRequest(request)
          const headerBefore = hasOpencodeSessionHeader(current)
          const injected = prefixMatch && opencodeRequest
            ? injectOpencodeSessionHeader(current, sessionId)
            : false
          wbdebug('request-headers-after', request, {
            prefixMatch,
            opencodeRequest,
            headerBefore,
            headerAfter: hasOpencodeSessionHeader(current),
            injected,
            sameObject: current === headers,
          })
          if (!prefixMatch || !opencodeRequest) return current
        } catch (error) {
          warn('注入 opencode 会话头失败:', error?.message || error)
          wbdebug('request-headers-error', request, { error: String(error?.message || error) })
        }
        return current
      }, { global: true })

      ctx.on('llm/stream', (request, next) => {
        const sessionId = String(request?.sessionId ?? '')
        if (sessionId.startsWith(WORLDBOOK_MODEL_SESSION_PREFIX)
          || request?.provider === 'opencode-joueyk'
          || request?.model === 'deepseek-v4.1-flash') {
          wbdebug('llm-stream-enter', request, {
            hasSignal: Boolean(request?.signal),
            messageCount: Array.isArray(request?.messages) ? request.messages.length : null,
          })
        }
        return next()
      }, { global: true, prepend: true })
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
            await service.recordFailure(args?.gameId, error?.category || route, error, args?.turn)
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
  registerHandle('worldbook-commit', async args => service.worldbookCommit(args))
  registerHandle('worldbook-cancel', async args => service.worldbookCancel(args))
  registerHandle('worldbook-list', async args => service.worldbookList(args))
  registerHandle('worldbook-read', async args => service.worldbookRead(args))
  registerHandle('worldbook-restore', async args => service.worldbookRestore(args))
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
        text: async args => service.recallText(args),
      })
    } catch (error) {
      warn('注册轮次注入失败:', error?.message || error)
    }
  }
}
