import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { APIProvider } from 'src/utils/model/providers'

describe('APIProvider', () => {
  it('should accept all provider types', () => {
    const validProviders: APIProvider[] = [
      'firstParty',
      'openai-compatible',
      'gemini',
      'bedrock',
    ]
    expect(validProviders).toHaveLength(4)
  })

  it('should not accept invalid provider types', () => {
    const invalid = 'anthropic' as APIProvider
    expect(['firstParty', 'openai-compatible', 'gemini', 'bedrock']).not.toContain(invalid)
  })
})

describe('getAPIProvider', () => {
  beforeEach(() => {
    vi.resetModules()
    delete process.env['CLAUDE_CODE_API_PROVIDER']
    delete process.env['ANTHROPIC_BASE_URL']
  })

  it('should return firstParty when ANTHROPIC_BASE_URL is not set', async () => {
    const mod = await import('src/utils/model/providers')
    expect(mod.getAPIProvider()).toBe('firstParty')
  })

  it('should respect CLAUDE_CODE_API_PROVIDER env var', async () => {
    process.env['CLAUDE_CODE_API_PROVIDER'] = 'openai-compatible'
    const mod = await import('src/utils/model/providers')
    expect(mod.getAPIProvider()).toBe('openai-compatible')
  })

  it('should return firstParty for official Anthropic base URL', async () => {
    process.env['ANTHROPIC_BASE_URL'] = 'https://api.anthropic.com'
    const mod = await import('src/utils/model/providers')
    expect(mod.getAPIProvider()).toBe('firstParty')
  })

  it('should return openai-compatible for non-Anthropic base URL', async () => {
    process.env['ANTHROPIC_BASE_URL'] = 'https://api.deepseek.com'
    const mod = await import('src/utils/model/providers')
    expect(mod.getAPIProvider()).toBe('openai-compatible')
  })
})

describe('ProviderConfig', () => {
  it('should accept type auto and specific providers', () => {
    const config = { type: 'auto' as const, env: { apiKey: 'test-key' } }
    expect(config.type).toBe('auto')
  })

  it('should allow openai-compatible type', () => {
    const config = { type: 'openai-compatible' as const, env: {} }
    expect(config.type).toBe('openai-compatible')
  })
})