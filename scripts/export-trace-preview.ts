/**
 * 临时脚本：用新构建的 viewer.html + 现有 trace 数据生成自包含预览 HTML
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { adaptTraceRecords } from '../src/services/trace/viewer/src/viewer/data/adapt'

const files = [
  join(homedir(), '.claude/traces/2026-08-13/769cd513-4956-44e9-86ac-d0f79bb31bdd.jsonl'),
  join(homedir(), '.claude/traces/2026-08-12/06018954-4f3a-402c-bcdd-ad7f7d5c30d5.jsonl'),
]

const allEntries: ReturnType<typeof adaptTraceRecords> = []
for (const f of files) {
  const text = readFileSync(f, 'utf-8')
  const records: unknown[] = []
  for (const line of text.trim().split('\n')) {
    if (!line.trim()) continue
    try {
      records.push(JSON.parse(line))
    } catch {
      // 跳过无效行
    }
  }
  // 逐文件适配，避免跨 session 的 turn 号冲突互相覆盖
  allEntries.push(...adaptTraceRecords(records))
}

const entries = allEntries
console.log(`adaptTraceRecords -> ${entries.length} entries`)

const template = readFileSync('src/services/trace/viewer/dist/viewer.html', 'utf-8')
const jsonStr = JSON.stringify(entries)
const dataBase64 = btoa(unescape(encodeURIComponent(jsonStr)))
const exportHtml = template.replace(
  '</head>',
  `<script>window._traceData = JSON.parse(decodeURIComponent(escape(atob('${dataBase64}'))));</` + `script></head>`
)

const out = 'docs/trace-preview-2026-08-13.html'
writeFileSync(out, exportHtml)
console.log(`written: ${out} (${exportHtml.length} bytes)`)
