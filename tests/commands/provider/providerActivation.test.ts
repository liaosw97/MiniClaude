import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  activateProvider,
  getSessionProvider,
  getSessionEnvKeys,
  getActiveProviderName,
  injectProviderEnvAtStartup,
  resetActivationStateForTestingOnly,
} from 'src/commands/provider/providerActivation'
import { isProviderManagedEnvVar } from 'src/utils/managedEnvConstants'
import {
  getActiveProviderTierModels,
  resetActiveProviderTierModelsForTestingOnly,
} from 'src/utils/model/providerTierModels'

// --- 模块级 mock ---
const updateSettingsForSourceMock = vi.fn()
vi.mock('src/utils/settings/settings', () => ({
  updateSettingsForSource: (...args: unknown[]) => updateSettingsForSourceMock(...args),
  getSettingsFilePathForSource: vi.fn().mockReturnValue('/tmp/settings.json'),
  parseSettingsFile: vi.fn(),
}))

const applyConfigEnvMock = vi.fn()
vi.mock('src/utils/managedEnv', () => ({
  applyConfigEnvironmentVariables: () => applyConfigEnvMock(),
}))

import { parseSettingsFile } from 'src/utils/settings/settings'

const BASE_PROVIDER = {
  env: {
    ANTHROPIC_BASE_URL: 'https://proxy.example.com',
    ANTHROPIC_AUTH_TOKEN: 'sk-test',
  },
  model: 'claude-sonnet-4',
}

describe('providerActivation', () => {
  beforeEach(() => {
    resetActivationStateForTestingOnly()
    updateSettingsForSourceMock.mockReset()
    updateSettingsForSourceMock.mockReturnValue({ error: null })
    applyConfigEnvMock.mockReset()
    vi.mocked(parseSettingsFile).mockReset()
    vi.mocked(parseSettingsFile).mockReturnValue({ settings: null } as any)
    for (const key of Object.keys(process.env)) {
      if (
        key.startsWith('ANTHROPIC_') ||
        key.startsWith('CLAUDE_CODE_') ||
        key === 'SESSION_TEST'
      ) {
        delete process.env[key]
      }
    }
  })

  afterEach(() => {
    for (const key of Object.keys(process.env)) {
      if (
        key.startsWith('ANTHROPIC_') ||
        key.startsWith('CLAUDE_CODE_') ||
        key === 'SESSION_TEST'
      ) {
        delete process.env[key]
      }
    }
    resetActivationStateForTestingOnly()
  })

  it('should persist activeProvider and provider env for global switch (issue #1)', () => {
    const result = activateProvider('deepseek', { ...BASE_PROVIDER }, {})
    expect(result.error).toBeNull()
    expect(updateSettingsForSourceMock).toHaveBeenCalledWith(
      'userSettings',
      expect.objectContaining({
        activeProvider: 'deepseek',
        providers: expect.objectContaining({
          deepseek: expect.objectContaining({
            env: expect.objectContaining({
              ANTHROPIC_BASE_URL: 'https://proxy.example.com',
            }),
          }),
        }),
      }),
    )
  })

  it('should preserve existing provider type in settings on switch (issue #29 #regression)', () => {
    vi.mocked(parseSettingsFile).mockReturnValue({
      settings: {
        providers: {
          deepseek: {
            type: 'openai-compatible',
            env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1' },
          },
        },
      },
    } as any)
    const result = activateProvider('deepseek', {
      type: 'openai-compatible',
      env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1' },
    })
    expect(result.error).toBeNull()
    const settingsUpdate = updateSettingsForSourceMock.mock.calls[0][1]
    expect(settingsUpdate.providers.deepseek.type).toBe('openai-compatible')
  })

  it('should remove CLAUDE_CODE_API_PROVIDER from previous --type switch (issue #30)', () => {
    // 先做一次 --type 切换（激活服务记录 lastTypeOverrideKey）
    activateProvider('deepseek', { ...BASE_PROVIDER }, { typeOverride: 'openai-compatible' })
    expect(process.env.CLAUDE_CODE_API_PROVIDER).toBe('openai-compatible')
    // 再不带 --type 切换 → 残留被清理
    const result = activateProvider('deepseek', { ...BASE_PROVIDER }, {})
    expect(result.error).toBeNull()
    expect(process.env.CLAUDE_CODE_API_PROVIDER).toBeUndefined()
  })

  it('should set CLAUDE_CODE_API_PROVIDER when --type openai-compatible is given, and clear on next switch', () => {
    activateProvider('deepseek', { ...BASE_PROVIDER }, { typeOverride: 'openai-compatible' })
    expect(process.env.CLAUDE_CODE_API_PROVIDER).toBe('openai-compatible')

    // 下次不带 --type 的切换应清理残留
    activateProvider('deepseek', { ...BASE_PROVIDER }, {})
    expect(process.env.CLAUDE_CODE_API_PROVIDER).toBeUndefined()
  })

  it('should not set CLAUDE_CODE_API_PROVIDER for firstParty/auto overrides', () => {
    activateProvider('deepseek', { ...BASE_PROVIDER }, { typeOverride: 'firstParty' })
    expect(process.env.CLAUDE_CODE_API_PROVIDER).toBeUndefined()
    activateProvider('deepseek', { ...BASE_PROVIDER }, { typeOverride: 'auto' })
    expect(process.env.CLAUDE_CODE_API_PROVIDER).toBeUndefined()
  })

  it('provider env 中的 CLAUDE_CODE_API_PROVIDER 不注入，避免绕过 type 路由', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const result = activateProvider(
      'deepseek',
      {
        ...BASE_PROVIDER,
        env: {
          ...BASE_PROVIDER.env,
          CLAUDE_CODE_API_PROVIDER: 'openai-compatible',
        },
      },
      {},
    )
    expect(result.error).toBeNull()
    expect(process.env.CLAUDE_CODE_API_PROVIDER).toBeUndefined()
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('CLAUDE_CODE_API_PROVIDER'))
    warnSpy.mockRestore()
  })

  it('--type auto 保留用户预先设置的全局协议变量', () => {
    process.env.CLAUDE_CODE_API_PROVIDER = 'openai-compatible'
    const result = activateProvider('deepseek', { ...BASE_PROVIDER }, { typeOverride: 'auto' })
    expect(result.error).toBeNull()
    expect(process.env.CLAUDE_CODE_API_PROVIDER).toBe('openai-compatible')
  })

  it('should return explicit error when provider not found and not in settings (issue #9)', () => {
    const result = activateProvider('ghost', undefined, {})
    expect(result.error).toMatch(/not found/)
  })

  it('should fall back to settings provider when passed undefined (issue #9)', () => {
    vi.mocked(parseSettingsFile).mockReturnValue({
      settings: {
        providers: {
          deepseek: { ...BASE_PROVIDER },
        },
      },
    } as any)
    const result = activateProvider('deepseek', undefined, {})
    expect(result.error).toBeNull()
    expect(updateSettingsForSourceMock).toHaveBeenCalled()
  })

  it('session-only: injects env without persisting, records sessionProvider', () => {
    const result = activateProvider('deepseek', { ...BASE_PROVIDER }, { sessionOnly: true })
    expect(result.error).toBeNull()
    expect(updateSettingsForSourceMock).not.toHaveBeenCalled()
    expect(process.env.ANTHROPIC_BASE_URL).toBe('https://proxy.example.com')
    expect(getSessionProvider()).toBe('deepseek')
    expect(getSessionEnvKeys()).toContain('ANTHROPIC_BASE_URL')
  })

  it('session-only: openai-compatible provider routes via sessionProvider (issue #3)', () => {
    activateProvider('deepseek', {
      type: 'openai-compatible',
      env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1', ANTHROPIC_AUTH_TOKEN: 'sk' },
    }, { sessionOnly: true })
    expect(getSessionProvider()).toBe('deepseek')
    expect(getSessionEnvKeys()).toContain('ANTHROPIC_BASE_URL')
  })

  it('session-only 切换会清理启动阶段注入的旧 endpoint/token', () => {
    injectProviderEnvAtStartup({
      ANTHROPIC_BASE_URL: 'https://provider-a.example.com',
      ANTHROPIC_AUTH_TOKEN: 'token-a',
    })

    const result = activateProvider(
      'provider-b',
      {
        env: {
          ANTHROPIC_BASE_URL: 'https://provider-b.example.com',
          ANTHROPIC_AUTH_TOKEN: 'token-b',
        },
      },
      { sessionOnly: true },
    )

    expect(result.error).toBeNull()
    expect(process.env.ANTHROPIC_BASE_URL).toBe('https://provider-b.example.com')
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe('token-b')
  })

  it('session-only 切换不会删除用户后来修改过的启动注入变量', () => {
    injectProviderEnvAtStartup({
      ANTHROPIC_BASE_URL: 'https://provider-a.example.com',
    })
    process.env.ANTHROPIC_BASE_URL = 'https://user.example.com'

    activateProvider(
      'provider-b',
      { env: { ANTHROPIC_BASE_URL: 'https://provider-b.example.com' } },
      { sessionOnly: true },
    )

    expect(process.env.ANTHROPIC_BASE_URL).toBe('https://user.example.com')
  })
  it('global switch clears session env keys and resets sessionProvider (review item 7/10)', () => {
    activateProvider('deepseek', { ...BASE_PROVIDER }, { sessionOnly: true })
    activateProvider('other', { env: { ANTHROPIC_BASE_URL: 'https://other.example.com' } }, {})
    expect(process.env.ANTHROPIC_BASE_URL).toBe('https://other.example.com')
    expect(getSessionProvider()).toBeNull()
  })

  it('global switch clears previous injected global keys (issue #10/#19)', () => {
    activateProvider('deepseek', { env: { ANTHROPIC_BASE_URL: 'https://proxy.example.com' } }, {})
    expect(process.env.ANTHROPIC_BASE_URL).toBe('https://proxy.example.com')
    // 切到 first-party（无 baseUrl）→ 残留 baseUrl 被清理
    activateProvider('firstParty', { env: {} }, {})
    expect(process.env.ANTHROPIC_BASE_URL).toBeUndefined()
  })

  it('preserves user-set env keys (merge-only-missing semantics, issue #32)', () => {
    process.env.ANTHROPIC_AUTH_TOKEN = 'user-set-token'
    activateProvider('deepseek', { env: { ANTHROPIC_BASE_URL: 'https://proxy.example.com' } }, {})
    expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe('user-set-token')
  })

  it('host mode: filters managed env vars and does not write activeProvider', () => {
    process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = 'true'
    const env = {
      ANTHROPIC_BASE_URL: 'https://proxy.example.com',
      ANTHROPIC_AUTH_TOKEN: 'sk-test',
      CUSTOM_VAR: 'keep-me',
    }
    const result = activateProvider('deepseek', { env }, {})
    expect(result.error).toBeNull()
    const settingsUpdate = updateSettingsForSourceMock.mock.calls[0][1]
    expect(settingsUpdate.activeProvider).toBeUndefined()
    expect(settingsUpdate.providers.deepseek.env.ANTHROPIC_BASE_URL).toBeUndefined()
    expect(settingsUpdate.providers.deepseek.env.CUSTOM_VAR).toBe('keep-me')
  })

  it('host mode: CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=false not treated as host (issue #31)', () => {
    process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = 'false'
    const result = activateProvider('deepseek', { ...BASE_PROVIDER }, {})
    expect(result.error).toBeNull()
    const settingsUpdate = updateSettingsForSourceMock.mock.calls[0][1]
    expect(settingsUpdate.activeProvider).toBe('deepseek')
    expect(settingsUpdate.providers.deepseek.env.ANTHROPIC_BASE_URL).toBe('https://proxy.example.com')
  })

  it('missing env: does not crash, persists empty env (issue #21)', () => {
    const result = activateProvider('deepseek', { model: 'claude' } as any, {})
    expect(result.error).toBeNull()
    const settingsUpdate = updateSettingsForSourceMock.mock.calls[0][1]
    expect(settingsUpdate.providers.deepseek.env).toEqual({})
  })

  it('missing env when host-managed: does not crash (issue #21)', () => {
    process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = 'true'
    const result = activateProvider('deepseek', { model: 'claude' } as any, {})
    expect(result.error).toBeNull()
  })

  it('getActiveProviderName: session provider takes priority over activeProvider', () => {
    vi.mocked(parseSettingsFile).mockReturnValue({
      settings: { activeProvider: 'persisted' },
    } as any)
    activateProvider('deepseek', { ...BASE_PROVIDER }, { sessionOnly: true })
    expect(getActiveProviderName()).toBe('deepseek')
  })

  it('getActiveProviderName: falls back to activeProvider from settings when no session', () => {
    vi.mocked(parseSettingsFile).mockReturnValue({
      settings: { activeProvider: 'persisted' },
    } as any)
    expect(getActiveProviderName()).toBe('persisted')
  })

  it('getActiveProviderName: null when nothing active', () => {
    expect(getActiveProviderName()).toBeNull()
  })

  it('propagates error when updateSettingsForSource fails', () => {
    updateSettingsForSourceMock.mockReturnValue({ error: new Error('disk full') })
    const result = activateProvider('deepseek', { ...BASE_PROVIDER }, {})
    expect(result.error).toMatch(/disk full/)
  })

  it('激活时把 defaultModels 写入进程内档位映射（model.ts 读取）', () => {
    activateProvider(
      'deepseek',
      {
        ...BASE_PROVIDER,
        defaultModels: { sonnet: 'deepseek-chat', haiku: 'deepseek-chat' },
      },
      {},
    )
    expect(getActiveProviderTierModels()).toEqual({
      sonnet: 'deepseek-chat',
      haiku: 'deepseek-chat',
    })
  })

  it('会话级切换（-s）同样写入档位映射（不依赖 settings.activeProvider）', () => {
    activateProvider(
      'session-provider',
      { ...BASE_PROVIDER, defaultModels: { sonnet: 'session-sonnet' } },
      { sessionOnly: true },
    )
    expect(getActiveProviderTierModels()).toEqual({ sonnet: 'session-sonnet' })
  })

  it('未配置 defaultModels 的 provider 激活后清空档位映射（不残留上一家）', () => {
    activateProvider(
      'with-tiers',
      { ...BASE_PROVIDER, defaultModels: { sonnet: 'a' } },
      {},
    )
    expect(getActiveProviderTierModels()).toEqual({ sonnet: 'a' })

    activateProvider('without-tiers', { ...BASE_PROVIDER }, {})
    expect(getActiveProviderTierModels()).toBeUndefined()
  })

  it('resetActivationStateForTestingOnly 同时清空档位映射', () => {
    activateProvider(
      'with-tiers',
      { ...BASE_PROVIDER, defaultModels: { haiku: 'b' } },
      {},
    )
    resetActiveProviderTierModelsForTestingOnly()
    expect(getActiveProviderTierModels()).toBeUndefined()
  })

  it('verify managed env var list is consistent with filter (issue #31)', () => {
    expect(isProviderManagedEnvVar('ANTHROPIC_BASE_URL')).toBe(true)
    expect(isProviderManagedEnvVar('CUSTOM_VAR')).toBe(false)
  })
})