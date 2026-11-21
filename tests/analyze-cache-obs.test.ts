import { describe, it, expect } from 'vitest'
import {
  formatCacheObservationReport,
  judgeCacheObservation,
  parseCacheObservationLog,
} from '../scripts/analyze-cache-obs'

const SAMPLE_LOG = [
  '2026-11-10T10:08:12.174Z [DEBUG] api: cache-obs request requestId=s:1 turn=1 requestHash=cb9e717b lineage=aaaa1111 comparisonStatus=unavailable prefixBrokenAt=null messagesAppendOnly=null prefixTruncated=false modelChanged=null toolsChanged=null systemChanged=null',
  '2026-11-10T10:08:12.176Z [DEBUG] api: cache-obs usage requestId=s:1 turn=1 source=stream hit=7 hitFields=prompt_cache_hit_tokens miss=3 missFields=prompt_cache_miss_tokens prompt=10 completion=4',
  '2026-11-10T10:08:20.001Z [DEBUG] api: cache-obs request requestId=s:2 turn=2 requestHash=deadbeef lineage=aaaa1111 comparisonStatus=compared prefixBrokenAt=1 messagesAppendOnly=false prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false',
  '2026-11-10T10:08:20.003Z [DEBUG] api: cache-obs usage requestId=s:2 turn=2 source=stream hit=0 hitFields=prompt_cache_hit_tokens miss=12 missFields=prompt_cache_miss_tokens,prompt_cache_hit_tokens prompt=12 completion=2',
  '2026-11-10T10:08:30.000Z [DEBUG] api: cache-obs usage turn=3 source=non-stream hit=null hitFields=none miss=null missFields=none prompt=null completion=null',
  '2026-11-10T10:08:31.000Z [DEBUG] some unrelated api log line: cache-obs is mentioned but not a record',
  '2026-11-10T10:08:32.000Z [DEBUG] api: cache-obs request requestId=s:3 turn=999 requestHash=abc lineage=aaaa1111 comparisonStatus=rebaselined prefixBrokenAt=null messagesAppendOnly=null prefixTruncated=false modelChanged=false toolsChanged=true systemChanged=false',
]

describe('parseCacheObservationLog', () => {
  it('extracts request records with parsed numbers, nulls and booleans', () => {
    const { requests } = parseCacheObservationLog(SAMPLE_LOG.join('\n'))

    expect(requests).toHaveLength(3)
    expect(requests[0]).toMatchObject({
      turn: 1,
      requestHash: 'cb9e717b',
      lineage: 'aaaa1111',
      comparisonStatus: 'unavailable',
      prefixBrokenAt: null,
      messagesAppendOnly: null,
      modelChanged: null,
      toolsChanged: null,
      systemChanged: null,
      prefixTruncated: false,
    })
    expect(requests[1]).toMatchObject({
      turn: 2,
      comparisonStatus: 'compared',
      prefixBrokenAt: 1,
      messagesAppendOnly: false,
      toolsChanged: false,
      systemChanged: false,
    })
    expect(requests[2]).toMatchObject({
      turn: 999,
      requestHash: 'abc',
      comparisonStatus: 'rebaselined',
      prefixBrokenAt: null,
      messagesAppendOnly: null,
      prefixTruncated: false,
      modelChanged: false,
      toolsChanged: true,
      systemChanged: false,
    })
  })

  it('reads legacy logs that predate comparisonStatus / messagesAppendOnly', () => {
    // 2026-11-10 obs.log 的真实行形：无 requestId / comparisonStatus / appendOnly
    const legacy = [
      '2026-11-10T16:21:20.024Z [DEBUG] api: cache-obs request turn=1 requestHash=64f15bd5 prefixBrokenAt=null prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false',
      '2026-11-10T18:31:12.552Z [DEBUG] api: cache-obs request turn=166 requestHash=cadd8e09 prefixBrokenAt=339 prefixTruncated=false modelChanged=false toolsChanged=true systemChanged=false',
      '2026-11-10T18:31:12.416Z [DEBUG] api: cache-obs request turn=4 requestHash=aaaaaaa1 prefixBrokenAt=null appendOnly=true prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false',
    ]
    const { requests } = parseCacheObservationLog(legacy.join('\n'))

    // 旧日志里出现过 prefixBrokenAt → 当时确实做过逐条比较，不能读成 unavailable
    expect(requests.map(record => record.comparisonStatus)).toEqual([
      'unavailable', 'compared', 'compared',
    ])
    expect(requests[1]?.prefixBrokenAt).toBe(339)
    // 旧名 appendOnly 兼容
    expect(requests[2]?.messagesAppendOnly).toBe(true)
    expect(requests[0]?.lineage).toBe('')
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
      '2026-11-10T10:08:12.174Z [DEBUG] api: cache-obs request requestId=7 turn=7 requestHash=cb9e717b lineage=aaaa1111 comparisonStatus=compared prefixBrokenAt=null messagesAppendOnly=true prefixTruncated=false modelChanged=false toolsChanged=false systemChanged=false',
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
      '2026-11-10T11:00:00.000Z [DEBUG] api: cache-obs request turn=1 requestHash=ffffffff comparisonStatus=unavailable prefixBrokenAt=null messagesAppendOnly=null prefixTruncated=false modelChanged=null toolsChanged=null systemChanged=null',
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

  it('returns hit-field-absent when the gateway never reports hit fields', () => {
    const { requests, usages } = parseCacheObservationLog(SAMPLE_LOG[4]!)
    expect(judgeCacheObservation({ requests, usages })).toBe('hit-field-absent')
  })

  it('returns hit-field-reported when a usage contains any configured cache-hit field', () => {
    const { requests, usages } = parseCacheObservationLog(SAMPLE_LOG.join('\n'))
    expect(judgeCacheObservation({ requests, usages })).toBe('hit-field-reported')
  })
})

describe('formatCacheObservationReport', () => {
  it('prints request and usage tables plus the verdict and prefix events', () => {
    const parsed = parseCacheObservationLog(SAMPLE_LOG.join('\n'))
    const text = formatCacheObservationReport(parsed)

    expect(text).toContain('REQUESTS')
    expect(text).toContain('cb9e717b')
    expect(text).toContain('aaaa1111')
    expect(text).toContain('USAGES')
    expect(text).toContain('prompt_cache_hit_tokens')
    // 前缀断裂轮次必须显式列出，供 A1 判读
    expect(text).toContain('PREFIX EVENTS')
    expect(text).toContain('turn=2 prefixBrokenAt=1')
    // rebaselined / 换血缘 必须与"真实断裂"区分开
    expect(text).toContain('rebaselined')
    expect(text).toContain('changed=tools')
    // 结论必须是字段级判定，不能凭空给出命中率
    expect(text).toContain('hit-field-reported')
    expect(text).not.toMatch(/命中率|hit rate/i)
  })

  it('warns when the tracked prefix was truncated', () => {
    const input =
      '2026-11-10T10:08:12.174Z [DEBUG] api: cache-obs request turn=1 requestHash=cb9e717b comparisonStatus=compared prefixBrokenAt=null messagesAppendOnly=false prefixTruncated=true modelChanged=false toolsChanged=false systemChanged=false'
    const text = formatCacheObservationReport(parseCacheObservationLog(input))
    expect(text).toContain('WARNING')
    expect(text).toContain('prefixTruncated')
    expect(text).toContain('turn=1')
  })
})
