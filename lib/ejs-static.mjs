// EJS 世界书条目的静态解析：把含 <%...%> 的条目拆成文本、条件分支、循环、数据表、
// 输出表达式与变量依赖，并给出覆盖率统计。只解析，不执行模板，不调用模型，不依赖宿主。
//
// 解析器用内置的 acorn（MIT，lib/vendor/acorn.mjs），不引入 npm 依赖。
// 首版只读：不改世界书导入管线与记忆数据结构，结果供后续“条件变体”接入使用。

import { parse } from './vendor/acorn.mjs'

export const EJS_STATIC_REPORT_SCHEMA = 'dsh-tavern-sandbox/ejs-static-report@1'

const HAS_EJS_PATTERN = /<%[\s\S]*?%>/

const BUILTIN_GLOBALS = new Set([
  'Array', 'BigInt', 'Boolean', 'Date', 'Error', 'EvalError', 'Function', 'Infinity', 'Intl', 'JSON', 'Map',
  'Math', 'NaN', 'Number', 'Object', 'Promise', 'RangeError', 'ReferenceError', 'RegExp', 'Set', 'String',
  'Symbol', 'SyntaxError', 'TypeError', 'URIError', 'WeakMap', 'WeakSet', 'console', 'decodeURI',
  'decodeURIComponent', 'encodeURI', 'encodeURIComponent', 'globalThis', 'isFinite', 'isNaN', 'parseFloat',
  'parseInt', 'undefined',
])

const SKIP_CHILD_KEYS = new Set([
  'type', 'start', 'end', 'loc', 'range', 'raw', 'regex', 'name', 'operator', 'prefix', 'computed', 'method',
  'shorthand', 'kind', 'optional', 'delegate', 'sourceType',
])

function lineStartsOf(source) {
  const starts = [0]
  for (let i = 0; i < source.length; i += 1) {
    if (source.charCodeAt(i) === 10) starts.push(i + 1)
  }
  return starts
}

function lineOfOffset(starts, offset) {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (starts[mid] <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

// 按 EJS 定界符切成片段；type: text | script | escape | raw | comment。
export function tokenizeEjs(source) {
  const text = String(source ?? '')
  const starts = lineStartsOf(text)
  const segments = []
  let pendingText = ''
  let textStart = 0
  let i = 0

  const flushText = (endOffset, trimEnd) => {
    let value = pendingText
    if (trimEnd) value = value.replace(/\s+$/u, '')
    if (value) {
      segments.push({ type: 'text', value, start: textStart, end: endOffset, line: lineOfOffset(starts, textStart) })
    }
    pendingText = ''
  }
  const appendText = (value, offset) => {
    if (!pendingText) textStart = offset
    pendingText += value
  }

  while (i < text.length) {
    const open = text.indexOf('<%', i)
    if (open === -1) {
      appendText(text.slice(i), i)
      i = text.length
      break
    }
    if (open > i) {
      appendText(text.slice(i, open), i)
      i = open
    }
    if (text.startsWith('<%%', i)) {
      appendText('<%', i)
      i += 3
      continue
    }
    const next = text[i + 2]
    let type = 'script'
    let contentStart = i + 2
    let trimBefore = false
    if (next === '=') { type = 'escape'; contentStart = i + 3 }
    else if (next === '-') { type = 'raw'; contentStart = i + 3 }
    else if (next === '#') { type = 'comment'; contentStart = i + 3 }
    else if (next === '_') { contentStart = i + 3; trimBefore = true }

    flushText(i, trimBefore)

    const close = text.indexOf('%>', contentStart)
    if (close === -1) {
      segments.push({
        type, value: text.slice(contentStart), start: i, end: text.length,
        line: lineOfOffset(starts, i), unterminated: true,
      })
      i = text.length
      break
    }
    const before = text[close - 1]
    let contentEnd = close
    let trimAfter = null
    if (before === '-' || before === '_') { trimAfter = before; contentEnd = close - 1 }
    segments.push({
      type, value: text.slice(contentStart, contentEnd), start: i, end: close + 2,
      line: lineOfOffset(starts, i),
    })
    i = close + 2
    if (trimAfter === '-') {
      if (text[i] === '\r' && text[i + 1] === '\n') i += 2
      else if (text[i] === '\n') i += 1
    } else if (trimAfter === '_') {
      while (i < text.length && /\s/u.test(text[i])) i += 1
    }
  }
  flushText(text.length, false)
  return segments
}

function segmentStats(segments, sourceLength) {
  const stats = {
    chars: sourceLength,
    textChars: 0,
    scriptChars: 0,
    outputChars: 0,
    tags: 0,
    textSegments: 0,
    scriptSegments: 0,
    outputSegments: 0,
    commentSegments: 0,
  }
  for (const seg of segments) {
    if (seg.type === 'text') {
      stats.textChars += seg.value.length
      stats.textSegments += 1
      continue
    }
    stats.tags += 1
    if (seg.type === 'script') { stats.scriptChars += seg.value.length; stats.scriptSegments += 1 }
    else if (seg.type === 'escape' || seg.type === 'raw') { stats.outputChars += seg.value.length; stats.outputSegments += 1 }
    else if (seg.type === 'comment') stats.commentSegments += 1
  }
  return stats
}

// 把 EJS 片段拼成可被 acorn 解析的函数体，并保留“生成行 -> 模板行”的映射。
function buildAnalysisSource(segments) {
  const parts = []
  const lineMap = [0]
  let genLine = 1
  const add = (chunk, templateLine) => {
    if (!chunk) return
    parts.push(chunk)
    let newlines = 0
    for (let i = 0; i < chunk.length; i += 1) {
      if (chunk[i] === '\n') {
        newlines += 1
        genLine += 1
        lineMap[genLine - 1] = templateLine > 0 ? templateLine + newlines : 0
      }
    }
  }
  add('async function __ejs_template(locals) {\n', 0)
  for (const seg of segments) {
    if (seg.type === 'text') add(`;__append(${JSON.stringify(seg.value)});\n`, seg.line)
    else if (seg.type === 'script') add(`${seg.value}\n`, seg.line)
    else if (seg.type === 'escape') add(`;__append(__escape((${seg.value})));\n`, seg.line)
    else if (seg.type === 'raw') add(`;__append((${seg.value}));\n`, seg.line)
  }
  add('}\n', 0)
  return { code: parts.join(''), lineMap }
}

function staticEval(node) {
  if (!node || typeof node.type !== 'string') return { ok: false }
  switch (node.type) {
    case 'Literal':
      if (node.regex) return { ok: false }
      return { ok: true, value: node.value }
    case 'TemplateLiteral':
      if (node.expressions.length) return { ok: false }
      return { ok: true, value: node.quasis.map(q => q.value.cooked ?? q.value.raw).join('') }
    case 'UnaryExpression': {
      const arg = staticEval(node.argument)
      if (!arg.ok) return { ok: false }
      if (node.operator === '-') return { ok: true, value: -arg.value }
      if (node.operator === '+') return { ok: true, value: +arg.value }
      if (node.operator === '!') return { ok: true, value: !arg.value }
      if (node.operator === '~') return { ok: true, value: ~arg.value }
      return { ok: false }
    }
    case 'BinaryExpression': {
      const left = staticEval(node.left)
      const right = staticEval(node.right)
      if (!left.ok || !right.ok) return { ok: false }
      const a = left.value
      const b = right.value
      switch (node.operator) {
        case '+': return { ok: true, value: a + b }
        case '-': return { ok: true, value: a - b }
        case '*': return { ok: true, value: a * b }
        case '/': return { ok: true, value: a / b }
        case '%': return { ok: true, value: a % b }
        case '**': return { ok: true, value: a ** b }
        default: return { ok: false }
      }
    }
    case 'ArrayExpression': {
      const values = []
      for (const element of node.elements) {
        if (!element || element.type === 'SpreadElement') return { ok: false }
        const evaluated = staticEval(element)
        if (!evaluated.ok) return { ok: false }
        values.push(evaluated.value)
      }
      return { ok: true, value: values }
    }
    case 'ObjectExpression': {
      const value = {}
      for (const prop of node.properties) {
        if (prop.type !== 'Property' || prop.kind !== 'init' || prop.method) return { ok: false }
        const key = propKey(prop)
        if (key === null) return { ok: false }
        const evaluated = staticEval(prop.value)
        if (!evaluated.ok) return { ok: false }
        value[key] = evaluated.value
      }
      return { ok: true, value }
    }
    default:
      return { ok: false }
  }
}

function propKey(prop) {
  if (!prop || prop.type !== 'Property') return null
  if (!prop.computed && prop.key.type === 'Identifier') return prop.key.name
  if (prop.key.type === 'Literal' && (typeof prop.key.value === 'string' || typeof prop.key.value === 'number')) {
    return String(prop.key.value)
  }
  return null
}

function pickLongest(paths) {
  const usable = paths.filter(path => path !== null && path !== undefined)
  if (!usable.length) return null
  usable.sort((a, b) => b.length - a.length)
  return usable[0]
}

function joinPath(base, prop) {
  return base ? `${base}.${prop}` : String(prop)
}

function makeContext(code, lineMap) {
  const src = node => (node ? code.slice(node.start, node.end).trim() : '')
  const lineOf = node => (node && node.loc ? (lineMap[node.loc.start.line - 1] || null) : null)
  return { src, lineOf }
}

function analyzeAst(ast, code, lineMap) {
  const { src, lineOf } = makeContext(code, lineMap)
  const out = {
    dependencies: [], tables: [], branches: [], loops: [], outputs: [], staticText: [], helpers: [], dynamic: [],
  }
  const aliases = new Map()
  const tableMap = new Map()
  const internalFunctions = new Set()
  const dependencySeen = new Set()
  const helperMap = new Map()

  const addDep = dep => {
    const key = `${dep.kind}\u0000${dep.path}\u0000${dep.scope ?? ''}\u0000${dep.via ?? ''}\u0000${dep.dynamic ? 'dyn' : ''}`
    if (dependencySeen.has(key)) return
    dependencySeen.add(key)
    out.dependencies.push(dep)
  }

  const memberPropName = member => {
    if (member.computed) {
      if (member.property.type === 'Literal' && (typeof member.property.value === 'string' || typeof member.property.value === 'number')) {
        return String(member.property.value)
      }
      return null
    }
    if (member.property.type === 'Identifier') return member.property.name
    return null
  }

  function inferStatePath(node) {
    if (!node || typeof node.type !== 'string') return null
    switch (node.type) {
      case 'ChainExpression':
        return inferStatePath(node.expression)
      case 'Identifier':
        if (node.name === 'stat_data') return ''
        return aliases.has(node.name) ? aliases.get(node.name) : null
      case 'MemberExpression': {
        const base = inferStatePath(node.object)
        if (base === null) return null
        const prop = memberPropName(node)
        if (prop === null) return null
        return joinPath(base, prop)
      }
      case 'ConditionalExpression':
        return pickLongest([inferStatePath(node.consequent), inferStatePath(node.alternate)])
      case 'LogicalExpression':
        return pickLongest([inferStatePath(node.left), inferStatePath(node.right)])
      default:
        return null
    }
  }

  const cellValue = node => {
    const evaluated = staticEval(node)
    if (evaluated.ok) return { value: evaluated.value, literal: true }
    return { expr: src(node), literal: false }
  }

  function countRowCells(rows) {
    let cells = 0
    let literals = 0
    for (const row of rows) {
      const values = Array.isArray(row) ? row : row && typeof row === 'object' ? Object.values(row) : [row]
      for (const value of values) {
        cells += 1
        const literalValue = !(value && typeof value === 'object' && typeof value.expr === 'string' && Object.keys(value).length === 1)
        if (literalValue) literals += 1
      }
    }
    return { cells, literals }
  }

  function extractArrayTable(node, name) {
    const rows = []
    let objectRows = 0
    let arrayRows = 0
    const columns = []
    const columnSeen = new Set()
    for (const element of node.elements) {
      if (!element) { rows.push(null); continue }
      if (element.type === 'SpreadElement') { rows.push({ expr: src(element) }); continue }
      if (element.type === 'ObjectExpression') {
        const row = {}
        let ok = true
        for (const prop of element.properties) {
          const key = propKey(prop)
          if (key === null || prop.kind !== 'init') { ok = false; break }
          const cell = cellValue(prop.value)
          row[key] = cell.literal ? cell.value : { expr: cell.expr }
          if (!columnSeen.has(key)) { columnSeen.add(key); columns.push(key) }
        }
        if (!ok) { rows.push({ expr: src(element) }); continue }
        objectRows += 1
        rows.push(row)
        continue
      }
      if (element.type === 'ArrayExpression') {
        const row = []
        for (const cellNode of element.elements) {
          if (!cellNode || cellNode.type === 'SpreadElement') { row.push(cellNode ? { expr: src(cellNode) } : null); continue }
          const cell = cellValue(cellNode)
          row.push(cell.literal ? cell.value : { expr: cell.expr })
        }
        arrayRows += 1
        rows.push(row)
        continue
      }
      const cell = cellValue(element)
      rows.push(cell.literal ? cell.value : { expr: cell.expr })
    }
    const total = rows.length
    let kind = 'array'
    if (total > 0 && objectRows === total) kind = 'array-of-objects'
    else if (total > 0 && arrayRows === total) kind = 'array-of-arrays'
    const counts = countRowCells(rows)
    return {
      name, kind, rowCount: total, columns: kind === 'array-of-objects' ? columns : null, rows,
      cells: counts.cells, literalCells: counts.literals, line: lineOf(node),
    }
  }

  function extractObjectTable(node, name) {
    const props = node.properties.filter(p => p && p.type === 'Property' && p.kind === 'init')
    if (props.length < 2) return null
    const structured = props.every(p => p.value && (p.value.type === 'ArrayExpression' || p.value.type === 'ObjectExpression'))
    if (!structured) return null
    const rows = {}
    const columns = []
    let allArrays = true
    for (const prop of props) {
      const key = propKey(prop)
      if (key === null) return null
      columns.push(key)
      if (prop.value.type !== 'ArrayExpression') allArrays = false
      rows[key] = cellValue(prop.value)
    }
    const rowValues = columns.map(key => (rows[key].literal ? rows[key].value : { expr: rows[key].expr }))
    const normalizedRows = {}
    columns.forEach((key, index) => { normalizedRows[key] = rowValues[index] })
    const counts = countRowCells([normalizedRows])
    return {
      name, kind: allArrays ? 'object-of-arrays' : 'object', rowCount: props.length, columns, rows: normalizedRows,
      cells: counts.cells, literalCells: counts.literals, line: lineOf(node),
    }
  }

  function extractTable(node, name) {
    if (!node || !name) return null
    if (node.type === 'ArrayExpression') {
      if (!node.elements.length) return null
      return extractArrayTable(node, name)
    }
    if (node.type === 'ObjectExpression') return extractObjectTable(node, name)
    return null
  }

  function handleAssignable(name, initNode) {
    if (!name || !initNode) return
    const inferred = inferStatePath(initNode)
    if (inferred !== null) aliases.set(name, inferred)
    const table = extractTable(initNode, name)
    if (table) {
      out.tables.push(table)
      tableMap.set(name, table)
    }
  }

  function getCallScope(node) {
    const arg = node.arguments[1]
    if (!arg || arg.type !== 'ObjectExpression') return undefined
    for (const prop of arg.properties) {
      if (prop.type !== 'Property' || prop.kind !== 'init') continue
      const key = propKey(prop)
      if (key === 'scope' && prop.value.type === 'Literal' && typeof prop.value.value === 'string') return prop.value.value
    }
    return undefined
  }

  function recordGetvar(node) {
    const arg = node.arguments[0]
    const scope = getCallScope(node)
    if (arg && arg.type === 'Literal' && typeof arg.value === 'string') {
      const path = arg.value.trim()
      const raw = src(node).slice(0, 240)
      if (path.startsWith('stat_data.')) {
        const dep = { kind: 'state', path: path.slice('stat_data.'.length), via: 'getvar', raw }
        if (scope) dep.scope = scope
        addDep(dep)
      } else {
        const dep = { kind: 'getvar', path, raw }
        if (scope) dep.scope = scope
        addDep(dep)
      }
    } else if (arg) {
      addDep({ kind: 'getvar', path: src(arg), dynamic: true, raw: src(node).slice(0, 240) })
    }
  }

  function recordLodashGet(node) {
    const [objectNode, pathNode] = node.arguments
    const base = inferStatePath(objectNode)
    const raw = src(node).slice(0, 240)
    if (pathNode && pathNode.type === 'Literal' && typeof pathNode.value === 'string') {
      const propPath = pathNode.value.trim()
      if (base !== null) addDep({ kind: 'state', path: joinPath(base, propPath), via: 'lodash', raw })
      else addDep({ kind: 'get', path: propPath, via: 'lodash', raw })
    } else if (base !== null) {
      addDep({ kind: 'state', path: base, via: 'lodash', raw, dynamic: true })
    }
  }

  function recordHelper(node, name) {
    let entry = helperMap.get(name)
    if (!entry) {
      entry = { name, count: 0, argSamples: [] }
      helperMap.set(name, entry)
      out.helpers.push(entry)
    }
    entry.count += 1
    for (const arg of node.arguments.slice(0, 2)) {
      const sample = src(arg).slice(0, 120)
      if (sample && entry.argSamples.length < 3 && !entry.argSamples.includes(sample)) entry.argSamples.push(sample)
    }
  }

  const dynamicSeen = new Set()
  function recordDynamic(reason, detail, line) {
    const key = `${reason}\u0000${detail}`
    if (dynamicSeen.has(key)) return
    dynamicSeen.add(key)
    out.dynamic.push({ reason, detail: detail || '', line: line ?? null })
  }

  function collectDeclarations(node) {
    if (!node || typeof node.type !== 'string') return
    if (node.type === 'FunctionDeclaration' && node.id) internalFunctions.add(node.id.name)
    if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier' && node.init
      && (node.init.type === 'FunctionExpression' || node.init.type === 'ArrowFunctionExpression')) {
      internalFunctions.add(node.id.name)
    }
    if ((node.type === 'FunctionExpression' || node.type === 'FunctionDeclaration') && node.id) internalFunctions.add(node.id.name)
    for (const key of Object.keys(node)) {
      if (SKIP_CHILD_KEYS.has(key)) continue
      const child = node[key]
      if (Array.isArray(child)) {
        for (const item of child) if (item && typeof item.type === 'string') collectDeclarations(item)
      } else if (child && typeof child.type === 'string') collectDeclarations(child)
    }
  }

  function walkChildren(node, guard) {
    for (const key of Object.keys(node)) {
      if (SKIP_CHILD_KEYS.has(key)) continue
      const child = node[key]
      if (Array.isArray(child)) {
        for (const item of child) if (item && typeof item.type === 'string') walk(item, guard, node)
      } else if (child && typeof child.type === 'string') walk(child, guard, node)
    }
  }

  function visitIf(node, guard, kind) {
    const condition = src(node.test)
    out.branches.push({ type: kind, condition, guardBefore: guard.slice(), line: lineOf(node) })
    walk(node.test, guard, node)
    walk(node.consequent, guard.concat([{ op: 'if', condition }]), node)
    if (node.alternate) {
      const elseGuard = guard.concat([{ op: 'not', condition }])
      if (node.alternate.type === 'IfStatement') visitIf(node.alternate, elseGuard, 'else-if')
      else {
        out.branches.push({ type: 'else', condition: null, guardBefore: elseGuard, line: lineOf(node.alternate) })
        walk(node.alternate, elseGuard, node)
      }
    }
  }

  function loopHeader(node) {
    return code.slice(node.start, node.body ? node.body.start : node.end).trim()
  }

  function recordLoop(type, node, header, target, guardBefore) {
    let literal = false
    let rows = null
    if (target && target.node) {
      if (target.node.type === 'ArrayExpression') { literal = true; rows = target.node.elements.length }
      else if (target.node.type === 'Identifier' && tableMap.has(target.node.name)) {
        literal = true
        rows = tableMap.get(target.node.name).rowCount
      }
    }
    const entry = { type, header, target: target ? target.text : null, literal, rows, line: lineOf(node) }
    out.loops.push(entry)
    if (!literal) recordDynamic('non-literal-loop', header, lineOf(node))
    return entry
  }

  function walk(node, guard, parent) {
    if (!node || typeof node.type !== 'string') return
    switch (node.type) {
      case 'IfStatement':
        return visitIf(node, guard, 'if')
      case 'ConditionalExpression': {
        const condition = src(node.test)
        out.branches.push({ type: 'ternary', condition, guardBefore: guard.slice(), line: lineOf(node) })
        walk(node.test, guard, node)
        walk(node.consequent, guard.concat([{ op: 'if', condition }]), node)
        walk(node.alternate, guard.concat([{ op: 'not', condition }]), node)
        return
      }
      case 'ForStatement': {
        const header = loopHeader(node)
        recordLoop('for', node, header, null, guard)
        walk(node.init, guard, node)
        walk(node.test, guard, node)
        walk(node.update, guard, node)
        walk(node.body, guard.concat([{ op: 'loop', header }]), node)
        return
      }
      case 'ForOfStatement':
      case 'ForInStatement': {
        const header = loopHeader(node)
        const target = { node: node.right, text: src(node.right) }
        recordLoop(node.type === 'ForOfStatement' ? 'for-of' : 'for-in', node, header, target, guard)
        walk(node.right, guard, node)
        walk(node.left, guard, node)
        walk(node.body, guard.concat([{ op: 'loop', header }]), node)
        return
      }
      case 'WhileStatement':
      case 'DoWhileStatement': {
        const header = loopHeader(node)
        recordLoop(node.type === 'WhileStatement' ? 'while' : 'do-while', node, header, null, guard)
        walk(node.test, guard, node)
        walk(node.body, guard.concat([{ op: 'loop', header }]), node)
        return
      }
      case 'CallExpression': {
        const callee = node.callee
        if (callee.type === 'Identifier' && callee.name === '__append') {
          const arg = node.arguments[0]
          if (arg && arg.type === 'Literal' && typeof arg.value === 'string') {
            out.staticText.push({ text: arg.value, guard: guard.slice(), line: lineOf(node) })
            return
          }
          if (arg && arg.type === 'CallExpression' && arg.callee.type === 'Identifier' && arg.callee.name === '__escape') {
            const exprNode = arg.arguments[0]
            out.outputs.push({ expr: src(exprNode), guard: guard.slice(), line: lineOf(node) })
            walk(exprNode, guard, node)
            return
          }
          if (arg) {
            out.outputs.push({ expr: src(arg), guard: guard.slice(), line: lineOf(node) })
            walk(arg, guard, node)
          }
          return
        }
        if (callee.type === 'Identifier') {
          const name = callee.name
          if (name === 'getvar') recordGetvar(node)
          else if (name === 'eval') recordDynamic('dynamic-eval', src(node).slice(0, 120), lineOf(node))
          else if (name !== '__escape' && !internalFunctions.has(name) && !BUILTIN_GLOBALS.has(name)) recordHelper(node, name)
        } else if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier') {
          const prop = callee.property.name
          if (prop === 'forEach' || prop === 'map') {
            const targetNode = callee.object
            if (node.arguments.length) {
              const header = `${src(targetNode)}.${prop}(...)`
              recordLoop(prop, node, header, { node: targetNode, text: src(targetNode) }, guard)
              walk(targetNode, guard, node)
              node.arguments.forEach((arg, index) => walk(arg, index === 0 ? guard.concat([{ op: 'loop', header }]) : guard, node))
              return
            }
          }
          if (prop === 'get' && callee.object.type === 'Identifier' && callee.object.name === '_') recordLodashGet(node)
        }
        walk(callee, guard, node)
        for (const arg of node.arguments) walk(arg, guard, node)
        return
      }
      case 'NewExpression': {
        if (node.callee && node.callee.type === 'Identifier' && node.callee.name === 'Function') {
          recordDynamic('dynamic-eval', src(node).slice(0, 120), lineOf(node))
        }
        walk(node.callee, guard, node)
        for (const arg of node.arguments) walk(arg, guard, node)
        return
      }
      case 'VariableDeclaration': {
        for (const declarator of node.declarations) {
          if (declarator.id && declarator.id.type === 'Identifier') handleAssignable(declarator.id.name, declarator.init)
          walk(declarator.init, guard, node)
        }
        return
      }
      case 'AssignmentExpression': {
        if (node.operator === '=' && node.left.type === 'Identifier') handleAssignable(node.left.name, node.right)
        walk(node.left, guard, node)
        walk(node.right, guard, node)
        return
      }
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        if (node.id) internalFunctions.add(node.id.name)
        for (const param of node.params) walk(param, guard, node)
        walk(node.body, guard, node)
        return
      }
      case 'MemberExpression': {
        const parentIsMember = parent && parent.type === 'MemberExpression' && parent.object === node
        if (!parentIsMember) {
          const statePath = inferStatePath(node)
          if (statePath !== null) {
            addDep({ kind: 'state', path: statePath, via: 'member', raw: src(node).slice(0, 240) })
          }
        }
        walk(node.object, guard, node)
        if (node.computed) walk(node.property, guard, node)
        return
      }
      case 'ChainExpression':
        return walk(node.expression, guard, node)
      case 'SwitchStatement': {
        recordDynamic('switch', `switch (${src(node.discriminant)})`.slice(0, 160), lineOf(node))
        walk(node.discriminant, guard, node)
        for (const item of node.cases) walk(item, guard, node)
        return
      }
      case 'TryStatement': {
        recordDynamic('try', 'try/catch', lineOf(node))
        walk(node.block, guard, node)
        walk(node.handler, guard, node)
        walk(node.finalizer, guard, node)
        return
      }
      case 'WithStatement': {
        recordDynamic('with', `with (${src(node.object)})`.slice(0, 160), lineOf(node))
        walk(node.object, guard, node)
        walk(node.body, guard, node)
        return
      }
      case 'CatchClause':
        return walk(node.body, guard, node)
      case 'TemplateLiteral':
        for (const expr of node.expressions) walk(expr, guard, node)
        return
      case 'Property':
        if (node.computed) walk(node.key, guard, node)
        walk(node.value, guard, node)
        return
      case 'Literal':
      case 'Identifier':
      case 'ThisExpression':
      case 'Super':
      case 'MetaProperty':
      case 'EmptyStatement':
      case 'DebuggerStatement':
      case 'BreakStatement':
      case 'ContinueStatement':
        return
      default:
        return walkChildren(node, guard)
    }
  }

  collectDeclarations(ast)
  walk(ast, [], null)
  return { ...out, internalFunctions: [...internalFunctions], aliases: Object.fromEntries(aliases) }
}

function fallbackDependencies(source) {
  const deps = []
  const seen = new Set()
  const push = dep => {
    const key = `${dep.kind}\u0000${dep.path}`
    if (seen.has(key)) return
    seen.add(key)
    deps.push(dep)
  }
  for (const match of source.matchAll(/getvar\(\s*(['"])([^'"]+)\1/g)) {
    const path = match[2].trim()
    if (path.startsWith('stat_data.')) push({ kind: 'state', path: path.slice('stat_data.'.length), via: 'getvar', raw: match[0], fallback: true })
    else push({ kind: 'getvar', path, raw: match[0], fallback: true })
  }
  for (const match of source.matchAll(/stat_data((?:\??\.[A-Za-z0-9_$\u4e00-\u9fff]+)+)/g)) {
    const path = match[1].replace(/\?\./g, '.').replace(/^\./, '')
    push({ kind: 'state', path, via: 'member', raw: match[0], fallback: true })
  }
  return deps
}

function hasStaticText(text) {
  return HAS_EJS_PATTERN.test(String(text ?? ''))
}

export function analyzeEjsEntry(input) {
  const ref = typeof input?.ref === 'string' ? input.ref : ''
  const title = typeof input?.title === 'string' ? input.title : ''
  const content = typeof input?.content === 'string' ? input.content : String(input?.content ?? '')
  const enabled = input?.enabled !== false
  const segments = tokenizeEjs(content)
  const stats = segmentStats(segments, content.length)
  const result = {
    ref, title, enabled, ok: true, error: null, stats,
    dependencies: [], tables: [], branches: [], loops: [], outputs: [], staticText: [], helpers: [], dynamic: [],
  }

  let parsedSource
  let ast
  try {
    parsedSource = buildAnalysisSource(segments)
    ast = parse(parsedSource.code, { ecmaVersion: 'latest', sourceType: 'script' })
  } catch (error) {
    const line = error && error.loc && parsedSource ? (parsedSource.lineMap[error.loc.line - 1] || null) : null
    result.ok = false
    result.error = { message: error && error.message ? error.message : String(error), line }
    result.dependencies = fallbackDependencies(content)
    result.dynamic.push({ reason: 'parse-error', detail: result.error.message.slice(0, 200), line })
    return finalizeReport(result, segments, content)
  }

  const analysis = analyzeAst(ast, parsedSource.code, parsedSource.lineMap)
  result.dependencies = analysis.dependencies
  result.tables = analysis.tables
  result.branches = analysis.branches
  result.loops = analysis.loops
  result.outputs = analysis.outputs
  result.staticText = analysis.staticText
  result.helpers = analysis.helpers
  result.dynamic = analysis.dynamic
  return finalizeReport(result, segments, content)
}

function finalizeReport(result, segments, content) {
  const staticTextChars = result.staticText.reduce((sum, item) => sum + item.text.length, 0)
  const guardedStaticTextChars = result.staticText.reduce((sum, item) => sum + (item.guard.length ? item.text.length : 0), 0)
  const stats = {
    ...result.stats,
    staticTextFragments: result.staticText.length,
    staticTextChars,
    guardedStaticTextChars,
    outputs: result.outputs.length,
    branches: result.branches.length,
    loops: result.loops.length,
    literalLoops: result.loops.filter(item => item.literal).length,
    tables: result.tables.length,
    dependencies: result.dependencies.length,
    helpers: result.helpers.length,
    dynamic: result.dynamic.length,
  }
  stats.scriptShare = stats.textChars + stats.scriptChars + stats.outputChars > 0
    ? round4(stats.scriptChars / (stats.textChars + stats.scriptChars + stats.outputChars))
    : 0
  stats.guardedShare = staticTextChars > 0 ? round4(guardedStaticTextChars / staticTextChars) : 0
  result.stats = stats
  result.segments = segments
    .filter(seg => seg.type !== 'text')
    .map(seg => ({ type: seg.type, length: seg.value.length, line: seg.line }))
  return result
}

function round4(value) {
  return Math.round(value * 10000) / 10000
}

export function normalizeWorldbookEntries(input) {
  let name = ''
  let rawEntries = []
  if (Array.isArray(input)) {
    rawEntries = input
  } else if (input && typeof input === 'object') {
    name = typeof input.name === 'string' ? input.name : ''
    if (Array.isArray(input.entries)) rawEntries = input.entries
    else if (input.entries && typeof input.entries === 'object') {
      rawEntries = Object.keys(input.entries)
        .sort((a, b) => (Number(a) || 0) - (Number(b) || 0))
        .map(key => input.entries[key])
    }
  }
  const entries = []
  rawEntries.forEach((raw, index) => {
    if (!raw || typeof raw !== 'object') return
    const enabled = raw.enabled !== false && raw.disable !== true
    const content = typeof raw.content === 'string' ? raw.content : String(raw.content ?? '')
    const title = String(raw.title ?? raw.comment ?? raw.name ?? '').trim() || `entry:${index}`
    const ref = typeof raw.ref === 'string' && raw.ref.trim() ? raw.ref.trim() : `entry:${index}`
    entries.push({ ref, title, enabled, content, index })
  })
  return { name, entries }
}

export function analyzeWorldbook(input, options = {}) {
  const includeDisabled = options.includeDisabled === true
  const { name, entries } = normalizeWorldbookEntries(input)
  const enabled = entries.filter(entry => entry.enabled)
  const disabled = entries.filter(entry => !entry.enabled)
  const candidates = entries
    .filter(entry => includeDisabled || entry.enabled)
    .filter(entry => hasStaticText(entry.content))
  const analyses = candidates.map(entry => analyzeEjsEntry(entry))

  const summary = {
    totalEntries: entries.length,
    enabledEntries: enabled.length,
    disabledEntries: disabled.length,
    ejsEntries: analyses.length,
    ejsEnabled: analyses.filter(item => item.enabled).length,
    ejsDisabled: analyses.filter(item => !item.enabled).length,
    parseOk: analyses.filter(item => item.ok).length,
    parseFailed: analyses.filter(item => !item.ok).length,
    chars: 0, textChars: 0, scriptChars: 0, outputChars: 0,
    staticTextChars: 0, guardedStaticTextChars: 0,
    outputs: 0, branches: 0, loops: 0, literalLoops: 0, tables: 0, dependencies: 0, helpers: 0, dynamic: 0,
  }
  for (const item of analyses) {
    const s = item.stats
    summary.chars += s.chars
    summary.textChars += s.textChars
    summary.scriptChars += s.scriptChars
    summary.outputChars += s.outputChars
    summary.staticTextChars += s.staticTextChars
    summary.guardedStaticTextChars += s.guardedStaticTextChars
    summary.outputs += s.outputs
    summary.branches += s.branches
    summary.loops += s.loops
    summary.literalLoops += s.literalLoops
    summary.tables += s.tables
    summary.dependencies += s.dependencies
    summary.helpers += s.helpers
    summary.dynamic += s.dynamic
  }
  const bodyChars = summary.textChars + summary.scriptChars + summary.outputChars
  summary.scriptShare = bodyChars > 0 ? round4(summary.scriptChars / bodyChars) : 0
  summary.guardedShare = summary.staticTextChars > 0 ? round4(summary.guardedStaticTextChars / summary.staticTextChars) : 0

  return {
    schema: EJS_STATIC_REPORT_SCHEMA,
    name,
    summary,
    entries: analyses,
  }
}

export function formatSummaryReport(report) {
  const s = report.summary
  const percent = value => `${(value * 100).toFixed(1)}%`
  const lines = []
  lines.push(`世界书：${report.name || '(未命名)'}`)
  lines.push(`条目 ${s.totalEntries}（启用 ${s.enabledEntries}、停用 ${s.disabledEntries}）；启用含 EJS ${s.ejsEnabled} 条；解析成功 ${s.parseOk}、失败 ${s.parseFailed}`)
  lines.push(`EJS 条目总字数 ${s.chars}；正文文本 ${s.textChars}、EJS 代码 ${s.scriptChars}、输出表达式 ${s.outputChars}；代码占比 ${percent(s.scriptShare)}`)
  lines.push(`静态文本片段 ${s.staticTextChars} 字（受条件保护 ${s.guardedStaticTextChars} 字，${percent(s.guardedShare)}）；输出 ${s.outputs}；分支 ${s.branches}；循环 ${s.loops}（字面量目标 ${s.literalLoops}）；数据表 ${s.tables}；依赖 ${s.dependencies}；外部辅助函数 ${s.helpers}；动态结构 ${s.dynamic}`)
  lines.push('')
  lines.push('标题 | ok | 字数 | 代码占比 | 静态文本(受保护) | 分支 | 循环 | 表 | 依赖 | 动态')
  for (const item of report.entries) {
    const st = item.stats
    lines.push([
      item.title,
      item.ok ? 'Y' : 'N',
      st.chars,
      percent(st.scriptShare),
      `${st.staticTextChars}(${st.guardedStaticTextChars})`,
      st.branches,
      `${st.loops}/${st.literalLoops}`,
      st.tables,
      st.dependencies,
      st.dynamic,
    ].join(' | '))
  }
  return lines.join('\n')
}
