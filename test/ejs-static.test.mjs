import test from 'node:test'
import assert from 'node:assert/strict'

import {
  analyzeEjsEntry,
  analyzeWorldbook,
  normalizeWorldbookEntries,
  tokenizeEjs,
} from '../lib/ejs-static.mjs'

test('EJS 切分：文本、脚本、转义输出、原始输出、注释与转义定界符', () => {
  const segments = tokenizeEjs('A<%= x %>B<% const v = 1; %>C<%# 注释 %><%- y %><%%')
  assert.deepEqual(segments.map(seg => seg.type), ['text', 'escape', 'text', 'script', 'text', 'comment', 'raw', 'text'])
  assert.equal(segments[0].value, 'A')
  assert.equal(segments[1].value, ' x ')
  assert.equal(segments[2].value, 'B')
  assert.equal(segments[3].value, ' const v = 1; ')
  assert.equal(segments[4].value, 'C')
  assert.equal(segments[5].value, ' 注释 ')
  assert.equal(segments[6].value, ' y ')
  assert.equal(segments[7].value, '<%')
})

test('EJS 切分：修剪标记去掉前后空白', () => {
  const segments = tokenizeEjs('A <%_ x _%> B')
  assert.deepEqual(segments.map(seg => [seg.type, seg.value]), [['text', 'A'], ['script', ' x '], ['text', 'B']])
})

test('if / else-if / else 的静态文本带条件 guard', () => {
  const entry = analyzeEjsEntry({
    ref: 'entry:1',
    title: '天气',
    content: '<% if (a) { %>天晴<% } else if (b) { %>下雨<% } else { %>刮风<% } %>',
  })
  assert.equal(entry.ok, true)
  assert.equal(entry.staticText.length, 3)
  assert.equal(entry.staticText[0].text, '天晴')
  assert.deepEqual(entry.staticText[0].guard, [{ op: 'if', condition: 'a' }])
  assert.equal(entry.staticText[1].text, '下雨')
  assert.deepEqual(entry.staticText[1].guard, [{ op: 'not', condition: 'a' }, { op: 'if', condition: 'b' }])
  assert.equal(entry.staticText[2].text, '刮风')
  assert.deepEqual(entry.staticText[2].guard, [{ op: 'not', condition: 'a' }, { op: 'not', condition: 'b' }])
  assert.deepEqual(entry.branches.map(branch => branch.type), ['if', 'else-if', 'else'])
  assert.equal(entry.stats.guardedStaticTextChars, 6)
})

test('三元表达式记为分支，输出表达式带 guard', () => {
  const entry = analyzeEjsEntry({ title: '三元', content: '<%= x > 1 ? "多" : "少" %>' })
  assert.equal(entry.ok, true)
  assert.equal(entry.branches.length, 1)
  assert.equal(entry.branches[0].type, 'ternary')
  assert.equal(entry.outputs.length, 1)
  assert.match(entry.outputs[0].expr, /x > 1/)
})

test('依赖：getvar、stat_data 成员链、别名与 _.get', () => {
  const content = [
    '<% var _sd = typeof stat_data !== "undefined" ? stat_data : {};',
    'var _flags = _.get(_sd, "$flags.紧张度.等级", "暗流期");',
    'var _d = getvar("stat_data.世界.日期", { defaults: "" });',
    'var _if = getvar("终焉纪元IF线", { scope: "local" }); %>',
    '<%= _sd?.世界?.日期 %><%= _flags %>',
  ].join('\n')
  const entry = analyzeEjsEntry({ title: '依赖', content })
  assert.equal(entry.ok, true)
  const byKey = key => entry.dependencies.find(dep => `${dep.kind}:${dep.path}` === key)
  assert.ok(byKey('state:世界.日期'))
  assert.equal(byKey('state:世界.日期').via, 'getvar')
  assert.ok(byKey('state:$flags.紧张度.等级'))
  assert.equal(byKey('state:$flags.紧张度.等级').via, 'lodash')
  assert.ok(byKey('getvar:终焉纪元IF线'))
  assert.equal(byKey('getvar:终焉纪元IF线').scope, 'local')
  assert.ok(entry.dependencies.some(dep => dep.kind === 'state' && dep.path === '世界.日期' && dep.via === 'member'))
  assert.equal(entry.dependencies.filter(dep => dep.path === '世界.日期' && dep.via === 'member').length, 1)
})

test('数据表：数组对象表、对象数组表、数组数组表与表达式单元格', () => {
  const content = [
    '<% var _ROWS = [',
    '  { 名: "甲", 年龄: 10, 标签: ["a", "b"] },',
    '  { 名: "乙", 年龄: 20 + 2, 标签: [] }',
    '];',
    'var _ATTR = { 甲: ["a", "b"], 乙: ["c"] };',
    'var _ARR = [["x", 1], ["y", P(1, 2)]]; %>',
  ].join('\n')
  const entry = analyzeEjsEntry({ title: '数据表', content })
  assert.equal(entry.ok, true)
  assert.equal(entry.tables.length, 3)
  const rows = entry.tables.find(table => table.name === '_ROWS')
  assert.equal(rows.kind, 'array-of-objects')
  assert.equal(rows.rowCount, 2)
  assert.deepEqual(rows.columns, ['名', '年龄', '标签'])
  assert.equal(rows.rows[1].年龄, 22)
  assert.equal(rows.literalCells, 6)
  const attr = entry.tables.find(table => table.name === '_ATTR')
  assert.equal(attr.kind, 'object-of-arrays')
  assert.equal(attr.rowCount, 2)
  assert.deepEqual(attr.rows['甲'], ['a', 'b'])
  const arr = entry.tables.find(table => table.name === '_ARR')
  assert.equal(arr.kind, 'array-of-arrays')
  assert.deepEqual(arr.rows[1][1], { expr: 'P(1, 2)' })
  assert.ok(arr.literalCells < arr.cells)
})

test('循环：数据表 forEach 与 for-of 记为字面量循环并带 loop guard', () => {
  const content = [
    '<% var _ROWS = [{ 名: "甲" }, { 名: "乙" }]; %>',
    '<% _ROWS.forEach(function (r) { %>· <%= r.名 %>',
    '<% }); %>',
    '<% for (const r of _ROWS) { %><%= r.名 %><% } %>',
  ].join('\n')
  const entry = analyzeEjsEntry({ title: '循环', content })
  assert.equal(entry.ok, true)
  assert.equal(entry.loops.length, 2)
  assert.ok(entry.loops.every(loop => loop.literal === true))
  assert.deepEqual(entry.loops.map(loop => loop.rows), [2, 2])
  const guardedOutput = entry.outputs.find(item => item.expr === 'r.名')
  assert.ok(guardedOutput.guard.some(item => item.op === 'loop'))
  assert.equal(entry.dynamic.length, 0)
})

test('非字面量循环记入 dynamic，不静默丢', () => {
  const entry = analyzeEjsEntry({ title: '动态循环', content: '<% for (const r of list) { %>x<% } %>' })
  assert.equal(entry.ok, true)
  assert.equal(entry.loops.length, 1)
  assert.equal(entry.loops[0].literal, false)
  assert.ok(entry.dynamic.some(item => item.reason === 'non-literal-loop'))
  assert.equal(entry.staticText[0].text, 'x')
  assert.ok(entry.staticText[0].guard.some(item => item.op === 'loop'))
})

test('内部函数不算外部辅助函数，未声明的外部调用记入 helpers', () => {
  const content = '<% function _stage(v) { return v >= 80 ? 4 : 0; } %><% print(foo(), _stage(90)); safeGetWI("x"); %>'
  const entry = analyzeEjsEntry({ title: '辅助函数', content })
  assert.equal(entry.ok, true)
  const names = entry.helpers.map(item => item.name)
  assert.ok(names.includes('print'))
  assert.ok(names.includes('safeGetWI'))
  assert.ok(names.includes('foo'))
  assert.ok(!names.includes('_stage'))
})

test('async/await 模板可解析（世界书 EJS 按 async 执行）', () => {
  const content = '<% if (typeof getwi === "function") { try { var v = String(await getwi("库") || ""); } catch (e) {} } %><%- await safeGetWI(name) %>'
  const entry = analyzeEjsEntry({ title: '异步', content })
  assert.equal(entry.ok, true)
  assert.equal(entry.outputs.length, 1)
  assert.match(entry.outputs[0].expr, /await safeGetWI/)
  assert.ok(entry.helpers.some(item => item.name === 'getwi'))
  assert.ok(entry.helpers.some(item => item.name === 'safeGetWI'))
  assert.ok(entry.dynamic.some(item => item.reason === 'try'))
})

test('解析失败：ok:false、记录错误与行号，回退依赖提取', () => {
  const content = '<% getvar("a.b") %>\n<% if ( %>broken<% } %>'
  const entry = analyzeEjsEntry({ title: '坏模板', content })
  assert.equal(entry.ok, false)
  assert.ok(entry.error && entry.error.message)
  assert.ok(entry.error.line >= 1)
  assert.ok(entry.dependencies.some(dep => dep.kind === 'getvar' && dep.path === 'a.b'))
  assert.ok(entry.dynamic.some(item => item.reason === 'parse-error'))
  assert.ok(entry.stats.tags > 0)
})

test('世界书条目归一与汇总：默认只算启用 EJS 条目', () => {
  const input = {
    name: '测试书',
    entries: {
      '0': { comment: '启用分支', content: '<% if (x) { %>甲<% } %>', disable: false },
      '1': { comment: '停用EJS', content: '<%= y %>', disable: true },
      '2': { comment: '普通文本', content: '无模板', disable: false },
      '3': { comment: '启用输出', content: '<%= z %>', disable: false },
    },
  }
  const normalized = normalizeWorldbookEntries(input)
  assert.equal(normalized.entries.length, 4)
  assert.equal(normalized.entries[0].title, '启用分支')
  const report = analyzeWorldbook(input)
  assert.equal(report.schema, 'dsh-tavern-sandbox/ejs-static-report@1')
  assert.equal(report.summary.totalEntries, 4)
  assert.equal(report.summary.enabledEntries, 3)
  assert.equal(report.summary.disabledEntries, 1)
  assert.equal(report.summary.ejsEntries, 2)
  assert.equal(report.summary.ejsEnabled, 2)
  assert.deepEqual(report.entries.map(item => item.title), ['启用分支', '启用输出'])
  assert.equal(report.summary.branches, 1)
  const withDisabled = analyzeWorldbook(input, { includeDisabled: true })
  assert.equal(withDisabled.summary.ejsEntries, 3)
  assert.equal(withDisabled.summary.ejsDisabled, 1)
})
