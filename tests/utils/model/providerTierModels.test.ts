import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('src/utils/settings/settings', () => ({
  getSettings_DEPRECATED: vi.fn(() => ({})),
  getInitialSettings: vi.fn(() => ({})),
}))

// 内置默认名来自 modelStrings（依赖 auth/config 初始化），单测里固定住
vi.mock('src/utils/model/modelStrings', () => ({
  getModelStrings: () => ({
    sonnet46: 'claude-sonnet-4-6',
    haiku45: 'claude-haiku-4-5',
    opus46: 'claude-opus-4-6',
  }),
  resolveOverriddenModel: (name: string) => name,
}))

import {
  getDefaultHaikuModel,
  getDefaultOpusModel,
  getDefaultSonnetModel,
  getSmallFastModel,
  parseUserSpecifiedModel,
} from 'src/utils/model/model'
import {
  resetActiveProviderTierModelsForTestingOnly,
  setActiveProviderTierModels,
} from 'src/utils/model/providerTierModels'
import { getSettings_DEPRECATED } from 'src/utils/settings/settings'

const ENV_KEYS = [
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_SMALL_FAST_MODEL',
] as const

describe('provider 档位模型（defaultModels）接线', () => {
  let savedEnv: Record<string, string | undefined>

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]))
    for (const k of ENV_KEYS) delete process.env[k]
    resetActiveProviderTierModelsForTestingOnly()
    vi.mocked(getSettings_DEPRECATED).mockReturnValue({} as never)
  })

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (savedEnv[k] === undefined) delete process.env[k]
      else process.env[k] = savedEnv[k]
    }
    resetActiveProviderTierModelsForTestingOnly()
    vi.mocked(getSettings_DEPRECATED).mockReturnValue({} as never)
  })

  it('defaultModels 覆盖对应的 ANTHROPIC_DEFAULT_*_MODEL', () => {
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'env-sonnet'
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'env-haiku'
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'env-opus'
    setActiveProviderTierModels({
      sonnet: 'provider-sonnet',
      haiku: 'provider-haiku',
      opus: 'provider-opus',
    })

    expect(getDefaultSonnetModel()).toBe('provider-sonnet')
    expect(getDefaultHaikuModel()).toBe('provider-haiku')
    expect(getDefaultOpusModel()).toBe('provider-opus')
  })

  it('未配置 defaultModels 时沿用 ANTHROPIC_DEFAULT_*_MODEL（既有行为不变）', () => {
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL = 'env-sonnet'
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'env-haiku'
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'env-opus'

    expect(getDefaultSonnetModel()).toBe('env-sonnet')
    expect(getDefaultHaikuModel()).toBe('env-haiku')
    expect(getDefaultOpusModel()).toBe('env-opus')
  })

  it('两者都没有时回落内置 canonical 名', () => {
    expect(getDefaultSonnetModel()).toContain('sonnet')
    expect(getDefaultHaikuModel()).toContain('haiku')
    expect(getDefaultOpusModel()).toContain('opus')
  })

  it('只覆盖部分档位：未覆盖的档位仍走 env', () => {
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'env-haiku'
    setActiveProviderTierModels({ sonnet: 'provider-sonnet' })

    expect(getDefaultSonnetModel()).toBe('provider-sonnet')
    expect(getDefaultHaikuModel()).toBe('env-haiku')
  })

  it('启动时未激活 provider → 回落到 settings.activeProvider 的 defaultModels', () => {
    vi.mocked(getSettings_DEPRECATED).mockReturnValue({
      activeProvider: 'deepseek',
      providers: {
        deepseek: { defaultModels: { sonnet: 'deepseek-chat', haiku: 'deepseek-chat' } },
      },
    } as never)

    expect(getDefaultSonnetModel()).toBe('deepseek-chat')
    expect(getDefaultHaikuModel()).toBe('deepseek-chat')
    // 未配置的档位不受影响
    expect(getDefaultOpusModel()).not.toBe('deepseek-chat')
  })

  it('激活态（/provider -s 会话级切换）优先于 settings.activeProvider', () => {
    vi.mocked(getSettings_DEPRECATED).mockReturnValue({
      activeProvider: 'global-provider',
      providers: {
        'global-provider': { defaultModels: { sonnet: 'global-sonnet' } },
      },
    } as never)
    setActiveProviderTierModels({ sonnet: 'session-sonnet' })

    expect(getDefaultSonnetModel()).toBe('session-sonnet')
  })

  it('会话 provider 未配置某档位时，不回落到旧的全局 provider', () => {
    vi.mocked(getSettings_DEPRECATED).mockReturnValue({
      activeProvider: 'global-provider',
      providers: {
        'global-provider': { defaultModels: { opus: 'global-opus' } },
      },
    } as never)
    setActiveProviderTierModels({ sonnet: 'session-sonnet' })

    expect(getDefaultSonnetModel()).toBe('session-sonnet')
    expect(getDefaultOpusModel()).not.toBe('global-opus')
  })
  it('ANTHROPIC_SMALL_FAST_MODEL 仍优先于 defaultModels.haiku（更具体的设置胜出）', () => {
    process.env.ANTHROPIC_SMALL_FAST_MODEL = 'small-fast'
    setActiveProviderTierModels({ haiku: 'provider-haiku' })

    expect(getSmallFastModel()).toBe('small-fast')
    // 但显式的 haiku 档位（/model haiku）仍用 provider 值
    expect(getDefaultHaikuModel()).toBe('provider-haiku')
  })

  it('/model haiku 别名解析走 defaultModels.haiku（端到端）', () => {
    setActiveProviderTierModels({ haiku: 'deepseek-chat' })
    expect(parseUserSpecifiedModel('haiku')).toBe('deepseek-chat')
  })
})
