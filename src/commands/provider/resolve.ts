// MiniClaude/src/commands/provider/resolve.ts
// 协议解析单一来源（方案步骤 3，问题 #6/#28）
// 归一 'firstParty' → 'anthropic'（'firstParty' 为 settings APIProvider 命名，
// 'anthropic' 为 ProtocolType 命名 —— 两者本为同一协议）。

export type ResolvableProviderType = 'firstParty' | 'anthropic' | 'openai-compatible' | 'gemini' | 'bedrock' | 'auto'

export type ResolvedProtocolType = 'anthropic' | 'openai-compatible' | 'gemini' | 'bedrock'

/**
 * 判断 baseUrl 是否为 Anthropic 官方端点（与 providers.ts:isFirstPartyAnthropicBaseUrl 口径一致）。
 * 内联实现避免 resolve.ts ↔ providers.ts 循环依赖（providers.ts 会复用本模块）。
 */
export function isAllowedAnthropicHost(baseUrl?: string): boolean {
  if (!baseUrl) return true

  try {
    const host = new URL(baseUrl).host

    // anthropic 官方地址
    const allowedHosts = ['api.anthropic.com']
    if (process.env.USER_TYPE === 'ant') {
      allowedHosts.push('api-staging.anthropic.com')
    }

    // 仅允许官方 host（决策 3：删除 includes('anthropic') 子串匹配——
    // 恶意域名如 anthropic-mirror.example.com 不再被判 anthropic 协议，
    // 避免 codex OAuth token 注入 / CCH 签名暴露）
    return allowedHosts.includes(host)
  } catch {
    return false
  }
}

/**
 * 协议解析唯一入口。判定顺序：
 *  1. providers.type（'firstParty' 归一 'anthropic'；gemini/bedrock 原样返回由 registry 做可用性校验）
 *  2. CLAUDE_CODE_API_PROVIDER 环境变量（'auto' 或未指定 type 时）
 *  3. ANTHROPIC_BASE_URL host 自动检测（非官方端点 → openai-compatible，问题 #28）
 */
export function resolveProtocolType(
  type: ResolvableProviderType | undefined,
  baseUrl?: string,
  options: ResolveProtocolOptions = {},
): ResolvedProtocolType {
  return resolveProtocolWithSource(type, baseUrl, options).protocol
}

/** resolveProtocolWithSource 的可选行为开关 */
export interface ResolveProtocolOptions {
  /**
   * 是否允许 `ANTHROPIC_BASE_URL` host 启发式推断（第 3 层）。默认 true。
   *
   * 具名 provider 关闭该层（#8.1）：缺失 type 时按原生 anthropic 处理并告警，
   * 不再把 Anthropic Messages 格式的第三方网关猜成 openai-compatible。
   * 纯 env 配置（无 providers 条目）仍保留启发式——它没有可写 type 的地方。
   */
  allowHostInference?: boolean
}

/** 协议判定来源：显式 type / 环境变量 / host 启发式 / 默认 anthropic */
export type ProtocolResolutionSource = 'type' | 'env' | 'host' | 'default'

export interface ProtocolResolution {
  protocol: ResolvedProtocolType
  source: ProtocolResolutionSource
}

/**
 * 与 resolveProtocolType 同逻辑，额外返回**判定来源**。
 *
 * 存在意义：`source === 'host'` 表示协议是「猜」出来的（配置里没有 type、也没设
 * CLAUDE_CODE_API_PROVIDER）。此时若端点是 Anthropic Messages 格式的第三方网关，
 * 会被错误翻译成 Chat Completions 并 404 —— 调用方（registry 告警 / shim 的 404 提示 /
 * /provider 列表）需要据此给出可操作建议，而不是静默失败。
 */
/** 配置/环境变量中表示 anthropic 协议的字面量（firstParty 为历史命名，anthropic 为别名） */
function isAnthropicLiteral(value: string | undefined): boolean {
  return value === 'firstParty' || value === 'anthropic'
}

export function resolveProtocolWithSource(
  type: ResolvableProviderType | undefined,
  baseUrl?: string,
  options: ResolveProtocolOptions = {},
): ProtocolResolution {
  if (isAnthropicLiteral(type)) {
    return { protocol: 'anthropic', source: 'type' }
  }
  if (type === 'openai-compatible' || type === 'gemini' || type === 'bedrock') {
    return { protocol: type, source: 'type' }
  }

  // 'auto' 或未指定：env 检测
  const envProvider = process.env['CLAUDE_CODE_API_PROVIDER']

  if (isAnthropicLiteral(envProvider)) {
    return { protocol: 'anthropic', source: 'env' }
  }

  if (
    envProvider === 'openai-compatible' ||
    envProvider === 'gemini' ||
    envProvider === 'bedrock'
  ) {
    return { protocol: envProvider, source: 'env' }
  }

  // ANTHROPIC_BASE_URL host 自动检测（第 3 个路由来源，统一到单一来源处理）。
  // 具名 provider 显式关闭该层（#8.1）：缺失 type 时按原生 anthropic 处理，不再猜。
  if (
    options.allowHostInference !== false &&
    baseUrl &&
    !isAllowedAnthropicHost(baseUrl)
  ) {
    return { protocol: 'openai-compatible', source: 'host' }
  }

  return { protocol: 'anthropic', source: 'default' }
}

/**
 * ProviderConfig.type 合法枚举（#14：--type 校验用）。
 */
export const VALID_PROVIDER_TYPES: readonly ResolvableProviderType[] = [
  'firstParty',
  'anthropic',
  'openai-compatible',
  'gemini',
  'bedrock',
  'auto',
]

export function isProviderTypeValid(type: string | undefined): type is ResolvableProviderType {
  return type !== undefined && (VALID_PROVIDER_TYPES as readonly string[]).includes(type)
}
