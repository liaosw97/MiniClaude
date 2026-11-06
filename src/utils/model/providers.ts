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
      if (activeProvider.type === 'firstParty' || activeProvider.type === 'openai-compatible' || activeProvider.type === 'gemini' || activeProvider.type === 'bedrock') {
        return activeProvider.type
      }
    }
  }

  // 2. 环境变量 + 3. 自动检测：委托 resolve.ts 单一来源（问题 #6/#28）
  //    anthropic → firstParty 归一（APIProvider 命名 vs ProtocolType 命名）。
  const resolved = resolveProtocolType(undefined, process.env.ANTHROPIC_BASE_URL)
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
