import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, name } from '../index.mjs'

test('宿主入口注册处理器与轮次注入，不注册 promptSection', () => {
  assert.equal(name, 'dsh-tavern-sandbox')
  const handles = new Map()
  const sections = []
  const promptSections = []
  const tavern = {
    apiVersion: 2,
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    promptSection: options => promptSections.push(options),
    readGameData: async () => null,
    saveGameData: async () => {},
    getHistory: async () => [],
    getTurnState: async () => ({ turn: 0 }),
  }
  apply({ tavern })
  assert.deepEqual([...handles.keys()].sort(), [
    'dsh-tavern-sandbox/read',
    'dsh-tavern-sandbox/recall-debug',
    'dsh-tavern-sandbox/restore',
    'dsh-tavern-sandbox/retire',
    'dsh-tavern-sandbox/save-entity',
    'dsh-tavern-sandbox/save-fact',
    'dsh-tavern-sandbox/save-profile',
    'dsh-tavern-sandbox/status',
  ])
  assert.equal(sections.length, 1)
  assert.equal(sections[0].name, 'sandbox-memory')
  assert.equal(typeof sections[0].text, 'function')
  assert.equal(promptSections.length, 0)
})

test('宿主能力不全时 status 可读，但不注册轮次注入', async () => {
  const handles = new Map()
  const sections = []
  const tavern = {
    apiVersion: 2,
    handle: (route, handler) => handles.set(route, handler),
    turnSection: options => sections.push(options),
    readGameData: async () => null,
    saveGameData: async () => {},
    getHistory: async () => [],
    // getTurnState 缺失
  }
  apply({ tavern })
  assert.equal(sections.length, 0)
  const status = await handles.get('dsh-tavern-sandbox/status')({})
  assert.equal(status.ok, false)
  assert.deepEqual(status.missing, ['getTurnState'])
})
