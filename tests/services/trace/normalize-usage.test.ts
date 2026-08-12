import { describe, it, expect, vi } from 'vitest'
import { normalizeUsage } from '../../../src/services/trace/normalize-usage.js'

describe('normalize-usage', () => {
  it('should normalize Anthropic format', () => {
    const result = normalizeUsage({ input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 5 })
    expect(result).toEqual({ input_tokens: 10, output_tokens: 20, total_tokens: 30, cache_read_input_tokens: 5, cache_creation_input_tokens: null })
  })

  it('should normalize OpenAI format', () => {
    const result = normalizeUsage({ prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 })
    expect(result).toEqual({ input_tokens: 10, output_tokens: 20, total_tokens: 30, cache_read_input_tokens: null, cache_creation_input_tokens: null })
  })

  it('should extract OpenAI cache fields: prompt_tokens_details.cached_tokens', () => {
    const result = normalizeUsage({
      prompt_tokens: 2000,
      completion_tokens: 500,
      total_tokens: 2500,
      prompt_tokens_details: { cached_tokens: 1500 },
    })
    expect(result).toMatchObject({
      input_tokens: 2000,
      output_tokens: 500,
      total_tokens: 2500,
      cache_read_input_tokens: 1500,
    })
  })

  it('should extract DeepSeek cache fields: prompt_cache_hit_tokens', () => {
    const result = normalizeUsage({
      prompt_tokens: 2000,
      completion_tokens: 500,
      total_tokens: 2500,
      prompt_cache_hit_tokens: 1500,
      prompt_cache_miss_tokens: 500,
    })
    expect(result).toMatchObject({
      input_tokens: 2000,
      output_tokens: 500,
      cache_read_input_tokens: 1500,
    })
  })

  it('should keep cache_read null when OpenAI usage has no cache fields', () => {
    const result = normalizeUsage({
      prompt_tokens: 10,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 0 },
    })
    expect(result).toMatchObject({ cache_read_input_tokens: null })
  })

  it('should normalize Gemini format', () => {
    const result = normalizeUsage({ promptTokenCount: 10, candidatesTokenCount: 20, totalTokenCount: 30, cachedContentTokenCount: 5 })
    expect(result).toEqual({ input_tokens: 10, output_tokens: 20, total_tokens: 30, cache_read_input_tokens: 5, cache_creation_input_tokens: null })
  })

  it('should return raw data for unknown format with warning log', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const raw = { unknown: 'format' }
    const result = normalizeUsage(raw)
    expect(result).toEqual(raw)
    expect(warnSpy).toHaveBeenCalledWith('[trace] Unknown usage format: {"unknown":"format"}')
    warnSpy.mockRestore()
  })

  it('should handle missing usage field', () => {
    const result = normalizeUsage(undefined as any)
    expect(result).toBeNull()
  })

  it('should handle null cache fields', () => {
    const result = normalizeUsage({ input_tokens: 10, output_tokens: 20 })
    expect(result.cache_read_input_tokens).toBeNull()
    expect(result.cache_creation_input_tokens).toBeNull()
  })

  it('#28: input/output 均为 0 时 total_tokens 应为 0 而非 null', () => {
    const result = normalizeUsage({ input_tokens: 0, output_tokens: 0 })
    expect(result).toMatchObject({ input_tokens: 0, output_tokens: 0, total_tokens: 0 })
  })

  it('#28: 两个字段都缺失时 total_tokens 为 null', () => {
    const result = normalizeUsage({ input_tokens: undefined, output_tokens: undefined } as any)
    expect(result).toMatchObject({ input_tokens: null, output_tokens: null, total_tokens: null })
  })
})