/**
 * cache-obs（E0）↔ trace wire body（E1）对齐器
 *
 * 目的：把「客户端 adapter 请求对象」的观测与「实际发出的 HTTP body」按请求对上，
 * 并比较两侧的 usage 字段。计划 §4.9 / §10 A2 的 E1 证据由此产出，不需要人工翻 trace。
 *
 * 用法：
 *   bun run align-cache-obs-trace --obs <debug.log...> --trace <session.jsonl...> [--json]
 *   bun run align-cache-obs-trace --obs a.log --trace traces/2026-11-10/xxx.jsonl
 *
 * 结论边界：
 * - hashMatch=true 说明 trace 记录的 body 与 adapter 观测对象规范化后一致（E0≈E1）；
 * - usageMatch 只说明两侧字段数值一致，不证明缓存机制或计费（E3 仍需账单）；
 * - 损坏行 / 缺失配对必须显式报告，不能静默当作「无异常」。
 */
import { createHash } from 'crypto'
import { readFileSync } from 'fs'
import { createReadStream } from 'fs'
import { createInterface } from 'readline'
import {
  parseCacheObservationLog,
  type ComparisonStatus,
  type RequestRecord,
  type UsageRecord,
} from './analyze-cache-obs.js'

export type TraceRequestRecord = {
  turn: number
  wireHash: string
  messageCount: number
  toolCount: number
  model: string
}

export type TraceUsage = {
  hit: number | null
  miss: number | null
  prompt: number | null
  completion: number | null
  /** 字段来源：raw = OpenAI/DeepSeek 原始字段；normalized = trace 归一化字段 */
  source: 'raw' | 'normalized' | 'none'
}

export type TraceResponseRecord = {
  turn: number
  status: number | null
  usage: TraceUsage
  /** 非 JSON 错误体被留存（4xx/413 等） */
  hasErrorBody: boolean
}

export type TraceParseResult = {
  requests: TraceRequestRecord[]
  responses: TraceResponseRecord[]
  /** 无法解析的行数（损坏 / 截断写入） */
  corruptLines: number
}

export type AlignmentRow = {
  turn: number | null
  obsTurn: number
  requestId: string
  hashMatch: boolean
  matchMethod: 'hash' | 'order' | 'none'
  messageCount: number | null
  toolCount: number | null
  comparisonStatus: ComparisonStatus
  prefixBrokenAt: number | null
  messagesAppendOnly: boolean | null
  modelChanged: boolean | null
  toolsChanged: boolean | null
  systemChanged: boolean | null
  obsUsage: Pick<TraceUsage, 'hit' | 'miss' | 'prompt' | 'completion'> | null
  wireUsage: TraceUsage | null
  usageMatch: 'match' | 'mismatch' | 'obs-missing' | 'wire-missing' | 'no-usage'
}

export type AlignmentReport = {
  obsRequests: number
  obsUsages: number
  traceRequests: number
  traceResponses: number
  corruptLines: number
  hashMatches: number
  orderMatches: number
  obsWithoutWire: number[]
  wireWithoutObs: number[]
  responsesWithoutRequest: number[]
  requestsWithoutResponse: number[]
  usageMismatches: number[]
  rows: AlignmentRow[]
}

const HASH_LENGTH = 8

/** 与 adapter 侧 hash(payload) 等价：JSON.stringify 后 sha256，取前 8 位 */
export function wireHash(body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(body) ?? 'undefined')
    .digest('hex')
    .slice(0, HASH_LENGTH)
}

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function pickUsage(record: Record<string, unknown>): TraceUsage {
  const body = record.body as Record<string, unknown> | null | undefined
  const rawBodyUsage = (body?.usage ?? null) as Record<string, unknown> | null
  const raw = rawBodyUsage ?? (record.usage as Record<string, unknown> | null) ?? null
  if (raw && (typeof raw.prompt_cache_hit_tokens === 'number' || typeof raw.prompt_cache_miss_tokens === 'number')) {
    return {
      hit: numberOrNull(raw.prompt_cache_hit_tokens),
      miss: numberOrNull(raw.prompt_cache_miss_tokens),
      prompt: numberOrNull(raw.prompt_tokens),
      completion: numberOrNull(raw.completion_tokens),
      source: 'raw',
    }
  }
  const normalized = (record.normalized_usage ?? record.usage ?? null) as Record<string, unknown> | null
  if (normalized && (typeof normalized.input_tokens === 'number' || typeof normalized.cache_read_input_tokens === 'number')) {
    return {
      hit: numberOrNull(normalized.cache_read_input_tokens),
      miss: null,
      prompt: numberOrNull(normalized.input_tokens),
      completion: numberOrNull(normalized.output_tokens),
      source: 'normalized',
    }
  }
  return { hit: null, miss: null, prompt: null, completion: null, source: 'none' }
}

/** 解析单行 trace 记录；返回 null 表示该行损坏 */
function parseTraceLine(line: string): { request?: TraceRequestRecord; response?: TraceResponseRecord } | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let parsed: { type?: string; data?: Record<string, unknown> }
  try {
    parsed = JSON.parse(trimmed) as { type?: string; data?: Record<string, unknown> }
  } catch {
    return null
  }
  const data = parsed.data
  if (!data || typeof data.turn !== 'number') return null

  if (parsed.type === 'request') {
    const body = (data.body ?? {}) as Record<string, unknown>
    const messages = Array.isArray(body.messages) ? body.messages : []
    const tools = Array.isArray(body.tools) ? body.tools : []
    return {
      request: {
        turn: data.turn,
        wireHash: wireHash(data.body),
        messageCount: messages.length,
        toolCount: tools.length,
        model: typeof body.model === 'string' ? body.model : 'unknown',
      },
    }
  }
  if (parsed.type === 'response') {
    const body = (data.body ?? null) as Record<string, unknown> | null
    const hasErrorBody =
      typeof body?.rawText === 'string' ||
      (typeof data.status === 'number' && data.status >= 400)
    return {
      response: {
        turn: data.turn,
        status: numberOrNull(data.status),
        usage: pickUsage(data),
        hasErrorBody,
      },
    }
  }
  return null
}

export function parseTraceText(text: string): TraceParseResult {
  const result: TraceParseResult = { requests: [], responses: [], corruptLines: 0 }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const parsed = parseTraceLine(line)
    if (!parsed) {
      result.corruptLines += 1
      continue
    }
    if (parsed.request) result.requests.push(parsed.request)
    if (parsed.response) result.responses.push(parsed.response)
  }
  return result
}

/** 流式解析（trace 文件可能上百 MB，不能整读） */
export async function parseTraceFile(path: string): Promise<TraceParseResult> {
  const result: TraceParseResult = { requests: [], responses: [], corruptLines: 0 }
  const rl = createInterface({
    input: createReadStream(path, { encoding: 'utf-8' }),
    crlfDelay: Infinity,
  })
  for await (const line of rl) {
    if (!line.trim()) continue
    const parsed = parseTraceLine(line)
    if (!parsed) {
      result.corruptLines += 1
      continue
    }
    if (parsed.request) result.requests.push(parsed.request)
    if (parsed.response) result.responses.push(parsed.response)
  }
  return result
}

function usageSnapshot(usage: UsageRecord): Pick<TraceUsage, 'hit' | 'miss' | 'prompt' | 'completion'> {
  return { hit: usage.hit, miss: usage.miss, prompt: usage.prompt, completion: usage.completion }
}

function sameOptionalNumber(a: number | null, b: number | null): boolean {
  // 一侧缺失时不判定不一致（原始字段是否上报由 usageMatch 的 wire-missing 表达）
  if (a === null || b === null) return true
  return a === b
}

/**
 * 对齐：优先用 requestHash ↔ wireHash（E0 与 E1 规范化后应完全一致），
 * 未命中的部分再按两侧出现顺序配对，并标记 matchMethod='order'。
 */
export function alignObservations(
  obs: { requests: RequestRecord[]; usages: UsageRecord[] },
  trace: TraceParseResult,
): AlignmentReport {
  const usageByRequestId = new Map<string, UsageRecord>()
  // 旧版日志没有 requestId（字段为空串），只能按 turn 对齐
  const usageByTurn = new Map<number, UsageRecord>()
  for (const usage of obs.usages) {
    if (usage.requestId) {
      if (!usageByRequestId.has(usage.requestId)) usageByRequestId.set(usage.requestId, usage)
    } else if (!usageByTurn.has(usage.turn)) {
      usageByTurn.set(usage.turn, usage)
    }
  }
  const lookupUsage = (request: RequestRecord): UsageRecord | undefined =>
    request.requestId ? usageByRequestId.get(request.requestId) : usageByTurn.get(request.turn)
  const responseByTurn = new Map<number, TraceResponseRecord>()
  for (const response of trace.responses) {
    if (!responseByTurn.has(response.turn)) responseByTurn.set(response.turn, response)
  }

  const requestByHash = new Map<string, TraceRequestRecord>()
  const unmatchedWire = new Map<number, TraceRequestRecord>()
  for (const request of trace.requests) {
    if (!requestByHash.has(request.wireHash)) requestByHash.set(request.wireHash, request)
    unmatchedWire.set(request.turn, request)
  }

  const rows: AlignmentRow[] = []
  const obsWithoutWire: number[] = []
  const usageMismatches: number[] = []
  const matchedTurns = new Set<number>()
  let hashMatches = 0
  let orderMatches = 0

  const buildRow = (
    request: RequestRecord,
    wire: TraceRequestRecord,
    matchMethod: 'hash' | 'order',
  ): AlignmentRow => {
    const usage = lookupUsage(request)
    const response = responseByTurn.get(wire.turn)
    const wireUsage = response ? response.usage : null
    let usageMatch: AlignmentRow['usageMatch'] = 'no-usage'
    if (!usage) usageMatch = 'obs-missing'
    else if (!wireUsage || wireUsage.source === 'none') usageMatch = 'wire-missing'
    else {
      const consistent =
        sameOptionalNumber(usage.hit, wireUsage.hit) &&
        sameOptionalNumber(usage.miss, wireUsage.miss) &&
        sameOptionalNumber(usage.prompt, wireUsage.prompt)
      usageMatch = consistent ? 'match' : 'mismatch'
      if (!consistent) usageMismatches.push(wire.turn)
    }
    return {
      turn: wire.turn,
      obsTurn: request.turn,
      requestId: request.requestId,
      hashMatch: matchMethod === 'hash',
      matchMethod,
      messageCount: wire.messageCount,
      toolCount: wire.toolCount,
      comparisonStatus: request.comparisonStatus,
      prefixBrokenAt: request.prefixBrokenAt,
      messagesAppendOnly: request.messagesAppendOnly,
      modelChanged: request.modelChanged,
      toolsChanged: request.toolsChanged,
      systemChanged: request.systemChanged,
      obsUsage: usage ? usageSnapshot(usage) : null,
      wireUsage,
      usageMatch,
    }
  }

  for (const request of obs.requests) {
    const wire = requestByHash.get(request.requestHash)
    if (wire) {
      hashMatches += 1
      matchedTurns.add(wire.turn)
      unmatchedWire.delete(wire.turn)
      rows.push(buildRow(request, wire, 'hash'))
    } else {
      obsWithoutWire.push(request.turn)
      rows.push({
        turn: null,
        obsTurn: request.turn,
        requestId: request.requestId,
        hashMatch: false,
        matchMethod: 'none',
        messageCount: null,
        toolCount: null,
        comparisonStatus: request.comparisonStatus,
        prefixBrokenAt: request.prefixBrokenAt,
        messagesAppendOnly: request.messagesAppendOnly,
        modelChanged: request.modelChanged,
        toolsChanged: request.toolsChanged,
        systemChanged: request.systemChanged,
        obsUsage: lookupUsage(request) ? usageSnapshot(lookupUsage(request)!) : null,
        wireUsage: null,
        usageMatch: lookupUsage(request) ? 'wire-missing' : 'obs-missing',
      })
    }
  }

  // 顺序兜底：hash 未命中的 obs 与 wire 请求按出现顺序配对（可能的字段漂移场景）
  const pendingObs = obs.requests.filter(request => !requestByHash.has(request.requestHash))
  const pendingWire = [...unmatchedWire.values()].sort((a, b) => a.turn - b.turn)
  const pairCount = Math.min(pendingObs.length, pendingWire.length)
  for (let i = 0; i < pairCount; i += 1) {
    const obsRequest = pendingObs[i]!
    const wire = pendingWire[i]!
    orderMatches += 1
    matchedTurns.add(wire.turn)
    unmatchedWire.delete(wire.turn)
    // 替换掉该 obs 的 'none' 行
    const rowIndex = rows.findIndex(row => row.obsTurn === obsRequest.turn && row.requestId === obsRequest.requestId)
    const newRow = buildRow(obsRequest, wire, 'order')
    if (rowIndex >= 0) rows[rowIndex] = newRow
    else rows.push(newRow)
    const idx = obsWithoutWire.indexOf(obsRequest.turn)
    if (idx >= 0) obsWithoutWire.splice(idx, 1)
  }

  const responseTurns = new Set(trace.responses.map(response => response.turn))
  const requestTurns = new Set(trace.requests.map(request => request.turn))

  return {
    obsRequests: obs.requests.length,
    obsUsages: obs.usages.length,
    traceRequests: trace.requests.length,
    traceResponses: trace.responses.length,
    corruptLines: trace.corruptLines,
    hashMatches,
    orderMatches,
    obsWithoutWire,
    wireWithoutObs: [...unmatchedWire.values()].map(request => request.turn).sort((a, b) => a - b),
    responsesWithoutRequest: [...responseTurns].filter(turn => !requestTurns.has(turn)).sort((a, b) => a - b),
    requestsWithoutResponse: [...requestTurns].filter(turn => !responseTurns.has(turn)).sort((a, b) => a - b),
    usageMismatches,
    rows,
  }
}

function pad(value: string, width: number): string {
  return value.length >= width ? value : value + ' '.repeat(width - value.length)
}

function show(value: number | null): string {
  return value === null ? 'null' : String(value)
}

function formatFlag(value: boolean | null): string {
  return value === null ? 'null' : value ? 'yes' : '-'
}

export function formatAlignmentReport(report: AlignmentReport): string {
  const header = [
    'turn', 'obsTurn', 'match', 'msgs', 'tools', 'comparison', 'broke', 'appendOnly',
    'flags', 'obs h/m/p', 'wire h/m/p', 'usage',
  ]
  const rows = report.rows.map(row => {
    const changes = [
      row.modelChanged === true ? 'model' : null,
      row.toolsChanged === true ? 'tools' : null,
      row.systemChanged === true ? 'system' : null,
    ].filter(Boolean)
    return [
      row.turn === null ? '-' : String(row.turn),
      String(row.obsTurn),
      row.matchMethod,
      row.messageCount === null ? '-' : String(row.messageCount),
      row.toolCount === null ? '-' : String(row.toolCount),
      row.comparisonStatus,
      row.prefixBrokenAt === null ? 'null' : String(row.prefixBrokenAt),
      formatFlag(row.messagesAppendOnly),
      changes.length === 0 ? '-' : changes.join('+'),
      row.obsUsage
        ? `${show(row.obsUsage.hit)}/${show(row.obsUsage.miss)}/${show(row.obsUsage.prompt)}`
        : '-',
      row.wireUsage && row.wireUsage.source !== 'none'
        ? `${show(row.wireUsage.hit)}/${show(row.wireUsage.miss)}/${show(row.wireUsage.prompt)}`
        : '-',
      row.usageMatch,
    ]
  })
  const widths = header.map((title, index) =>
    Math.max(title.length, ...rows.map(row => row[index]?.length ?? 0)),
  )
  const render = (cells: string[]) =>
    cells.map((cell, index) => pad(cell, widths[index] ?? cell.length)).join('  ')

  const sections = [
    `SUMMARY  obsRequests=${report.obsRequests} obsUsages=${report.obsUsages} ` +
      `traceRequests=${report.traceRequests} traceResponses=${report.traceResponses} ` +
      `corruptLines=${report.corruptLines}`,
    `MATCH    hash=${report.hashMatches} order=${report.orderMatches} ` +
      `obsWithoutWire=${report.obsWithoutWire.length} wireWithoutObs=${report.wireWithoutObs.length}`,
    '',
    'ALIGNMENT',
    render(header),
    ...rows.map(render),
  ]

  const warnings: string[] = []
  if (report.corruptLines > 0) {
    warnings.push(
      `WARNING: ${report.corruptLines} 行 trace 无法解析（截断/交错写入）→ 用 \`trace repair\` 修复后再对齐`,
    )
  }
  if (report.obsWithoutWire.length > 0) {
    warnings.push(
      `WARNING: obs 有但 wire 无的请求 turn=${report.obsWithoutWire.join(',')}（未发出、被中止，或 trace 损坏）`,
    )
  }
  if (report.responsesWithoutRequest.length > 0) {
    warnings.push(
      `WARNING: 有 response 无对应 request 的 turn=${report.responsesWithoutRequest.join(',')}（trace 配对缺口）`,
    )
  }
  if (report.requestsWithoutResponse.length > 0) {
    warnings.push(`INFO: 有 request 无 response 的 turn=${report.requestsWithoutResponse.join(',')}`)
  }
  if (report.usageMismatches.length > 0) {
    warnings.push(
      `WARNING: usage 两侧不一致的 turn=${report.usageMismatches.join(',')}（E0 摘要与 wire 字段不符）`,
    )
  }
  const orderOnly = report.rows.filter(row => row.matchMethod === 'order').length
  if (orderOnly > 0) {
    warnings.push(`INFO: ${orderOnly} 条按顺序对齐（hash 未命中 → 存在字段漂移，需看 requestHash/wireHash）`)
  }
  if (warnings.length > 0) sections.push('', ...warnings)

  return sections.join('\n')
}

function readAll(files: string[]): string {
  if (files.length === 0) return readFileSync(0, 'utf8')
  return files.map(file => readFileSync(file, 'utf8')).join('\n')
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const json = args.includes('--json')
  const obsFiles: string[] = []
  const traceFiles: string[] = []

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]
    if (arg === '--obs' && args[i + 1]) obsFiles.push(args[++i]!)
    else if (arg === '--trace' && args[i + 1]) traceFiles.push(args[++i]!)
  }

  if (obsFiles.length === 0 || traceFiles.length === 0) {
    console.error('Usage: align-cache-obs-trace --obs <debug.log...> --trace <session.jsonl...> [--json]')
    process.exit(1)
  }

  const obs = parseCacheObservationLog(readAll(obsFiles))
  const trace: TraceParseResult = { requests: [], responses: [], corruptLines: 0 }
  for (const file of traceFiles) {
    const parsed = await parseTraceFile(file)
    trace.requests.push(...parsed.requests)
    trace.responses.push(...parsed.responses)
    trace.corruptLines += parsed.corruptLines
  }

  const report = alignObservations(obs, trace)
  if (json) {
    console.log(JSON.stringify(report, null, 2))
    return
  }
  console.log(formatAlignmentReport(report))
}

if (import.meta.main) {
  await main()
}
