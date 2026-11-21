// tests/align-cache-obs-trace.test.ts
//
// E0（cache-obs 摘要）↔ E1（trace 记录的 wire body）对齐器。
// 核心断言：requestHash ↔ wireHash 能精确配对；损坏行/缺失配对必须被显式报告。
import { describe, expect, it } from 'vitest'
import {
  alignObservations,
  formatAlignmentReport,
  parseTraceText,
  wireHash,
  type AlignmentReport,
} from '../scripts/align-cache-obs-trace'
import { parseCacheObservationLog } from '../scripts/analyze-cache-obs'

const BODY_1 = { model: 'm', messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }], tools: [{ function: { name: 'a' } }], stream: true }
const BODY_2 = { ...BODY_1, messages: [...BODY_1.messages, { role: 'assistant', content: 'ok' }] }

function traceRequest(turn: number, body: unknown): string {
  return JSON.stringify({ type: 'request', timestamp: '2026-11-21T00:00:00.000Z', data: { turn, body, method: 'POST', path: '/v1/messages' } })
}

function traceResponse(turn: number, usage: Record<string, unknown>): string {
  return JSON.stringify({
    type: 'response',
    timestamp: '2026-11-21T00:00:01.000Z',
    data: { turn, status: 200, body: { choices: [], usage }, normalized_usage: {} },
  })
}

function obsRequestLine(turn: number, requestId: string, hash: string, extra = ''): string {
  return `2026-11-21T00:00:00.000Z [DEBUG] api: cache-obs request requestId=${requestId} turn=${turn} requestHash=${hash} lineage=aaaa1111 comparisonStatus=compared prefixBrokenAt=null messagesAppendOnly=true prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false${extra}`
}

function obsUsageLine(requestId: string, turn: number, hit: number, miss: number, prompt: number): string {
  return `2026-11-21T00:00:00.500Z [DEBUG] api: cache-obs usage requestId=${requestId} turn=${turn} source=stream hit=${hit} hitFields=prompt_cache_hit_tokens miss=${miss} missFields=prompt_cache_miss_tokens creation=null creationFields=none prompt=${prompt} completion=4`
}

describe('wireHash', () => {
  it('与 adapter 侧 hash(payload) 语义一致（JSON.stringify + sha256 前 8 位）', () => {
    expect(wireHash(BODY_1)).toMatch(/^[0-9a-f]{8}$/)
    expect(wireHash(BODY_1)).toBe(wireHash(JSON.parse(JSON.stringify(BODY_1))))
  })
})

describe('parseTraceText', () => {
  it('解析 request/response 并统计损坏行', () => {
    const text = [
      traceRequest(1, BODY_1),
      traceResponse(1, { prompt_tokens: 10, completion_tokens: 4, prompt_cache_hit_tokens: 7, prompt_cache_miss_tokens: 3 }),
      '{"type":"response","data":{"turn":2,"bo', // 截断行
      '{"type":"response","timestamp":"2026-11-21T00:00:02.000Z","data":{"turn":3,"body":{"rawText":"<html>413</html>","truncated":false},"status":413}}',
    ].join('\n')

    const parsed = parseTraceText(text)

    expect(parsed.requests).toHaveLength(1)
    expect(parsed.requests[0]).toMatchObject({ turn: 1, messageCount: 2, toolCount: 1, model: 'm' })
    expect(parsed.responses).toHaveLength(2)
    expect(parsed.corruptLines).toBe(1)
    expect(parsed.responses[1]).toMatchObject({ turn: 3, status: 413, hasErrorBody: true })
  })
})

describe('alignObservations', () => {
  it('按 hash 配对，并校验两侧 usage 字段一致', () => {
    const obs = parseCacheObservationLog(
      [
        obsRequestLine(1, 's:1', wireHash(BODY_1)),
        obsUsageLine('s:1', 1, 7, 3, 10),
        obsRequestLine(2, 's:2', wireHash(BODY_2)),
        obsUsageLine('s:2', 2, 9, 1, 10),
      ].join('\n'),
    )
    const trace = parseTraceText(
      [
        traceRequest(1, BODY_1),
        traceResponse(1, { prompt_tokens: 10, completion_tokens: 4, prompt_cache_hit_tokens: 7, prompt_cache_miss_tokens: 3 }),
        traceRequest(2, BODY_2),
        traceResponse(2, { prompt_tokens: 10, completion_tokens: 4, prompt_cache_hit_tokens: 9, prompt_cache_miss_tokens: 1 }),
      ].join('\n'),
    )

    const report = alignObservations(obs, trace)

    expect(report.hashMatches).toBe(2)
    expect(report.orderMatches).toBe(0)
    expect(report.rows.map(row => row.usageMatch)).toEqual(['match', 'match'])
    expect(report.rows[0]).toMatchObject({ turn: 1, messageCount: 2, toolCount: 1, matchMethod: 'hash' })
    expect(report.usageMismatches).toEqual([])
    expect(report.obsWithoutWire).toEqual([])
  })

  it('usage 不一致时报告 mismatch，而不是静默通过', () => {
    const obs = parseCacheObservationLog(
      [obsRequestLine(1, 's:1', wireHash(BODY_1)), obsUsageLine('s:1', 1, 7, 3, 10)].join('\n'),
    )
    const trace = parseTraceText([
      traceRequest(1, BODY_1),
      traceResponse(1, { prompt_tokens: 10, completion_tokens: 4, prompt_cache_hit_tokens: 8, prompt_cache_miss_tokens: 2 }),
    ].join('\n'))

    const report = alignObservations(obs, trace)

    expect(report.rows[0]?.usageMatch).toBe('mismatch')
    expect(report.usageMismatches).toEqual([1])
    expect(formatAlignmentReport(report)).toContain('usage 两侧不一致')
  })

  it('hash 未命中时退回顺序配对，并标记 matchMethod=order', () => {
    const obs = parseCacheObservationLog(
      [obsRequestLine(1, 's:1', 'deadbeef'), obsUsageLine('s:1', 1, 7, 3, 10)].join('\n'),
    )
    const trace = parseTraceText([
      traceRequest(1, BODY_1),
      traceResponse(1, { prompt_tokens: 10, completion_tokens: 4, prompt_cache_hit_tokens: 7, prompt_cache_miss_tokens: 3 }),
    ].join('\n'))

    const report = alignObservations(obs, trace)

    expect(report.hashMatches).toBe(0)
    expect(report.orderMatches).toBe(1)
    expect(report.rows[0]).toMatchObject({ turn: 1, matchMethod: 'order', hashMatch: false })
    expect(report.obsWithoutWire).toEqual([])
    expect(formatAlignmentReport(report)).toContain('按顺序对齐')
  })

  it('报告 obs 有而 wire 无、以及 response 缺 request 的 turn', () => {
    const obs = parseCacheObservationLog(
      [
        obsRequestLine(1, 's:1', wireHash(BODY_1)),
        obsUsageLine('s:1', 1, 7, 3, 10),
        obsRequestLine(2, 's:2', 'ffffffff'),
      ].join('\n'),
    )
    const trace = parseTraceText([
      traceRequest(1, BODY_1),
      traceResponse(2, { prompt_tokens: 1, completion_tokens: 1, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 1 }),
    ].join('\n'))

    const report = alignObservations(obs, trace)
    const text = formatAlignmentReport(report)

    // turn=1 的 response 缺失 → requestsWithoutResponse；turn=2 无 request → responsesWithoutRequest
    expect(report.requestsWithoutResponse).toEqual([1])
    expect(report.responsesWithoutRequest).toEqual([2])
    expect(text).toContain('trace 配对缺口')
    expect(text).toContain('有 request 无 response')
  })

  it('对旧日志（无 requestId）按 turn 对齐 usage', () => {
    const obs = parseCacheObservationLog(
      [
        '2026-11-10T16:21:20.024Z [DEBUG] api: cache-obs request turn=1 requestHash=' + wireHash(BODY_1) + ' prefixBrokenAt=null prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false',
        '2026-11-10T16:21:20.500Z [DEBUG] api: cache-obs usage turn=1 source=stream hit=7 hitFields=prompt_cache_hit_tokens miss=3 missFields=prompt_cache_miss_tokens prompt=10 completion=4',
      ].join('\n'),
    )
    const trace = parseTraceText([
      traceRequest(1, BODY_1),
      traceResponse(1, { prompt_tokens: 10, completion_tokens: 4, prompt_cache_hit_tokens: 7, prompt_cache_miss_tokens: 3 }),
    ].join('\n'))

    const report: AlignmentReport = alignObservations(obs, trace)

    expect(report.rows[0]?.usageMatch).toBe('match')
    expect(report.rows[0]?.obsUsage).toMatchObject({ hit: 7, miss: 3, prompt: 10 })
  })
})
