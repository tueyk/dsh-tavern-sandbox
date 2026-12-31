import test from 'node:test'
import assert from 'node:assert/strict'
import {
  LOG_LEVELS,
  MAX_BACKUPS,
  MAX_EVENT_ENTRIES,
  MAX_LOG_ENTRIES,
  addBackupEntry,
  appendEventEntry,
  appendLogEntry,
  appendRecallEntry,
  createEmptyPluginData,
  fitPluginData,
  normalizePluginData,
} from '../lib/logs.mjs'
import {
  SCHEMA,
  TURN_SCHEMA,
  addRecord,
  applyTurnIncrement,
  createEmptyStore,
  normalizeImportedManual,
  normalizeStore,
} from '../lib/store.mjs'
import { buildExportDocument, checksumOf, validateExportDocument } from '../lib/transfer.mjs'

const AT = '2026-12-30T00:00:00.000Z'

test('召回审计按最近 100 个轮次整轮保留，同轮多条都保留', () => {
  const doc = createEmptyPluginData()
  for (let turn = 1; turn <= 105; turn += 1) {
    for (let copy = 0; copy < 2; copy += 1) {
      appendRecallEntry(doc, 'game-a', { turn, textVersion: `v${turn}-${copy}`, at: AT })
    }
  }
  const recalls = doc.games['game-a'].recalls
  const turns = [...new Set(recalls.map(item => item.turn))].sort((a, b) => a - b)
  assert.equal(turns.length, 100)
  assert.equal(turns[0], 6)
  assert.equal(turns[turns.length - 1], 105)
  assert.equal(recalls.filter(item => item.turn === 6).length, 2)
  assert.equal(recalls.filter(item => item.turn === 5).length, 0)
})

test('召回审计无轮次的失败条目单独保留，不被当作第 0 轮淘汰', () => {
  const doc = createEmptyPluginData()
  for (let turn = 1; turn <= 100; turn += 1) appendRecallEntry(doc, 'game-a', { turn, at: AT })
  appendRecallEntry(doc, 'game-a', { turn: null, at: AT, error: '宿主缺少接口' })
  appendRecallEntry(doc, 'game-a', { turn: 101, at: AT })
  const recalls = doc.games['game-a'].recalls
  assert.equal(recalls.some(item => item.turn === null && item.error === '宿主缺少接口'), true)
  assert.equal(recalls.some(item => item.turn === 1), false)
  assert.equal(recalls.filter(item => typeof item.turn === 'number').length, 100)
})

test('操作事件 100 条、运行日志 500 条、自动备份 3 份，超出滚动删除最旧', () => {
  const doc = createEmptyPluginData()
  for (let index = 0; index < 220; index += 1) {
    appendEventEntry(doc, 'game-a', { at: `2026-12-30T00:${String(index).padStart(2, '0')}:00.000Z`, n: index })
  }
  for (let index = 0; index < 520; index += 1) {
    appendLogEntry(doc, 'game-a', { at: AT, level: LOG_LEVELS[index % LOG_LEVELS.length], n: index })
  }
  for (let index = 0; index < 5; index += 1) {
    addBackupEntry(doc, 'game-a', { id: `bak_${index}`, at: `2026-12-30T01:0${index}:00.000Z` })
  }
  const game = doc.games['game-a']
  assert.equal(game.events.length, MAX_EVENT_ENTRIES)
  assert.equal(game.events[0].n, 120)
  assert.equal(game.logs.length, MAX_LOG_ENTRIES)
  assert.equal(game.logs[0].n, 20)
  assert.equal(game.logs[game.logs.length - 1].n, 519)
  assert.ok(game.logs.every(item => LOG_LEVELS.includes(item.level)))
  assert.equal(game.backups.length, MAX_BACKUPS)
  assert.deepEqual(game.backups.map(item => item.id), ['bak_2', 'bak_3', 'bak_4'])
})

test('插件数据超过上限时先淘汰最旧备份、再淘汰最旧日志，不碰其他数据', () => {
  const doc = createEmptyPluginData()
  doc.games['game-a'] = {
    recalls: [{ at: '2026-12-30T00:00:00.000Z', turn: 1, textVersion: 'v1' }],
    events: [{ at: '2026-12-30T00:01:00.000Z', action: 'export', ok: true }],
    logs: [],
    backups: [
      { id: 'bak_a', at: '2026-12-30T02:00:00.000Z', payload: 'y'.repeat(100) },
      { id: 'bak_b', at: '2026-12-30T03:00:00.000Z', payload: 'z'.repeat(100) },
    ],
  }
  doc.games['game-b'] = {
    recalls: [], events: [], logs: [],
    backups: [{ id: 'bak_c', at: '2026-12-30T01:00:00.000Z', payload: 'x'.repeat(1000) }],
  }
  const before = Buffer.byteLength(JSON.stringify(doc), 'utf8')
  const target = before - 500
  const fitted = fitPluginData(doc, target)
  assert.ok(fitted.bytes <= target)
  assert.equal(doc.games['game-b'].backups.length, 0)
  assert.equal(doc.games['game-a'].backups.length, 2)
  assert.equal(doc.games['game-a'].recalls.length, 1)
  const fitted2 = fitPluginData(doc, fitted.bytes - 1)
  assert.equal(doc.games['game-a'].backups.length, 1)
  assert.equal(doc.games['game-a'].backups[0].id, 'bak_b')
  assert.ok(fitted2.bytes < fitted.bytes)
  const tiny = fitPluginData(doc, 10)
  assert.equal(doc.games['game-a'].backups.length, 0)
  assert.equal(doc.games['game-a'].recalls.length, 0)
  assert.ok(tiny.bytes > 0)
})

test('损坏的插件数据回到空文档，合法数据保留各对话分区', () => {
  assert.deepEqual(normalizePluginData(null), createEmptyPluginData())
  const doc = createEmptyPluginData()
  doc.games['game-a'] = { recalls: [{ turn: 1 }], events: [], logs: [], backups: [] }
  const normalized = normalizePluginData(doc)
  assert.equal(normalized.games['game-a'].recalls.length, 1)
  assert.equal(normalized.games['game-a'].backups.length, 0)
})

test('旧 errors 迁成 error 级日志，非法等级归为 info', () => {
  const doc = createEmptyPluginData()
  doc.games['legacy'] = {
    recalls: [], events: [], errors: [{ at: AT, category: 'recall', message: '旧错误' }], backups: [],
  }
  doc.games['mixed'] = {
    recalls: [], events: [],
    logs: [{ at: AT, level: 'debug', message: '调试' }, { at: AT, level: 'bogus', message: '未知' }],
    backups: [],
  }
  const normalized = normalizePluginData(doc)
  assert.deepEqual(normalized.games.legacy.logs, [{ at: AT, level: 'error', category: 'recall', message: '旧错误' }])
  assert.equal(normalized.games.legacy.errors, undefined)
  assert.deepEqual(normalized.games.mixed.logs.map(item => item.level), ['debug', 'info'])
})

test('导出快照结构、校验和与导入校验：正常通过，坏包整包拒绝', () => {
  const store = createEmptyStore()
  const ent = addRecord(store, 'entity', { entityType: 'person', name: '艾琳' }, AT, 'ent_a')
  const fact = addRecord(store, 'fact', { category: 'fact', title: '北门', text: '戌时关闭', entityRefs: [ent.id] }, AT, 'fact_a')
  const doc = buildExportDocument(store)
  assert.equal(doc.format, 'dsh-tavern-sandbox/memory-export')
  assert.equal(doc.formatVersion, 3)
  assert.equal(doc.dataSchema, SCHEMA)
  assert.equal(doc.stats.records, 2)
  assert.equal(doc.stats.versions, 2)
  assert.equal(doc.stats.operations, 2)
  assert.equal(doc.stats.worldbooks, 0)
  assert.equal(doc.stats.worldbookVersions, 0)
  assert.equal(doc.checksum, checksumOf(SCHEMA, doc.manual, doc.worldbooks))
  const timed = buildExportDocument(createEmptyStore(), new Date('2024-05-01T12:00:00.000Z'), undefined, { characterCardName: '艾琳卡' })
  assert.match(timed.exportedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/)
  assert.equal(new Date(timed.exportedAt).getTime(), Date.parse('2024-05-01T12:00:00.000Z'))
  assert.equal(timed.characterCardName, '艾琳卡')
  assert.equal(validateExportDocument(JSON.parse(JSON.stringify(timed))).formatVersion, 3)
  const valid = validateExportDocument(JSON.parse(JSON.stringify(doc)))
  assert.equal(valid.manual.records[fact.id].versions[0].data.text, '戌时关闭')
  assert.equal(valid.manual.nextSeq, 3)

  const badChecksum = JSON.parse(JSON.stringify(doc))
  badChecksum.checksum = 'sha256:deadbeef'
  assert.throws(() => validateExportDocument(badChecksum), error => error.code === 'INVALID_IMPORT')
  const badStats = JSON.parse(JSON.stringify(doc))
  badStats.stats.records = 99
  assert.throws(() => validateExportDocument(badStats), error => error.code === 'INVALID_IMPORT')
  const badVersion = JSON.parse(JSON.stringify(doc))
  badVersion.manual.records[fact.id].activeRev = 9
  badVersion.checksum = checksumOf(SCHEMA, badVersion.manual, badVersion.worldbooks)
  assert.throws(() => validateExportDocument(badVersion), error => error.code === 'INVALID_IMPORT')
  const badRef = JSON.parse(JSON.stringify(doc))
  badRef.manual.records[fact.id].versions[0].data.entityRefs = ['ent_missing']
  badRef.checksum = checksumOf(SCHEMA, badRef.manual, badRef.worldbooks)
  assert.throws(() => validateExportDocument(badRef), error => error.code === 'INVALID_IMPORT')
  const badSchema = JSON.parse(JSON.stringify(doc))
  badSchema.dataSchema = 'dsh-tavern-sandbox/game@3'
  assert.throws(() => validateExportDocument(badSchema), error => error.code === 'INVALID_IMPORT')
})

test('代次兼容：旧 game@3 根与 turn@1 增量读入为 game@4 / turn@2，缺省代次 1', () => {
  const legacy = normalizeStore({
    schema: 'dsh-tavern-sandbox/game@3',
    manual: { records: {}, operations: [], nextSeq: 1 },
  })
  assert.equal(legacy.schema, SCHEMA)
  assert.equal(legacy.epoch, 1)
  const base = createEmptyStore()
  const added = addRecord(base, 'entity', { entityType: 'person', name: '甲' }, AT, 'ent_a')
  const withLegacy = createEmptyStore()
  applyTurnIncrement(withLegacy, { schema: 'dsh-tavern-sandbox/turn@1', ops: [added.op] })
  assert.equal(withLegacy.manual.records.ent_a.versions[0].data.name, '甲')
  assert.equal(normalizeStore({ schema: 'dsh-tavern-sandbox/game@3', epoch: 3, manual: { records: {}, operations: [], nextSeq: 1 } }).epoch, 3)
  assert.throws(
    () => normalizeStore({ schema: 'dsh-tavern-sandbox/game@4', epoch: 0, manual: { records: {}, operations: [], nextSeq: 1 } }),
    error => error.code === 'INVALID_STORE',
  )
  assert.equal(TURN_SCHEMA, 'dsh-tavern-sandbox/turn@2')
  assert.throws(
    () => normalizeStore({ schema: 'dsh-tavern-sandbox/game@4', manual: { records: {}, operations: [], nextSeq: 1 } }),
    error => error.code === 'INVALID_STORE',
  )
})

test('旧 v2 未解析归属的角色视角／人物档案可导出再导入，不静默丢内容', () => {
  const rawV2 = {
    schema: 'dsh-tavern-sandbox/game@2',
    manual: {
      records: {
        view_x: {
          kind: 'roleView',
          versions: [{
            id: 'view_x', rev: 1, kind: 'roleView', createdAt: AT,
            data: { characterId: '无名角色', about: '北门有鬼', awareness: '未听闻', attitude: '怀疑' },
          }],
          activeRev: 1,
        },
        pv_x: {
          kind: 'profileVariable',
          versions: [{
            id: 'pv_x', rev: 1, kind: 'profileVariable', createdAt: AT,
            data: { entityId: '', category: '倾向', text: '沉默' },
          }],
          activeRev: 1,
        },
      },
      operations: [],
      nextSeq: 1,
    },
  }
  const store = normalizeStore(rawV2)
  assert.equal(store.manual.records.view_x.versions[0].data.ownerId, '')
  assert.equal(store.manual.records.pv_x.versions[0].data.ownerId, '')
  const doc = buildExportDocument(store)
  const valid = validateExportDocument(JSON.parse(JSON.stringify(doc)))
  assert.equal(valid.manual.records.view_x.versions[0].data.ownerId, '')
  assert.equal(valid.manual.records.view_x.versions[0].data.about, '北门有鬼')
  assert.equal(valid.manual.records.view_x.versions[0].data.legacyCharacter, '无名角色')
  assert.equal(valid.manual.records.pv_x.versions[0].data.ownerId, '')
  assert.equal(valid.manual.records.pv_x.versions[0].data.text, '沉默')
})

test('导入校验拒绝非法操作结构、非法目标记录与危险记录 id', () => {
  const store = createEmptyStore()
  addRecord(store, 'entity', { entityType: 'person', name: '甲' }, AT, 'ent_a')
  const doc = buildExportDocument(store)

  const badOp = JSON.parse(JSON.stringify(doc))
  badOp.manual.operations[0].toRev = 2
  badOp.checksum = checksumOf(SCHEMA, badOp.manual, badOp.worldbooks)
  assert.throws(() => validateExportDocument(badOp), error => error.code === 'INVALID_IMPORT')

  const badTarget = JSON.parse(JSON.stringify(doc))
  badTarget.manual.operations[0].targetId = 'ent_missing'
  badTarget.checksum = checksumOf(SCHEMA, badTarget.manual, badTarget.worldbooks)
  assert.throws(() => validateExportDocument(badTarget), error => error.code === 'INVALID_IMPORT')

  const protoManual = JSON.parse('{"records":{"__proto__":{"kind":"entity","activeRev":1,"versions":[{"id":"__proto__","rev":1,"kind":"entity","data":{"entityType":"person","name":"甲","aliases":[],"note":""},"createdAt":"2026-12-30T00:00:00.000Z","source":{"primary":{"type":"manual","label":"x"},"refs":[]}}]}},"operations":[],"nextSeq":1}')
  const protoDoc = {
    format: 'dsh-tavern-sandbox/memory-export',
    formatVersion: 1,
    dataSchema: SCHEMA,
    exportedAt: AT,
    manual: protoManual,
    stats: { records: 1, versions: 1, operations: 0 },
    checksum: checksumOf(SCHEMA, protoManual),
  }
  assert.throws(() => validateExportDocument(protoDoc), error => error.code === 'INVALID_IMPORT')
  assert.throws(
    () => normalizeImportedManual(protoManual),
    error => error.code === 'INVALID_IMPORT',
  )
})
