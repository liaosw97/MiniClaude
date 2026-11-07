import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { APIProvider } from 'src/utils/model/providers'

// 隔离真实用户配置（~/.claude/settings.json 可能含 providers + activeProvider，
// 会污染 getAPIProvider 的配置块分支）——mock getInitialSettings 返回空配置。
vi.mock('src/utils/settings/settings', () => ({
  getInitialSettings: vi.fn(() => ({})),
}))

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

  it('配置 type: "anthropic" → 内部仍归一为 firstParty，且不受 env 覆盖影响', async () => {
    process.env['ANTHROPIC_BASE_URL'] = 'https://gw.example.com'
    // 显式 type 必须优先于 CLAUDE_CODE_API_PROVIDER（未知 type 会落入 env 分支 → openai-compatible）
    process.env['CLAUDE_CODE_API_PROVIDER'] = 'openai-compatible'
    const settings = await import('src/utils/settings/settings')
    vi.mocked(settings.getInitialSettings).mockReturnValue({
      activeProvider: 'gw',
      providers: {
        gw: { type: 'anthropic', env: { ANTHROPIC_BASE_URL: 'https://gw.example.com' } },
      },
    } as never)
    const mod = await import('src/utils/model/providers')
    expect(mod.getAPIProvider()).toBe('firstParty')
    vi.mocked(settings.getInitialSettings).mockReturnValue({})
    delete process.env['CLAUDE_CODE_API_PROVIDER']
  })

  it('具名 provider 未声明 type + 非官方 host → firstParty（#8.1 不再按 host 猜）', async () => {
    process.env['ANTHROPIC_BASE_URL'] = 'https://gw.example.com'
    const settings = await import('src/utils/settings/settings')
    vi.mocked(settings.getInitialSettings).mockReturnValue({
      activeProvider: 'gw',
      providers: { gw: { env: { ANTHROPIC_BASE_URL: 'https://gw.example.com' } } },
    } as never)
    const mod = await import('src/utils/model/providers')
    expect(mod.getAPIProvider()).toBe('firstParty')
    vi.mocked(settings.getInitialSettings).mockReturnValue({})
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