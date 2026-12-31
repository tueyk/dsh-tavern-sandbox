import test from 'node:test'
import assert from 'node:assert/strict'

import {
  analyzeEjsEntry,
  analyzeTemplateEntry,
  analyzeWorldbook,
  normalizeWorldbookEntries,
  scanStMacros,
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

test('ST 宏扫描：变量、条件块、随机宏、简写与嵌套保留', () => {
  const content = '你好{{user}}{{getvar::阶段}}{{setvar::x::1}}{{if .好感度 >= 50}}高{{else}}低{{/if}}{{random::甲::乙}}{{//注释}}{{.计数++}}{{setvar::y::{{getvar::z}}}}'
  const tokens = scanStMacros(content)
  const names = tokens.map(token => token.name)
  assert.ok(names.includes('user'))
  assert.ok(names.includes('getvar'))
  assert.ok(names.includes('setvar'))
  assert.ok(names.includes('if'))
  assert.ok(names.includes('else'))
  assert.ok(names.includes('/if'))
  assert.ok(names.includes('random'))
  assert.ok(names.includes('.计数'))
  const getvar = tokens.find(token => token.name === 'getvar')
  assert.equal(getvar.kind, 'var-read')
  assert.deepEqual(getvar.args, ['阶段'])
  const setvar = tokens.find(token => token.name === 'setvar')
  assert.equal(setvar.kind, 'var-write')
  assert.deepEqual(setvar.args, ['x', '1'])
  const nested = tokens[tokens.length - 1]
  assert.equal(nested.name, 'setvar')
  assert.deepEqual(nested.args, ['y', '{{getvar::z}}'])
  const conditional = tokens.find(token => token.name === 'if')
  assert.equal(conditional.kind, 'condition')
  assert.equal(conditional.rawArgs, '.好感度 >= 50')
  const shorthand = tokens.find(token => token.name === '.计数')
  assert.equal(shorthand.kind, 'var')
  assert.equal(shorthand.scope, 'local')
  assert.equal(shorthand.operator, '++')
  const roll = scanStMacros('{{roll:1d100}}')[0]
  assert.equal(roll.name, 'roll')
  assert.equal(roll.kind, 'random')
  assert.deepEqual(roll.args, ['1d100'])
})

test('ST 宏条目：if/else 静态文本带 guard，变量宏进入依赖', () => {
  const entry = analyzeTemplateEntry({
    ref: 'e1',
    title: '宏条目',
    enabled: true,
    content: '前文{{if .阶段 >= 2}}后段{{else}}前段{{/if}}{{getvar::好感度}}{{setvar::标记::完成}}{{user}}',
  })
  assert.equal(entry.ok, true)
  assert.deepEqual(entry.syntaxes, { ejs: false, stMacros: true })
  assert.equal(entry.staticText.length, 3)
  assert.equal(entry.staticText[0].text, '前文')
  assert.deepEqual(entry.staticText[0].guard, [])
  assert.equal(entry.staticText[1].text, '后段')
  assert.deepEqual(entry.staticText[1].guard, [{ op: 'if', condition: '.阶段 >= 2' }])
  assert.equal(entry.staticText[2].text, '前段')
  assert.deepEqual(entry.staticText[2].guard, [{ op: 'not', condition: '.阶段 >= 2' }])
  assert.deepEqual(entry.branches.map(branch => branch.type), ['if', 'else'])
  const dep = key => entry.dependencies.find(item => item.kind === 'macro-var' && item.path === key)
  assert.equal(dep('阶段').access, 'read')
  assert.equal(dep('阶段').scope, 'local')
  assert.equal(dep('好感度').via, 'getvar')
  assert.equal(dep('标记').via, 'setvar')
  assert.equal(dep('标记').access, 'write')
  assert.equal(dep('标记').value, '完成')
  assert.ok(entry.macros.some(item => item.name === 'if'))
  assert.ok(entry.macros.some(item => item.name === 'user'))
  assert.equal(entry.stats.macroCount, 6)
  assert.equal(entry.stats.staticTextChars, 6)
  assert.equal(entry.stats.guardedStaticTextChars, 4)
})

test('宏条目进入世界书汇总，激活字段一并抽出', () => {
  const report = analyzeWorldbook({
    name: '宏书',
    entries: [
      { comment: '宏条目', content: '{{if .a}}甲{{else}}乙{{/if}}', enabled: true, key: ['k1', 'k2'], probability: 50 },
      { comment: '普通文本', content: '无模板', enabled: true },
      { comment: '停用宏', content: '{{user}}', enabled: false },
    ],
  })
  assert.equal(report.summary.totalEntries, 3)
  assert.equal(report.summary.enabledEntries, 2)
  assert.equal(report.summary.templatedEntries, 1)
  assert.equal(report.summary.templatedEnabled, 1)
  assert.equal(report.summary.ejsEntries, 0)
  assert.equal(report.summary.macroEntries, 1)
  assert.equal(report.summary.macroEnabled, 1)
  assert.equal(report.summary.macroDisabled, 0)
  assert.equal(report.summary.parseOk, 1)
  assert.equal(report.entries[0].title, '宏条目')
  assert.deepEqual(report.entries[0].activation.keys, ['k1', 'k2'])
  assert.equal(report.entries[0].activation.probability, 50)
  assert.equal(report.summary.activation.triggered, 2)
  assert.equal(report.summary.activation.withKeys, 1)
  assert.equal(report.summary.activation.withProbabilityBelow100, 1)
  const withDisabled = analyzeWorldbook({
    entries: [{ comment: '停用宏', content: '{{user}}', disable: true }],
  }, { includeDisabled: true })
  assert.equal(withDisabled.summary.macroEntries, 1)
  assert.equal(withDisabled.summary.macroDisabled, 1)
})

test('EJS 局部变量定义表：分支条件带 definitions 且可追到状态读取', () => {
  const content = '<% var _st = String(getvar("stat_data.世界与沙盒.世界阶段") || ""); var _isS1 = _st.includes("阶段一"); %><% if (_isS1) { %>一<% } %>'
  const entry = analyzeEjsEntry({ title: '定义', content })
  assert.equal(entry.ok, true)
  assert.ok(entry.locals.some(item => item.name === '_isS1' && item.expr.includes('includes')))
  assert.ok(entry.locals.every(item => typeof item.line === 'number' && item.line >= 1))
  const branch = entry.branches.find(item => item.type === 'if')
  assert.equal(branch.condition, '_isS1')
  assert.ok(typeof branch.line === 'number' && branch.line >= 1)
  assert.ok(branch.definitions._isS1.expr.includes('_st.includes'))
  assert.ok(branch.definitions._st.expr.includes('getvar'))
})

test('世界书条目归一：数组、character_book、键字符串与激活字段', () => {
  const input = {
    name: '外层名',
    character_book: {
      name: '卡内名',
      entries: [
        {
          id: 7, comment: '条目A', content: '<%= x %>', enabled: true,
          key: '/a,b/,ttt', keysecondary: ['s1', 's2'], constant: true, probability: 40,
          selective: true, selectiveLogic: 2, group: 'g1', order: 12, position: 4, cooldown: 3,
        },
        { id: 8, title: '停用', text: 'y', disable: true },
      ],
    },
  }
  const normalized = normalizeWorldbookEntries(input)
  assert.equal(normalized.name, '外层名')
  assert.equal(normalized.entries.length, 2)
  const first = normalized.entries[0]
  assert.equal(first.ref, 'entry:7')
  assert.equal(first.title, '条目A')
  assert.equal(first.content, '<%= x %>')
  assert.equal(first.enabled, true)
  assert.deepEqual(first.activation.keys, ['/a,b/', 'ttt'])
  assert.deepEqual(first.activation.secondaryKeys, ['s1', 's2'])
  assert.equal(first.activation.constant, true)
  assert.equal(first.activation.probability, 40)
  assert.equal(first.activation.selective, true)
  assert.equal(first.activation.selectiveLogic, 2)
  assert.equal(first.activation.group, 'g1')
  assert.equal(first.activation.order, 12)
  assert.equal(first.activation.position, 4)
  assert.equal(first.activation.cooldown, 3)
  const second = normalized.entries[1]
  assert.equal(second.ref, 'entry:8')
  assert.equal(second.enabled, false)
  assert.equal(second.content, 'y')
  const arrayInput = [{ comment: '数组条目', content: 'x', keys: 'a,b' }]
  assert.deepEqual(normalizeWorldbookEntries(arrayInput).entries[0].activation.keys, ['a', 'b'])
})

test('EJS 与 ST 宏混用：宏条件块进入静态分支，原始宏文本不留在正文里', () => {
  const entry = analyzeTemplateEntry({
    ref: 'entry:0', title: '混合', enabled: true,
    content: '<% if (a) { %>甲<% } %>{{if .b}}乙{{/if}}',
  })
  assert.equal(entry.staticText.some(item => item.text.includes('{{')), false)
  const beta = entry.staticText.find(item => item.text === '乙')
  assert.ok(beta)
  assert.deepEqual(beta.guard, [{ op: 'if', condition: '.b' }])
  const alpha = entry.staticText.find(item => item.text === '甲')
  assert.deepEqual(alpha.guard, [{ op: 'if', condition: 'a' }])
})

test('字面量输出保留为静态正文，随机宏记入 dynamic 不静默丢失', () => {
  const entry = analyzeTemplateEntry({
    ref: 'entry:0', title: '字面量与随机', enabled: true,
    content: '前<%= "字面量正文" %>后{{random::甲::乙}}',
  })
  assert.equal(entry.staticText.map(item => item.text).join(''), '前字面量正文后')
  assert.ok(entry.dynamic.some(item => item.reason === 'dynamic-random-macro'))
})
