import memoize from 'lodash-es/memoize.js'
import { getAPIProvider } from './providers.js'
import { getProviderActivationEpoch, getProviderTierModel } from './providerTierModels.js'

export type ModelCapabilityOverride =
  | 'effort'
  | 'max_effort'
  | 'thinking'
  | 'adaptive_thinking'
  | 'interleaved_thinking'

const TIERS = [
  {
    tier: 'opus',
    modelEnvVar: 'ANTHROPIC_DEFAULT_OPUS_MODEL',
    capabilitiesEnvVar: 'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
  },
  {
    tier: 'sonnet',
    modelEnvVar: 'ANTHROPIC_DEFAULT_SONNET_MODEL',
    capabilitiesEnvVar: 'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
  },
  {
    tier: 'haiku',
    modelEnvVar: 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    capabilitiesEnvVar: 'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  },
] as const

/**
 * Check whether a 3p model capability override is set for a model that matches one of
 * the pinned ANTHROPIC_DEFAULT_*_MODEL env vars.
 */
export const get3PModelCapabilityOverride = memoize(
  (model: string, capability: ModelCapabilityOverride): boolean | undefined => {
    if (getAPIProvider() === 'firstParty') {
      return undefined
    }
    const m = model.toLowerCase()
    for (const tier of TIERS) {
      // 与 model.ts 同口径：defaultModels 优先，未配置才读 env。
      // 否则用户只配了 defaultModels（不写 env）时，能力覆盖永远匹配不上。
      const pinned = getProviderTierModel(tier.tier) ?? process.env[tier.modelEnvVar]
      const capabilities = process.env[tier.capabilitiesEnvVar]
      if (!pinned || capabilities === undefined) continue
      if (m !== pinned.toLowerCase()) continue
      return capabilities
        .toLowerCase()
        .split(',')
        .map(s => s.trim())
        .includes(capability)
    }
    return undefined
  },
  // 结果依赖「当前 provider」（getAPIProvider + 档位/env），缓存键带上激活世代，
  // 避免 /provider 切换后沿用上一家的能力判定（#10 同类：旧实体结果服务新请求）。
  (model, capability) =>
    `${getProviderActivationEpoch()}:${model.toLowerCase()}:${capability}`,
)
