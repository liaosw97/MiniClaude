/**
 * P0 wire/cache 观测日志分析器
 *
 * 读取 `--debug` / `--debug-file` 产生的 debug 日志，把 `api: cache-obs` 摘要
 * 解析成请求表、usage 表、前缀事件与判定结论。
 *
 * 设计约束（计划 §4.7）：
 * - 不计算命中率。hit/miss 口径未经账单验证前，只做字段可用性判定。
 * - prefixTruncated=true 必须显式告警，不得读作「前缀未变」。
 *
 * 用法：
 *   bun run scripts/analyze-cache-obs.ts ./cache-obs-1.log
 *   bun run scripts/analyze-cache-obs.ts ./a.log ./b.log --json
 *   cat cache-obs.log | bun run scripts/analyze-cache-obs.ts
 */

import { readFileSync } from 'fs'

const RECORD_PATTERN = /cache-obs\s+(request|usage)\s+(.*)$/

export type ComparisonStatus = 'unavailable' | 'compared' | 'rebaselined'

export type RequestRecord = {
  requestId: string
  turn: number
  requestHash: string
  /** 血缘键哈希；旧版日志没有该字段时为空串 */
  lineage: string
  comparisonStatus: ComparisonStatus
  prefixBrokenAt: number | null
  messagesAppendOnly: boolean | null
  prefixTruncated: boolean
  modelChanged: boolean | null
  toolsChanged: boolean | null
  systemChanged: boolean | null
}

export type UsageRecord = {
  requestId: string
  turn: number
  source: string
  hit: number | null
  hitFields: string[]
  miss: number | null
  missFields: string[]
  creation: number | null
  creationFields: string[]
  prompt: number | null
  completion: number | null
}

export type ParsedCacheObservation = {
  requests: RequestRecord[]
  usages: UsageRecord[]
  /** 提到 cache-obs 但无法解析的行数 */
  ignored: number
}

export type CacheObservationVerdict = 'no-data' | 'hit-field-absent' | 'hit-field-reported'

function parsePairs(raw: string): Record<string, string> {
  const pairs: Record<string, string> = {}
  for (const token of raw.trim().split(/\s+/)) {
    const eq = token.indexOf('=')
    if (eq <= 0) continue
    pairs[token.slice(0, eq)] = token.slice(eq + 1)
  }
  return pairs
}

function toNumberOrNull(value: string | undefined): number | null {
  if (value === undefined || value === 'null') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function toFieldList(value: string | undefined): string[] {
  if (!value || value === 'none') return []
  return value.split(',').filter(Boolean)
}

function toBoolean(value: string | undefined): boolean {
  return value === 'true'
}

function toBooleanOrNull(value: string | undefined): boolean | null {
  if (value === 'true') return true
  if (value === 'false') return false
  return null
}

/**
 * 旧版日志（2026-11-10 及更早）没有 comparisonStatus / messagesAppendOnly 字段：
 * - 带 `appendOnly=` 的旧构建：说明做过逐条比较，null 断点 = 比较后无差异 → compared
 * - 更早的构建只能输出 prefixBrokenAt：null ⇒ 没有基线（首条请求）→ unavailable
 * 不做这个兼容会把旧日志里真实存在的断裂事件读成 unavailable（自相矛盾）。
 */
function parseComparisonStatus(pairs: Record<string, string>): ComparisonStatus {
  const raw = pairs.comparisonStatus
  if (raw === 'compared' || raw === 'rebaselined' || raw === 'unavailable') return raw
  if (pairs.prefixBrokenAt === undefined) return 'unavailable'
  if (pairs.appendOnly !== undefined) return 'compared'
  return pairs.prefixBrokenAt === 'null' ? 'unavailable' : 'compared'
}

function parseRequest(pairs: Record<string, string>): RequestRecord | null {
  const turn = toNumberOrNull(pairs.turn)
  if (turn === null) return null
  return {
    requestId: pairs.requestId ?? '',
    turn,
    requestHash: pairs.requestHash ?? '',
    lineage: pairs.lineage ?? '',
    comparisonStatus: parseComparisonStatus(pairs),
    prefixBrokenAt: toNumberOrNull(pairs.prefixBrokenAt),
    messagesAppendOnly: toBooleanOrNull(pairs.messagesAppendOnly ?? pairs.appendOnly),
    prefixTruncated: toBoolean(pairs.prefixTruncated),
    modelChanged: toBooleanOrNull(pairs.modelChanged),
    toolsChanged: toBooleanOrNull(pairs.toolsChanged),
    systemChanged: toBooleanOrNull(pairs.systemChanged),
  }
}

function parseUsage(pairs: Record<string, string>): UsageRecord | null {
  const turn = toNumberOrNull(pairs.turn)
  if (turn === null) return null
  return {
    requestId: pairs.requestId ?? '',
    turn,
    source: pairs.source ?? 'unknown',
    hit: toNumberOrNull(pairs.hit),
    hitFields: toFieldList(pairs.hitFields),
    miss: toNumberOrNull(pairs.miss),
    missFields: toFieldList(pairs.missFields),
    creation: toNumberOrNull(pairs.creation),
    creationFields: toFieldList(pairs.creationFields),
    prompt: toNumberOrNull(pairs.prompt),
    completion: toNumberOrNull(pairs.completion),
  }
}

export function parseCacheObservationLog(text: string): ParsedCacheObservation {
  const requests: RequestRecord[] = []
  const usages: UsageRecord[] = []
  let ignored = 0

  for (const line of text.split(/\r?\n/)) {
    if (!line.includes('cache-obs')) continue
    const match = RECORD_PATTERN.exec(line)
    if (!match) {
      ignored++
      continue
    }
    const pairs = parsePairs(match[2] ?? '')
    const record = match[1] === 'request' ? parseRequest(pairs) : parseUsage(pairs)
    if (!record) {
      ignored++
      continue
    }
    if (match[1] === 'request') requests.push(record as RequestRecord)
    else usages.push(record as UsageRecord)
  }

  return { requests, usages, ignored }
}

/**
 * 判定 tree（计划 §4.7）：只有网关明确上报了 hit 字段才可能「可判定」。
 * 缺失字段一律标为不可判定，绝不把 input/prompt tokens 当 miss。
 */
export function judgeCacheObservation({
  usages,
}: Pick<ParsedCacheObservation, 'requests' | 'usages'>): CacheObservationVerdict {
  if (usages.length === 0) return 'no-data'
  return usages.some(usage => usage.hit !== null) ? 'hit-field-reported' : 'hit-field-absent'
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length)
}

function formatRequests(requests: RequestRecord[]): string {
  if (requests.length === 0) return '(no request observations)'
  const header = ['requestId', 'turn', 'requestHash', 'lineage', 'comparison', 'prefixBrokenAt', 'messagesAppendOnly', 'model', 'tools', 'system']
  const changed = (flag: boolean) => (flag ? 'CHANGED' : '-')
  const rows = requests.map(record => [
    String(record.requestId || '-'),
    String(record.turn),
    record.requestHash || '-',
    record.lineage || '-',
    String(record.comparisonStatus),
    record.prefixBrokenAt === null ? 'null' : String(record.prefixBrokenAt),
    record.messagesAppendOnly === null ? 'null' : String(record.messagesAppendOnly),
    record.modelChanged === null ? 'unknown' : changed(record.modelChanged),
    record.toolsChanged === null ? 'unknown' : changed(record.toolsChanged),
    record.systemChanged === null ? 'unknown' : changed(record.systemChanged),
  ])
  const widths = header.map((title, index) =>
    Math.max(title.length, ...rows.map(row => row[index]?.length ?? 0)),
  )
  const render = (cells: string[]) =>
    cells.map((cell, index) => pad(cell, widths[index] ?? cell.length)).join('  ')
  return [render(header), ...rows.map(render)].join('\n')
}

function formatUsages(usages: UsageRecord[]): string {
  if (usages.length === 0) return '(no usage observations)'
  const header = ['requestId', 'turn', 'source', 'hit', 'hitFields', 'miss', 'missFields', 'creation', 'creationFields', 'prompt', 'completion']
  const show = (value: number | null) => (value === null ? 'null' : String(value))
  const showFields = (fields: string[]) => (fields.length === 0 ? 'none' : fields.join('|'))
  const rows = usages.map(record => [
    String(record.requestId || '-'),
    String(record.turn),
    record.source,
    show(record.hit),
    showFields(record.hitFields),
    show(record.miss),
    showFields(record.missFields),
    show(record.creation),
    showFields(record.creationFields),
    show(record.prompt),
    show(record.completion),
  ])
  const widths = header.map((title, index) =>
    Math.max(title.length, ...rows.map(row => row[index]?.length ?? 0)),
  )
  const render = (cells: string[]) =>
    cells.map((cell, index) => pad(cell, widths[index] ?? cell.length)).join('  ')
  return [render(header), ...rows.map(render)].join('\n')
}

function formatPrefixEvents(requests: RequestRecord[]): string {
  const events: string[] = []
  let unavailableCount = 0
  for (const record of requests) {
    const id = `requestId=${record.requestId || '-'} turn=${record.turn}`
    if (record.comparisonStatus === 'unavailable') {
      unavailableCount += 1
    } else if (record.comparisonStatus === 'rebaselined') {
      // 消息数变少：压缩 fork / 摘要请求 / 侧链。不断言前缀断裂。
      events.push(`${id} rebaselined (message count shrank — compaction fork or sidecar)`)
    } else if (record.prefixBrokenAt !== null) {
      const lineageSwitch =
        record.systemChanged === true || record.toolsChanged === true || record.modelChanged === true
      events.push(
        `${id} prefixBrokenAt=${record.prefixBrokenAt}` +
          (lineageSwitch
            ? ' (同时 model/tools/system 变化 — 属换血缘，不可归因于消息改写)'
            : ''),
      )
    }
    const changes = [
      record.modelChanged === true ? 'model' : null,
      record.toolsChanged === true ? 'tools' : null,
      record.systemChanged === true ? 'system' : null,
    ].filter(Boolean)
    if (changes.length > 0) {
      events.push(`${id} changed=${changes.join('+')}`)
    }
  }
  if (unavailableCount > 0) {
    events.unshift(`comparison=unavailable × ${unavailableCount}（该血缘首条请求或无血缘键，无可比较基线）`)
  }
  return events.length === 0 ? '(none)' : events.join('\n')
}

function formatWarnings(requests: RequestRecord[], verdict: CacheObservationVerdict): string {
  const warnings: string[] = []
  const truncatedTurns = requests.filter(record => record.prefixTruncated).map(record => record.turn)
  if (truncatedTurns.length > 0) {
    // 计划 §4.9：truncated=true 必须显式告警，不得读作「前缀未变」
    warnings.push(
      `WARNING: turn=${truncatedTurns.join(',')} prefixTruncated=true — 消息数超过跟踪上限，该轮及之后的追加判定不成立，不得读作「前缀未变」`,
    )
  }
  const rebaselinedTurns = requests
    .filter(record => record.comparisonStatus === 'rebaselined')
    .map(record => record.turn)
  if (rebaselinedTurns.length > 0) {
    warnings.push(
      `INFO: turn=${rebaselinedTurns.join(',')} 为压缩 fork / 侧链（消息数变少），不断言前缀断裂`,
    )
  }
  if (verdict === 'hit-field-absent') {
    warnings.push(
      'WARNING: 网关未上报任何 hit 字段 — 当前数据不能判断缓存读取量，' +
        '不得用 prompt/input tokens 冒充 miss（计划 §4.7）',
    )
  }
  return warnings.length === 0 ? '' : warnings.join('\n')
}

export function formatCacheObservationReport(parsed: ParsedCacheObservation): string {
  const { requests, usages, ignored } = parsed
  const verdict = judgeCacheObservation(parsed)
  const sections = [
    `REQUESTS (${requests.length})`,
    formatRequests(requests),
    '',
    `USAGES (${usages.length})`,
    formatUsages(usages),
    '',
    'PREFIX EVENTS',
    formatPrefixEvents(requests),
    '',
    `VERDICT: ${verdict}`,
  ]
  const warnings = formatWarnings(requests, verdict)
  if (warnings) sections.push('', warnings)
  if (ignored > 0) sections.push('', `ignored cache-obs lines: ${ignored}`)
  return sections.join('\n')
}

function readInputs(files: string[]): string {
  if (files.length === 0) {
    return readFileSync(0, 'utf8')
  }
  return files.map(file => readFileSync(file, 'utf8')).join('\n')
}

function main(): void {
  const args = process.argv.slice(2)
  const json = args.includes('--json')
  const files = args.filter(arg => !arg.startsWith('--'))

  const parsed = parseCacheObservationLog(readInputs(files))
  if (json) {
    console.log(
      JSON.stringify({ ...parsed, verdict: judgeCacheObservation(parsed) }, null, 2),
    )
    return
  }
  console.log(formatCacheObservationReport(parsed))
}

if (import.meta.main) {
  main()
}
