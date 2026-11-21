import { describe, it, expect } from 'vitest'
import {
  formatCacheObservationReport,
  judgeCacheObservation,
  parseCacheObservationLog,
} from '../scripts/analyze-cache-obs'

const SAMPLE_LOG = [
  '2026-11-10T10:08:12.174Z [DEBUG] api: cache-obs request turn=1 requestHash=cb9e717b prefixBrokenAt=null prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false',
  '2026-11-10T10:08:12.176Z [DEBUG] api: cache-obs usage turn=1 source=stream hit=7 hitFields=prompt_cache_hit_tokens miss=3 missFields=prompt_cache_miss_tokens prompt=10 completion=4',
  '2026-11-10T10:08:20.001Z [DEBUG] api: cache-obs request turn=2 requestHash=deadbeef prefixBrokenAt=2 prefixTruncated=false modelChanged=false toolsChanged=true systemChanged=false',
  '2026-11-10T10:08:20.003Z [DEBUG] api: cache-obs usage turn=2 source=stream hit=0 hitFields=prompt_cache_hit_tokens miss=12 missFields=prompt_cache_miss_tokens,prompt_cache_hit_tokens prompt=12 completion=2',
  '2026-11-10T10:08:30.000Z [DEBUG] api: cache-obs usage turn=3 source=non-stream hit=null hitFields=none miss=null missFields=none prompt=null completion=null',
  '2026-11-10T10:08:31.000Z [DEBUG] some unrelated api log line: cache-obs is mentioned but not a record',
  '2026-11-10T10:08:32.000Z [DEBUG] api: cache-obs request turn=999 requestHash=abc prefixBrokenAt=0 prefixTruncated=true modelChanged=true toolsChanged=false systemChanged=true',
]

describe('parseCacheObservationLog', () => {
  it('extracts request records with parsed numbers, nulls and booleans', () => {
    const { requests } = parseCacheObservationLog(SAMPLE_LOG.join('\n'))

    expect(requests).toHaveLength(3)
    expect(requests[0]).toMatchObject({
      turn: 1,
      requestHash: 'cb9e717b',
      prefixBrokenAt: null,
      prefixTruncated: false,
      modelChanged: false,
      toolsChanged: false,
      systemChanged: false,
    })
    expect(requests[1]).toMatchObject({
      turn: 2,
      prefixBrokenAt: 2,
      toolsChanged: true,
      systemChanged: false,
    })
    expect(requests[2]).toMatchObject({
      turn: 999,
      requestHash: 'abc',
      prefixTruncated: true,
      modelChanged: true,
      systemChanged: true,
    })
  })

  it('extracts usage records, splitting field lists and keeping missing values null', () => {
    const { usages } = parseCacheObservationLog(SAMPLE_LOG.join('\n'))

    expect(usages).toHaveLength(3)
    expect(usages[0]).toMatchObject({
      turn: 1,
      source: 'stream',
      hit: 7,
      hitFields: ['prompt_cache_hit_tokens'],
      miss: 3,
      prompt: 10,
      completion: 4,
    })
    expect(usages[1]?.missFields).toEqual([
      'prompt_cache_miss_tokens',
      'prompt_cache_hit_tokens',
    ])
    // 缺失字段必须是 null，不能被读成 0（计划 §4.7）
    expect(usages[2]).toMatchObject({
      turn: 3,
      source: 'non-stream',
      hit: null,
      hitFields: [],
      miss: null,
      prompt: null,
      completion: null,
    })
  })

  it('ignores lines that are not observation records and tolerates CRLF', () => {
    const { requests, usages, ignored } = parseCacheObservationLog(
      SAMPLE_LOG.join('\r\n') + '\r\n',
    )

    expect(requests).toHaveLength(3)
    expect(usages).toHaveLength(3)
    expect(ignored).toBe(1)
  })

  it('correlates usage records with the request that produced them', () => {
    const input = [
      '2026-11-10T10:08:12.174Z [DEBUG] api: cache-obs request requestId=7 turn=7 requestHash=cb9e717b prefixBrokenAt=null prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false',
      '2026-11-10T10:08:12.176Z [DEBUG] api: cache-obs usage requestId=7 turn=7 source=stream hit=7 hitFields=prompt_cache_hit_tokens miss=3 missFields=prompt_cache_miss_tokens creation=2 creationFields=prompt_cache_write_tokens prompt=12 completion=4',
    ].join('\n')

    const { requests, usages } = parseCacheObservationLog(input)
    expect(requests[0]?.requestId).toBe('7')
    expect(usages[0]?.requestId).toBe('7')
    expect(usages[0]).toMatchObject({
      hit: 7,
      miss: 3,
      creation: 2,
      creationFields: ['prompt_cache_write_tokens'],
      prompt: 12,
    })
    expect(formatCacheObservationReport(parseCacheObservationLog(input))).toContain('requestId  turn')
  })

  it('keeps records in file order across multiple concatenated logs', () => {
    const second = [
      '2026-11-10T11:00:00.000Z [DEBUG] api: cache-obs request turn=1 requestHash=ffffffff prefixBrokenAt=null prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false',
    ]
    const { requests } = parseCacheObservationLog(
      [...SAMPLE_LOG, ...second].join('\n'),
    )

    expect(requests.map(r => r.requestHash)).toEqual([
      'cb9e717b',
      'deadbeef',
      'abc',
      'ffffffff',
    ])
  })
})

describe('judgeCacheObservation', () => {
  it('returns no-data when nothing was observed', () => {
    expect(judgeCacheObservation({ requests: [], usages: [] })).toBe('no-data')
  })

  it('returns undeterminable when the gateway never reports hit fields', () => {
    const { requests, usages } = parseCacheObservationLog(SAMPLE_LOG[4]!)
    expect(judgeCacheObservation({ requests, usages })).toBe('undeterminable')
  })

  it('returns determinable when at least one usage carries hit fields', () => {
    const { requests, usages } = parseCacheObservationLog(SAMPLE_LOG.join('\n'))
    expect(judgeCacheObservation({ requests, usages })).toBe('determinable')
  })
})

describe('formatCacheObservationReport', () => {
  it('prints request and usage tables plus the verdict and prefix events', () => {
    const parsed = parseCacheObservationLog(SAMPLE_LOG.join('\n'))
    const text = formatCacheObservationReport(parsed)

    expect(text).toContain('REQUESTS')
    expect(text).toContain('cb9e717b')
    expect(text).toContain('USAGES')
    expect(text).toContain('prompt_cache_hit_tokens')
    // 前缀断裂轮次必须显式列出，供 A1 判读
    expect(text).toContain('PREFIX EVENTS')
    expect(text).toMatch(/turn=2/)
    // 结论必须是可判定/不可判定，不能凭空给出命中率
    expect(text).toContain('determinable')
    expect(text).not.toMatch(/命中率|hit rate/i)
  })

  it('warns when prefix comparison was truncated', () => {
    const truncated = SAMPLE_LOG[6]!
    const text = formatCacheObservationReport(parseCacheObservationLog(truncated))

    expect(text).toContain('prefixTruncated=true')
    expect(text.toLowerCase()).toContain('warning')
  })
})
