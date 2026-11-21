import { describe, expect, it } from 'vitest'
import {
  buildExperimentCases,
  summarizeUsage,
  summarizeResponse,
  estimateUsageCost,
  parsePricingConfig,
  DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION,
} from '../../scripts/cache-prefix-experiment-lib'

describe('cache prefix experiment helpers', () => {
  it('builds controlled repeated, append, system, and tools cases without secrets', () => {
    const cases = buildExperimentCases('test-model')
    expect(cases.map(item => item.name)).toEqual([
      'same-request-1',
      'same-request-2',
      'append-only',
      'prefix-early-change',
      'prefix-late-change',
      'system-changed',
      'tools-changed',
    ])
    expect(cases.every(item => item.body.stream === false)).toBe(true)
    expect(JSON.stringify(cases)).not.toContain('OPENAI_API_KEY')
  })

  it('builds a long-prefix matrix with same-request repeat and early/late mutations', () => {
    const cases = buildExperimentCases('test-model', 'run-seed')
    expect(cases.map(item => item.name)).toEqual([
      'same-request-1',
      'same-request-2',
      'append-only',
      'prefix-early-change',
      'prefix-late-change',
      'system-changed',
      'tools-changed',
    ])
    const messages = cases.map(item => item.body.messages as Array<{ content: string }> )
    expect(messages[0]?.[1]?.content.length).toBeGreaterThan(20_000)
    expect(cases[0]?.body).toEqual(cases[1]?.body)
    expect(messages[0]?.[1]?.content).not.toBe(messages[3]?.[1]?.content)
    expect(messages[0]?.[1]?.content).not.toBe(messages[4]?.[1]?.content)
    const originalText = messages[0]?.[1]?.content ?? ''
    const earlyText = messages[3]?.[1]?.content ?? ''
    const lateText = messages[4]?.[1]?.content ?? ''
    const firstDifference = (a: string, b: string) => [...a].findIndex((char, i) => char !== b[i])
    expect(firstDifference(originalText, earlyText)).toBeLessThan(200)
    expect(firstDifference(originalText, lateText)).toBeGreaterThan(20_000)
    expect(originalText).toContain('run-seed')
  })
  it('parses configurable peak and off-peak rates and validates them', () => {
    const config = parsePricingConfig({
      peak: { currency: 'USD', inputPerMillion: 1, outputPerMillion: 2, cacheReadPerMillion: 0.1, cacheWritePerMillion: 0.2 },
      offPeak: { currency: 'USD', inputPerMillion: 0.5, outputPerMillion: 1, cacheReadPerMillion: 0.05 },
    })
    expect(config.peak.currency).toBe('USD')
    expect(config.peak.cacheWritePerMillion).toBe(0.2)
    expect(config.offPeak.cacheReadPerMillion).toBe(0.05)
    expect(() => parsePricingConfig({ ...config, peak: { ...config.peak, inputPerMillion: -1 } })).toThrow(/inputPerMillion/)
    expect(() => parsePricingConfig({ peak: config.peak })).toThrow(/offPeak/)
  })

  it('flattens only numeric usage fields and omits prompt content', () => {
    expect(summarizeUsage({
      prompt_tokens: 20,
      prompt_tokens_details: { cached_tokens: 12 },
      completion_tokens: 3,
      text: 'private prompt',
    })).toEqual({
      prompt_tokens: 20,
      'prompt_tokens_details.cached_tokens': 12,
      completion_tokens: 3,
    })
  })

  it('estimates peak and off-peak CNY cost from miss, hit, and output tokens', () => {
    const usage = {
      prompt_tokens: 1_000_000,
      prompt_cache_hit_tokens: 700_000,
      prompt_cache_miss_tokens: 300_000,
      completion_tokens: 100_000,
    }

    expect(estimateUsageCost(usage, DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION.peak)).toEqual({
      currency: 'CNY',
      estimatedCost: 0.3 * 0.5 + 0.7 * 0.01 + 0.1 * 2,
      cacheWriteCostIncluded: false,
    })
    expect(estimateUsageCost(usage, DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION.offPeak)).toEqual({
      currency: 'CNY',
      estimatedCost: 0.3 * 0.25 + 0.7 * 0.005 + 0.1 * 1,
      cacheWriteCostIncluded: false,
    })
  })

  it('refuses cost estimates if token fields are incomplete or inconsistent', () => {
    expect(estimateUsageCost({ prompt_tokens: 10, completion_tokens: 2 }, DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION.peak)).toBeNull()
    expect(estimateUsageCost({
      prompt_tokens: 10,
      prompt_cache_hit_tokens: 6,
      prompt_cache_miss_tokens: 3,
      completion_tokens: 2,
    }, DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION.peak)).toBeNull()
  })
  it('requires an explicit cache-write price when usage reports cache writes', () => {
    const usage = {
      prompt_tokens: 10,
      prompt_cache_hit_tokens: 4,
      prompt_cache_miss_tokens: 6,
      prompt_cache_write_tokens: 2,
      completion_tokens: 1,
    }
    const { cacheWritePerMillion: _ignored, ...pricingWithoutWriteRate } =
      DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION.peak
    expect(estimateUsageCost(usage, pricingWithoutWriteRate)).toBeNull()
    expect(estimateUsageCost(usage, {
      ...pricingWithoutWriteRate,
      cacheWritePerMillion: 0.1,
    })?.cacheWriteCostIncluded).toBe(true)
  })
  it('summarizes response errors without retaining raw error text', () => {
    const summary = summarizeResponse(413, { error: { message: 'private prompt is too long' } }, 12)
    expect(summary.status).toBe(413)
    expect(summary.errorMessageLength).toBeGreaterThan(0)
    expect(summary.errorMessageHash).toMatch(/^[a-f0-9]{16}$/)
    expect(JSON.stringify(summary)).not.toContain('private prompt')
  })
})
