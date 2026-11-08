// MiniClaude/src/utils/model/providerTierModels.ts
//
// provider 档位模型（`providers.<name>.defaultModels`）的进程内激活态。
//
// 语义（见 docs/openai-provider-guide.md「模型档位映射」）：
// `defaultModels.{opus,sonnet,haiku}` 与 `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`
// 一一对应（配置时两者取值应相同）；同时存在时 **defaultModels 覆盖对应 env**。
//
// 为什么用模块级状态而不是每次读 settings：
// 1. `/provider -s`（会话级切换）只改进程内状态，不写 `settings.activeProvider`，
//    只读 settings 会拿到上一家 provider 的档位映射；
// 2. `getDefault{Sonnet,Haiku,Opus}Model()` 在模型解析热路径上（每请求多次），
//    避免重复读盘。
//
// 启动时尚未激活过 provider（本模块为空）→ 由 model.ts 回落到
// `settings.activeProvider` 对应条目的 defaultModels。

import { getSettings_DEPRECATED } from '../settings/settings.js'

export interface ProviderTierModels {
  sonnet?: string
  haiku?: string
  opus?: string
}

let activeTierModels: ProviderTierModels | undefined
/** 当前进程是否已经激活过 provider；区分「无档位配置」与「尚未激活」。 */
let hasActiveProvider = false
/** 激活次数：供依赖「当前 provider」的 memoize 缓存失效（比逐次读盘便宜） */
let activationEpoch = 0

/** 激活 provider 时写入（global 与 session 两条路径都要写） */
export function setActiveProviderTierModels(
  models: ProviderTierModels | undefined,
): void {
  activeTierModels = models
  hasActiveProvider = true
  activationEpoch++
}

export function getActiveProviderTierModels(): ProviderTierModels | undefined {
  return activeTierModels
}

/** 每次 provider 激活 +1；用于给依赖当前 provider 的缓存做键 */
export function getProviderActivationEpoch(): number {
  return activationEpoch
}

/** 仅供测试：重置模块级状态 */
export function resetActiveProviderTierModelsForTestingOnly(): void {
  activeTierModels = undefined
  hasActiveProvider = false
  activationEpoch = 0
}

/**
 * 档位 → 模型名（`defaultModels.<档位>` 优先，覆盖 `ANTHROPIC_DEFAULT_*_MODEL`）。
 * 读取顺序：激活态（含 /provider -s）→ settings.activeProvider → undefined。
 *
 * 与 `model.ts` 的 `getDefault{Sonnet,Haiku,Opus}Model()` 共用同一口径，
 * 避免两处各写一套优先级（#10 同类：同一实体在不同模块解析出不同结果）。
 */
export function getProviderTierModel(
  tier: keyof ProviderTierModels,
): string | undefined {
  const fromActivation = getActiveProviderTierModels()?.[tier]
  // 已激活 provider 后，未配置的档位必须保持未配置，不能回落到旧的全局 provider。
  // 只有进程启动且尚未激活过 provider 时，才使用 settings.activeProvider 作为初始值。
  if (hasActiveProvider) return fromActivation
  if (fromActivation) return fromActivation
  const settings = getSettings_DEPRECATED() as
    | {
        activeProvider?: string
        providers?: Record<string, { defaultModels?: ProviderTierModels }>
      }
    | undefined
  const name = settings?.activeProvider
  if (!name) return undefined
  return settings?.providers?.[name]?.defaultModels?.[tier] || undefined
}
