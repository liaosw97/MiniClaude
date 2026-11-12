import { afterEach, describe, expect, it, vi } from 'vitest'

// 观测摘要必须走 debug 日志（计划 §4.5：脱敏 debug 摘要），此处捕获其输出。
// vi.hoisted：工厂会被提升到 import 之前执行，不能用普通顶层 const。
const { mockLogForDebugging } = vi.hoisted(() => ({ mockLogForDebugging: vi.fn() }))
vi.mock('../../../src/utils/debug.js', () => ({
  logForDebugging: mockLogForDebugging,
}))

import {
  getCacheObservationReport,
  observeRequest,
  observeUsage,
  resetCacheObservationForTestingOnly,
} from '../../../src/services/api/cacheObservation.js'

// vi.mock 早于 import 生效；每个用例后复位内存观测与 mock。
afterEach(() => {
  resetCacheObservationForTestingOnly()
  mockLogForDebugging.mockReset()
})

describe('cache observation', () => {
  it('tracks stable wire body hashes and message-prefix changes without retaining payloads', () => {
    const first = {
      model: 'model-a',
      messages: [{ role: 'user', content: 'private prompt' }],
      tools: [{ function: { name: 'tool-a' } }],
    }
    observeRequest(first)
    observeRequest({
      ...first,
      messages: [...first.messages, { role: 'assistant', content: 'answer' }],
    })
    observeRequest({ ...first, model: 'model-b' })

    const report = getCacheObservationReport()
    expect(report.requests).toHaveLength(3)
    expect(report.requests[0]?.requestHash).toBeTruthy()
    expect(report.requests[1]?.requestHash).not.toBe(report.requests[0]?.requestHash)
    expect(report.requests[2]?.requestHash).not.toBe(report.requests[0]?.requestHash)
    expect(report.requests[1]?.prefixBrokenAt).toBeNull()
    expect(report.requests[1]?.appendOnly).toBe(true)
    expect(report.requests[2]?.modelChanged).toBe(true)
    expect(JSON.stringify(report)).not.toContain('private prompt')
  })

  it('distinguishes append-only growth from a broken message prefix', () => {
    observeRequest({ messages: [{ role: 'user', content: 'a' }] })
    observeRequest({ messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] })
    observeRequest({ messages: [{ role: 'user', content: 'changed' }, { role: 'assistant', content: 'b' }] })

    const requests = getCacheObservationReport().requests
    expect(requests[1]?.appendOnly).toBe(true)
    expect(requests[1]?.prefixBrokenAt).toBeNull()
    expect(requests[2]?.appendOnly).toBe(false)
    expect(requests[2]?.prefixBrokenAt).toBe(0)
  })

  it('detects system changes from OpenAI wire system messages', () => {
    observeRequest({ messages: [{ role: 'system', content: 'system-a' }, { role: 'user', content: 'a' }] })
    observeRequest({ messages: [{ role: 'system', content: 'system-b' }, { role: 'user', content: 'a' }] })

    expect(getCacheObservationReport().requests[1]?.systemChanged).toBe(true)
  })

  it('marks deep message comparisons as truncated instead of claiming append-only', () => {
    const messages = Array.from({ length: 2049 }, (_, i) => ({ role: 'user', content: `message-${i}` }))
    observeRequest({ messages })
    observeRequest({
      messages: messages.map((message, i) => i === 2048 ? { ...message, content: 'changed' } : message),
    })

    const second = getCacheObservationReport().requests[1]
    expect(second?.prefixTruncated).toBe(true)
    expect(second?.appendOnly).toBe(false)
    expect(second?.prefixBrokenAt).toBeNull()
  })

  it('distinguishes missing cache usage from explicitly reported zero', () => {
    observeUsage(undefined, 'stream')
    observeUsage({ prompt_cache_hit_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } }, 'non-stream')

    const report = getCacheObservationReport()
    expect(report.usages[0]?.source).toBe('stream')
    expect(report.usages[0]?.reportedHitTokens).toBeNull()
    expect(report.usages[0]?.reportedHitFields).toEqual([])
    expect(report.usages[1]?.source).toBe('non-stream')
    expect(report.usages[1]?.reportedHitTokens).toBe(0)
    expect(report.usages[1]?.reportedHitFields).toEqual([
      'prompt_cache_hit_tokens',
      'prompt_tokens_details.cached_tokens',
    ])
  })

  it('records custom cache read and creation fields used by the adapter', () => {
    observeUsage(
      {
        vendor_hit: 12,
        vendor_write: 4,
        prompt_tokens: 16,
        completion_tokens: 2,
      },
      'non-stream',
      { read: ['vendor_hit'], creation: ['vendor_write'] },
    )

    const usage = getCacheObservationReport().usages[0]
    expect(usage?.reportedHitTokens).toBe(12)
    expect(usage?.reportedHitFields).toEqual(['vendor_hit'])
    expect(usage?.reportedCreationTokens).toBe(4)
    expect(usage?.reportedCreationFields).toEqual(['vendor_write'])
  })

  it('bounds retained observations', () => {
    for (let i = 0; i < 250; i++) observeRequest({ model: `model-${i}`, messages: [] })
    expect(getCacheObservationReport().requests.length).toBeLessThanOrEqual(100)
  })


  it('emits a redacted debug summary per request so --debug can read real wire data', () => {
    const body = {
      model: 'model-a',
      messages: [{ role: 'user', content: 'private prompt' }],
      tools: [{ function: { name: 'tool-a' } }],
    }
    observeRequest(body)
    observeRequest({ ...body, messages: [...body.messages, { role: 'assistant', content: 'answer' }] })

    expect(mockLogForDebugging).toHaveBeenCalledTimes(2)
    const first = mockLogForDebugging.mock.calls[0]?.[0] as string
    expect(first).toContain('api: cache-obs request')
    expect(first).toContain('turn=1')
    expect(first).toMatch(/requestHash=[0-9a-f]{8}/)
    expect(first).toContain('prefixBrokenAt=null')
    expect(first).toContain('modelChanged=false')
    expect(first).toContain('toolsChanged=false')
    expect(first).toContain('systemChanged=false')

    const second = mockLogForDebugging.mock.calls[1]?.[0] as string
    expect(second).toContain('prefixBrokenAt=null')
    expect(second).toContain('appendOnly=true')

    // A3：日志不得包含原始请求正文
    expect(first).not.toContain('private prompt')
    expect(second).not.toContain('private prompt')
  })

  it('flags prefix comparison truncation so long sessions cannot masquerade as stable prefix', () => {
    const messages = Array.from({ length: 2049 }, (_, i) => ({
      role: 'user',
      content: `m${i}`,
    }))
    observeRequest({ model: 'm', messages })

    expect(getCacheObservationReport().requests[0]?.prefixTruncated).toBe(true)
    const message = mockLogForDebugging.mock.calls[0]?.[0] as string
    expect(message).toContain('prefixTruncated=true')
  })

  it('reports prefixTruncated=false when the whole message list is tracked', () => {
    observeRequest({ model: 'm', messages: [{ role: 'user', content: 'a' }] })

    expect(getCacheObservationReport().requests[0]?.prefixTruncated).toBe(false)
    const message = mockLogForDebugging.mock.calls[0]?.[0] as string
    expect(message).toContain('prefixTruncated=false')
  })

  it('emits a redacted debug summary per usage with reported cache fields', () => {
    observeUsage(
      {
        prompt_cache_hit_tokens: 7,
        prompt_cache_miss_tokens: 3,
        prompt_tokens: 10,
        completion_tokens: 4,
      },
      'stream',
    )
    observeUsage(undefined, 'non-stream')

    expect(mockLogForDebugging).toHaveBeenCalledTimes(2)
    const withFields = mockLogForDebugging.mock.calls[0]?.[0] as string
    expect(withFields).toContain('api: cache-obs usage')
    expect(withFields).toContain('source=stream')
    expect(withFields).toContain('hit=7')
    expect(withFields).toContain('hitFields=prompt_cache_hit_tokens')
    expect(withFields).toContain('miss=3')
    expect(withFields).toContain('missFields=prompt_cache_miss_tokens')
    expect(withFields).toContain('prompt=10')
    expect(withFields).toContain('completion=4')

    // 缺失字段必须显式标为 null / none，不能被当作 0（计划 §4.7）
    const missing = mockLogForDebugging.mock.calls[1]?.[0] as string
    expect(missing).toContain('source=non-stream')
    expect(missing).toContain('hit=null')
    expect(missing).toContain('hitFields=none')
    expect(missing).toContain('miss=null')
  })
})
