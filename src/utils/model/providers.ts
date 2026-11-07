import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from '../../services/analytics/index.js'
import { getInitialSettings } from '../settings/settings.js'
import { resolveProtocolType, isAllowedAnthropicHost } from '../../commands/provider/resolve.js'
import { getSessionProvider } from '../../commands/provider/providerActivation.js'

export type APIProvider = 'firstParty' | 'openai-compatible' | 'gemini' | 'bedrock'

let warnedNonFirstPartyHost = false

export function getAPIProvider(): APIProvider {
  // 1. 优先读取 Provider 配置块的 type 字段
  const settings = getInitialSettings()
  const providers = (settings as Record<string, unknown>)?.providers as
    | Record<string, { type?: string }>
    | undefined
  // 会话级切换（`/provider -s`）只改进程内状态、不写 settings.activeProvider。
  // 只读 settings 会拿到上一家的 type（#10 同类：用旧实体判断当前请求），
  // 故按 registry 同口径取「session > settings.activeProvider」。
  // 用 session 模块态 + 已缓存的 settings，不读盘（本函数在能力判定/遥测多处调用）。
  const activeProviderName =
    getSessionProvider() ??
    ((settings as Record<string, unknown>)?.activeProvider as string | undefined)
  if (providers && activeProviderName) {
    const activeProvider = providers[activeProviderName]
    if (activeProvider?.type && activeProvider.type !== 'auto') {
      if (activeProvider.type === 'anthropic') {
        // 配置层别名：`type: "anthropic"` 与 `firstParty` 同义，内部统一返回 firstParty
        return 'firstParty'
      }
      if (activeProvider.type === 'firstParty' || activeProvider.type === 'openai-compatible' || activeProvider.type === 'gemini' || activeProvider.type === 'bedrock') {
        return activeProvider.type
      }
    }
  }

  // 2. 环境变量 + 3. 自动检测：委托 resolve.ts 单一来源（问题 #6/#28）
  //    anthropic → firstParty 归一（APIProvider 命名 vs ProtocolType 命名）。
  //    #8.1：具名 provider 缺失 type 时不再按 host 猜测（与 registry 同口径）。
  const resolved = resolveProtocolType(undefined, process.env.ANTHROPIC_BASE_URL, {
    allowHostInference: !activeProviderName,
  })
  if (resolved === 'anthropic') {
    return 'firstParty'
  }
  // 告警只打一次：本函数在 analytics/迁移/能力判定多处调用，重复打印会刷屏
  if (!warnedNonFirstPartyHost) {
    warnedNonFirstPartyHost = true
    console.warn(
      'getAPIProvider(): ANTHROPIC_BASE_URL 指向非官方地址，自动检测为 openai-compatible。',
      '如果此判断不准确，请通过 settings.json 的 type 字段明确指定。'
    )
  }
  return resolved
}

export function getAPIProviderForStatsig(): AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS {
  // MiniClaude 不使用 Statsig，此函数仅保持接口兼容性
  return getAPIProvider() as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
}

/**
 * Check if ANTHROPIC_BASE_URL is a first-party Anthropic API URL.
 * Returns true if not set (default API) or points to api.anthropic.com
 * (or api-staging.anthropic.com for ant users).
 */
export function isFirstPartyAnthropicBaseUrl(): boolean {
  // 委托 resolve.ts 单一实现（问题 #28/final 审核：消除 host 判定重复）
  return isAllowedAnthropicHost(process.env.ANTHROPIC_BASE_URL)
}

/**
 * #8.1 反向协议提示：当前按原生 anthropic 协议请求，但 base_url 指向非官方 host，
 * 且该 provider 没有显式声明 type —— 上游 400 很可能是「端点其实是 OpenAI 兼容，
 * 被按 Messages 格式请求」。与 shim 的 404 提示对称，给出可操作建议而不是让用户猜。
 *
 * 显式声明 type 的配置不提示（用户已明确协议，避免噪音）；纯 env 配置也不提示
 * （非官方 host 仍走 host 启发式，不会落到 anthropic 协议分支）。
 */
export function shouldSuggestOpenAICompatibleType(): boolean {
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl || isAllowedAnthropicHost(baseUrl)) return false
  if (getAPIProvider() !== 'firstParty') return false

  try {
    const settings = getInitialSettings() as {
      activeProvider?: string
      providers?: Record<string, { type?: string }>
    }
    const name = getSessionProvider() ?? settings?.activeProvider
    if (!name) return false
    const declaredType = settings?.providers?.[name]?.type
    return !declaredType || declaredType === 'auto'
  } catch {
    return false
  }
}
