import { describe, expect, it } from 'vitest'
import {
  buildExperimentCases,
  summarizeUsage,
  summarizeResponse,
} from '../../scripts/cache-prefix-experiment-lib'

describe('cache prefix experiment helpers', () => {
  it('builds controlled repeated, append, system, and tools cases without secrets', () => {
    const cases = buildExperimentCases('test-model')
    expect(cases.map(item => item.name)).toEqual([
      'same-request-1',
      'same-request-2',
      'append-only',
      'system-changed',
      'tools-changed',
    ])
    expect(cases.every(item => item.body.stream === false)).toBe(true)
    expect(JSON.stringify(cases)).not.toContain('OPENAI_API_KEY')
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

  it('summarizes response errors without retaining raw error text', () => {
    const summary = summarizeResponse(413, { error: { message: 'private prompt is too long' } }, 12)
    expect(summary.status).toBe(413)
    expect(summary.errorMessageLength).toBeGreaterThan(0)
    expect(summary.errorMessageHash).toMatch(/^[a-f0-9]{16}$/)
    expect(JSON.stringify(summary)).not.toContain('private prompt')
  })
})
