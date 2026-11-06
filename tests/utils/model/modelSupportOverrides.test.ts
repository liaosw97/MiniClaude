import { afterEach, describe, expect, it, vi } from 'vitest'

// #10 同类回归：能力覆盖的档位匹配此前只读 ANTHROPIC_DEFAULT_*_MODEL，
// 与 model.ts 的新口径（defaultModels 优先）不一致 —— 只配 defaultModels 时匹配不上。
const state = vi.hoisted(() => ({
  apiProvider: 'openai-compatible' as string,
  tierModels: {} as Record<string, string | undefined>,
}))

vi.mock('src/utils/model/providers', () => ({
  getAPIProvider: () => state.apiProvider,
}))

vi.mock('src/utils/model/providerTierModels', () => ({
  getProviderTierModel: (tier: string) => state.tierModels[tier],
  getProviderActivationEpoch: () => 0,
}))

import { get3PModelCapabilityOverride } from 'src/utils/model/modelSupportOverrides'

const ENV_KEYS = [
  'ANTHROPIC_DEFAULT_OPUS_MODEL',
  'ANTHROPIC_DEFAULT_SONNET_MODEL',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL',
  'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
] as const

describe('get3PModelCapabilityOverride 档位解析口径', () => {
  const saved = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]))

  afterEach(() => {
    for (const k of ENV_KEYS) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
    state.apiProvider = 'openai-compatible'
    state.tierModels = {}
  })

  it('defaultModels 命中的档位模型也能匹配能力覆盖（不依赖 env 模型名）', () => {
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES = 'effort,thinking'
    state.tierModels = { sonnet: 'qwen-max-dm' }

    expect(get3PModelCapabilityOverride('qwen-max-dm', 'effort')).toBe(true)
    expect(get3PModelCapabilityOverride('qwen-max-dm', 'thinking')).toBe(true)
    expect(get3PModelCapabilityOverride('qwen-max-dm', 'adaptive_thinking')).toBe(false)
  })

  it('未配置 defaultModels 时仍按 env 模型名匹配（既有行为不变）', () => {
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL = 'glm-4.6-env'
    process.env.ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES = 'effort'
    state.tierModels = {}

    expect(get3PModelCapabilityOverride('glm-4.6-env', 'effort')).toBe(true)
    expect(get3PModelCapabilityOverride('glm-4.6-env', 'thinking')).toBe(false)
  })

  it('defaultModels 优先于 env（与 model.ts 一致）', () => {
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL = 'env-haiku-model'
    process.env.ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES = 'effort'
    state.tierModels = { haiku: 'dm-haiku-model' }

    expect(get3PModelCapabilityOverride('dm-haiku-model', 'effort')).toBe(true)
    // env 里那个名字不再匹配（档位模型已被 defaultModels 覆盖）
    expect(get3PModelCapabilityOverride('env-haiku-model', 'effort')).toBeUndefined()
  })

  it('firstParty 直接返回 undefined', () => {
    state.apiProvider = 'firstParty'
    process.env.ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES = 'effort'
    state.tierModels = { sonnet: 'firstparty-model' }
    expect(get3PModelCapabilityOverride('firstparty-model', 'effort')).toBeUndefined()
  })
})
