// dsh-tavern-sandbox 宿主侧入口。
// 初始世界根 + 按轮增量（带代次）；人工入口、实体召回、导出导入与日志；不调用模型。

import { HANDLER_PREFIX, createMemoryService } from './lib/service.mjs'

export const name = 'dsh-tavern-sandbox'
export const inject = ['tavern']

function warn(...args) {
  try { console.warn('[dsh-tavern-sandbox]', ...args) } catch { /* ignore */ }
}

export function apply(ctx) {
  const tavern = ctx?.tavern
  if (!tavern || typeof tavern !== 'object') return

  const service = createMemoryService(tavern)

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
