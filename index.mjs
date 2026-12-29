// dsh-tavern-sandbox 宿主侧入口。
// 首版：人工入口 + 整局存储 + 本地召回；不调用模型。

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
      tavern.handle(`${HANDLER_PREFIX}${route}`, handler)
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
  registerHandle('save-profile', async args => service.saveProfile(args))
  registerHandle('retire', async args => service.retire(args))
  registerHandle('restore', async args => service.restore(args))
  registerHandle('recall-debug', async args => service.recallDebug(args))
  registerHandle('draft-begin', async args => service.beginWrite(args))
  registerHandle('draft-chunk', async args => service.appendWrite(args))
  registerHandle('draft-commit', async args => service.commitWrite(args))
  registerHandle('draft-cancel', async args => service.cancelWrite(args))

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
