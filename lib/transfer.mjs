// 记忆导出快照：构造、校验与校验和。导出文档与自动备份共用这一种格式。

import { createHash } from 'node:crypto'

import { SCHEMA, normalizeImportedManual } from './store.mjs'

export const EXPORT_FORMAT = 'dsh-tavern-sandbox/memory-export'
export const EXPORT_FORMAT_VERSION = 1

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

export function checksumOf(dataSchema, manual) {
  const digest = createHash('sha256').update(JSON.stringify({ dataSchema, manual })).digest('hex')
  return `sha256:${digest}`
}

export function buildExportDocument(state, at = new Date()) {
  const manual = {
    records: clone(state.manual.records),
    operations: clone(state.manual.operations),
    nextSeq: state.manual.nextSeq,
  }
  const exportedAt = at instanceof Date ? at.toISOString() : String(at)
  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    dataSchema: SCHEMA,
    exportedAt,
    manual,
    stats: statsOf(manual),
    checksum: checksumOf(SCHEMA, manual),
  }
}

export function validateExportDocument(doc) {
  if (!isPlainObject(doc)) throw importError('导入内容不是导出对象')
  if (doc.format !== EXPORT_FORMAT) throw importError('导入内容不是沙盒记忆导出文件')
  if (doc.formatVersion !== EXPORT_FORMAT_VERSION) throw importError(`不支持的导出格式版本：${String(doc.formatVersion ?? '无')}`)
  if (doc.dataSchema !== SCHEMA) throw importError(`不支持的数据结构版本：${String(doc.dataSchema ?? '无')}`)
  if (typeof doc.exportedAt !== 'string' || !doc.exportedAt) throw importError('导出文件缺少导出时间')
  if (!isPlainObject(doc.manual)) throw importError('导入内容缺少记忆数据')
  if (!isPlainObject(doc.stats)) throw importError('导入内容缺少统计信息')
  if (typeof doc.checksum !== 'string' || doc.checksum !== checksumOf(doc.dataSchema, doc.manual)) {
    throw importError('导出文件校验和不匹配：文件可能被修改或损坏')
  }
  const normalized = normalizeImportedManual(doc.manual)
  const stats = statsOf(normalized)
  for (const key of ['records', 'versions', 'operations']) {
    if (doc.stats[key] !== stats[key]) throw importError(`导出文件统计信息不一致：${key}`)
  }
  return { manual: normalized, stats }
}
