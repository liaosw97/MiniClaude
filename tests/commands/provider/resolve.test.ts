import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  resolveProtocolType,
  isAllowedAnthropicHost,
  isProviderTypeValid,
  VALID_PROVIDER_TYPES,
} from 'src/commands/provider/resolve'

describe('resolveProtocolType', () => {
  beforeEach(() => {
    delete process.env.CLAUDE_CODE_API_PROVIDER
  })

  afterEach(() => {
    delete process.env.CLAUDE_CODE_API_PROVIDER
  })

  it('normalizes firstParty to anthropic (issue #6)', () => {
    expect(resolveProtocolType('firstParty')).toBe('anthropic')
  })

  it('returns explicit types as-is (openai-compatible/gemini/bedrock)', () => {
    expect(resolveProtocolType('openai-compatible')).toBe('openai-compatible')
    expect(resolveProtocolType('gemini')).toBe('gemini')
    expect(resolveProtocolType('bedrock')).toBe('bedrock')
  })

  it('falls back to CLAUDE_CODE_API_PROVIDER env when type is auto/undefined', () => {
    process.env.CLAUDE_CODE_API_PROVIDER = 'openai-compatible'
    expect(resolveProtocolType('auto')).toBe('openai-compatible')
    expect(resolveProtocolType(undefined)).toBe('openai-compatible')
  })

  it('falls back to anthropic when type auto/undefined and no env override', () => {
    expect(resolveProtocolType('auto')).toBe('anthropic')
    expect(resolveProtocolType(undefined)).toBe('anthropic')
  })

  it('does not use env override when explicit type is given (type wins)', () => {
    process.env.CLAUDE_CODE_API_PROVIDER = 'openai-compatible'
    expect(resolveProtocolType('firstParty')).toBe('anthropic')
    expect(resolveProtocolType('gemini')).toBe('gemini')
  })

  it('auto-detects openai-compatible from non-anthropic baseUrl host (issue #28)', () => {
    expect(resolveProtocolType('auto', 'https://api.deepseek.com/v1')).toBe('openai-compatible')
    expect(resolveProtocolType(undefined, 'https://proxy.example.com')).toBe('openai-compatible')
  })

  it('returns anthropic for official baseUrl host', () => {
    expect(resolveProtocolType('auto', 'https://api.anthropic.com')).toBe('anthropic')
  })

  it('invalid baseUrl: non-whitelist → openai-compatible (issue #28 semantics)', () => {
    // #28：非白名单 host（含无法解析的无效 URL）→ 判为 openai-compatible
    // （isAllowedAnthropicHost catch 返回 false，与方案"非白名单 → openai-compatible"一致）
    expect(resolveProtocolType('auto', 'not-a-url')).toBe('openai-compatible')
  })
})

describe('isAllowedAnthropicHost', () => {
  it('returns true for undefined/empty baseUrl', () => {
    expect(isAllowedAnthropicHost()).toBe(true)
    expect(isAllowedAnthropicHost('')).toBe(true)
  })

  it('returns true for official anthropic host', () => {
    expect(isAllowedAnthropicHost('https://api.anthropic.com/v1')).toBe(true)
  })

  it('returns false for non-anthropic host', () => {
    expect(isAllowedAnthropicHost('https://api.deepseek.com/v1')).toBe(false)
  })

  it('returns false for invalid URL', () => {
    expect(isAllowedAnthropicHost('not-a-url')).toBe(false)
  })

  it('allows staging host for ant users', () => {
    const before = process.env.USER_TYPE
    try {
      delete process.env.USER_TYPE
      expect(isAllowedAnthropicHost('https://api-staging.anthropic.com')).toBe(false)
      process.env.USER_TYPE = 'ant'
      expect(isAllowedAnthropicHost('https://api-staging.anthropic.com')).toBe(true)
    } finally {
      if (before === undefined) {
        delete process.env.USER_TYPE
      } else {
        process.env.USER_TYPE = before
      }
    }
  })
})

describe('VALID_PROVIDER_TYPES / isProviderTypeValid', () => {
  it('has all 5 valid types', () => {
    expect(VALID_PROVIDER_TYPES).toEqual([
      'firstParty',
      'openai-compatible',
      'gemini',
      'bedrock',
      'auto',
    ])
  })

  it('accepts valid types', () => {
    for (const t of VALID_PROVIDER_TYPES) {
      expect(isProviderTypeValid(t)).toBe(true)
    }
  })

  it('rejects invalid/undefined types', () => {
    expect(isProviderTypeValid('foo')).toBe(false)
    expect(isProviderTypeValid(undefined)).toBe(false)
    expect(isProviderTypeValid('first-party')).toBe(false)
  })
})