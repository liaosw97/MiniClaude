import { afterEach, describe, expect, it } from 'vitest'
import {
  getCacheObservationReport,
  observeRequest,
  observeUsage,
  resetCacheObservationForTestingOnly,
} from '../../../src/services/api/cacheObservation.js'

afterEach(() => resetCacheObservationForTestingOnly())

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
    expect(report.requests[1]?.prefixBrokenAt).toBe(1)
    expect(report.requests[2]?.modelChanged).toBe(true)
    expect(JSON.stringify(report)).not.toContain('private prompt')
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

  it('bounds retained observations', () => {
    for (let i = 0; i < 250; i++) observeRequest({ model: `model-${i}`, messages: [] })
    expect(getCacheObservationReport().requests.length).toBeLessThanOrEqual(100)
  })
})
