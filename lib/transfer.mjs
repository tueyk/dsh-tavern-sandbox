// 记忆导出快照：构造、校验与校验和。导出文档与自动备份共用这一种格式。

import { createHash } from 'node:crypto'

import { SCHEMA, normalizeImportedManual } from './store.mjs'
import { compactWorldbooks, createEmptyWorldbooks, normalizeWorldbooks, worldbookDocStats } from './worldbook.mjs'

export const EXPORT_FORMAT = 'dsh-tavern-sandbox/memory-export'
export const EXPORT_FORMAT_VERSION = 3
export const SUPPORTED_EXPORT_FORMAT_VERSIONS = Object.freeze([1, 2, 3])

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function importError(message) {
  return codedError('INVALID_IMPORT', message)
}

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

export function statsOf(manual) {
  const records = isPlainObject(manual?.records) ? manual.records : {}
  const recordList = Object.values(records).filter(record => record && typeof record === 'object')
  const versions = recordList.reduce((sum, record) => sum + (Array.isArray(record.versions) ? record.versions.length : 0), 0)
  return {
    records: Object.keys(records).length,
    versions,
    operations: Array.isArray(manual?.operations) ? manual.operations.length : 0,
  }
}

export function checksumOf(dataSchema, manual, worldbooks) {
  const payload = worldbooks === undefined ? { dataSchema, manual } : { dataSchema, manual, worldbooks }
  const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  return `sha256:${digest}`
}

function formatExportTime(at) {
  if (!(at instanceof Date)) return String(at)
  if (Number.isNaN(at.getTime())) return String(at)
  const pad = number => String(number).padStart(2, '0')
  const offsetMinutes = -at.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const absOffset = Math.abs(offsetMinutes)
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}.${String(at.getMilliseconds()).padStart(3, '0')}${sign}${pad(Math.floor(absOffset / 60))}:${pad(absOffset % 60)}`
}

export function buildExportDocument(state, at = new Date(), worldbooks = undefined, metadata = {}) {
  const manual = {
    records: clone(state.manual.records),
    operations: clone(state.manual.operations),
    nextSeq: state.manual.nextSeq,
  }
  const normalizedWorldbooks = normalizeWorldbooks(worldbooks ?? createEmptyWorldbooks())
  const storedWorldbooks = compactWorldbooks(normalizedWorldbooks)
  const exportedAt = formatExportTime(at)
  const characterCardName = typeof metadata?.characterCardName === 'string' ? metadata.characterCardName.trim() : ''
  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    dataSchema: SCHEMA,
    exportedAt,
    characterCardName,
    manual,
    worldbooks: storedWorldbooks,
    stats: { ...statsOf(manual), ...worldbookDocStats(normalizedWorldbooks) },
    checksum: checksumOf(SCHEMA, manual, storedWorldbooks),
  }
}

export function validateExportDocument(doc) {
  if (!isPlainObject(doc)) throw importError('导入内容不是导出对象')
  if (doc.format !== EXPORT_FORMAT) throw importError('导入内容不是沙盒记忆导出文件')
  if (!SUPPORTED_EXPORT_FORMAT_VERSIONS.includes(doc.formatVersion)) {
    throw importError(`不支持的导出格式版本：${String(doc.formatVersion ?? '无')}`)
  }
  if (doc.dataSchema !== SCHEMA) throw importError(`不支持的数据结构版本：${String(doc.dataSchema ?? '无')}`)
  if (typeof doc.exportedAt !== 'string' || !doc.exportedAt) throw importError('导出文件缺少导出时间')
  if (doc.characterCardName !== undefined && typeof doc.characterCardName !== 'string') throw importError('导出文件角色卡名称格式无效')
  if (!isPlainObject(doc.manual)) throw importError('导入内容缺少记忆数据')
  if (!isPlainObject(doc.stats)) throw importError('导入内容缺少统计信息')
  const expectedChecksum = doc.formatVersion >= 2
    ? checksumOf(doc.dataSchema, doc.manual, doc.worldbooks)
    : checksumOf(doc.dataSchema, doc.manual)
  if (typeof doc.checksum !== 'string' || doc.checksum !== expectedChecksum) {
    throw importError('导出文件校验和不匹配：文件可能被修改或损坏')
  }
  const normalized = normalizeImportedManual(doc.manual)
  const stats = statsOf(normalized)
  if (doc.formatVersion >= 2) {
    if (!isPlainObject(doc.worldbooks)) throw importError('导出文件缺少世界书基线')
    const worldbooks = normalizeWorldbooks(doc.worldbooks, { strict: true })
    const expectedStats = { ...stats, ...worldbookDocStats(worldbooks) }
    for (const key of ['records', 'versions', 'operations', 'worldbooks', 'worldbookVersions']) {
      if (doc.stats[key] !== expectedStats[key]) throw importError(`导出文件统计信息不一致：${key}`)
    }
    return { manual: normalized, stats, formatVersion: doc.formatVersion, worldbooks }
  }
  for (const key of ['records', 'versions', 'operations']) {
    if (doc.stats[key] !== stats[key]) throw importError(`导出文件统计信息不一致：${key}`)
  }
  return { manual: normalized, stats, formatVersion: 1, worldbooks: null }
}
