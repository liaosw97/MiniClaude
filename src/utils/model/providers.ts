import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from '../../services/analytics/index.js'
import { getInitialSettings } from '../settings/settings.js'

export type APIProvider = 'firstParty' | 'openai-compatible' | 'gemini' | 'bedrock'

export function getAPIProvider(): APIProvider {
  // 1. 优先读取 Provider 配置块的 type 字段
  const settings = getInitialSettings()
  const providers = (settings as Record<string, unknown>)?.providers as
    | Record<string, { type?: string }>
    | undefined
  const activeProviderName = (settings as Record<string, unknown>)?.activeProvider as string | undefined
  if (providers && activeProviderName) {
    const activeProvider = providers[activeProviderName]
    if (activeProvider?.type && activeProvider.type !== 'auto') {
      if (activeProvider.type === 'firstParty' || activeProvider.type === 'openai-compatible' || activeProvider.type === 'gemini' || activeProvider.type === 'bedrock') {
        return activeProvider.type
      }
    }
  }

  // 2. 环境变量
  const envProvider = process.env['CLAUDE_CODE_API_PROVIDER']
  if (envProvider === 'firstParty' || envProvider === 'openai-compatible') {
    return envProvider
  }

  // 3. 自动检测
  if (isFirstPartyAnthropicBaseUrl()) {
    return 'firstParty'
  }

  // 非 firstParty 不一定 = OpenAI Chat API 兼容（可能是自建代理/Bedrock/Vertex AI）
  console.warn(
    'getAPIProvider(): ANTHROPIC_BASE_URL 指向非官方地址，自动检测为 openai-compatible。',
    '如果此判断不准确，请通过 settings.json 的 type 字段明确指定。'
  )
  return 'openai-compatible'
}

export function getAPIProviderForStatsig(): AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS {
  // @ts-expect-error — MiniClaude 不使用 Statsig，此函数仅保持接口兼容性
  return getAPIProvider() as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS
}

/**
 * Check if ANTHROPIC_BASE_URL is a first-party Anthropic API URL.
 * Returns true if not set (default API) or points to api.anthropic.com
 * (or api-staging.anthropic.com for ant users).
 */
export function isFirstPartyAnthropicBaseUrl(): boolean {
  const baseUrl = process.env.ANTHROPIC_BASE_URL
  if (!baseUrl) {
    return true
  }
  try {
    const host = new URL(baseUrl).host
    const allowedHosts = ['api.anthropic.com']
    if (process.env.USER_TYPE === 'ant') {
      allowedHosts.push('api-staging.anthropic.com')
    }
    return allowedHosts.includes(host)
  } catch {
    console.warn(
      'isFirstPartyAnthropicBaseUrl(): ANTHROPIC_BASE_URL 格式无效，请检查配置。',
      '当前值:', process.env.ANTHROPIC_BASE_URL
    )
    return false
  }
}
