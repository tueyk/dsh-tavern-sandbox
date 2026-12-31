#!/usr/bin/env node
// EJS 世界书条目静态解析报告 CLI（只读世界书 JSON，不执行模板）。
// 用法：
//   node tools/ejs-static-report.mjs <世界书.json> [选项]
// 选项：
//   --json                    打印完整 JSON（含逐条 staticText / outputs / tables 等）
//   --entry <标题或 ref>      只打印指定条目完整 JSON（可重复）
//   --include-disabled        包含停用条目
//   --out <文件>              把完整 JSON 写入文件
//   --help                    显示帮助

import { readFileSync, writeFileSync } from 'node:fs'
import { analyzeWorldbook, formatSummaryReport } from '../lib/ejs-static.mjs'

function usage() {
  return [
    '用法：node tools/ejs-static-report.mjs <世界书.json> [--json] [--entry <标题或ref>]... [--include-disabled] [--out <文件>]',
    '只读解析世界书 JSON 里的 EJS 条目，不执行模板、不调用模型。',
  ].join('\n')
}

function parseArgs(argv) {
  const options = { input: '', json: false, entries: [], includeDisabled: false, out: '', help: false }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') options.json = true
    else if (arg === '--include-disabled') options.includeDisabled = true
    else if (arg === '--help' || arg === '-h') options.help = true
    else if (arg === '--entry') { options.entries.push(argv[i + 1] ?? ''); i += 1 }
    else if (arg === '--out') { options.out = argv[i + 1] ?? ''; i += 1 }
    else if (!arg.startsWith('-') && !options.input) options.input = arg
    else throw new Error(`未知参数：${arg}`)
  }
  return options
}

function main() {
  let options
  try {
    options = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(error.message)
    console.error(usage())
    process.exitCode = 2
    return
  }
  if (options.help || !options.input) {
    console.log(usage())
    return
  }
  const raw = JSON.parse(readFileSync(options.input, 'utf8'))
  const report = analyzeWorldbook(raw, { includeDisabled: options.includeDisabled })

  if (options.out) writeFileSync(options.out, JSON.stringify(report, null, 2))

  if (options.entries.length) {
    for (const key of options.entries) {
      const matched = report.entries.filter(item => item.title === key || item.ref === key)
      if (!matched.length) {
        console.error(`未找到条目：${key}`)
        process.exitCode = 1
        continue
      }
      for (const item of matched) console.log(JSON.stringify(item, null, 2))
    }
    return
  }
  if (options.json) {
    console.log(JSON.stringify(report, null, 2))
    return
  }
  console.log(formatSummaryReport(report))
  if (options.out) console.log(`\n完整报告已写入：${options.out}`)
}

main()
