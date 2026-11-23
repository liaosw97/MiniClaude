// MiniClaude/src/services/api/protocol/adapter.ts
import type { AdapterPricing, AdapterRequest, PricingSource, UnifiedResponse, UnifiedStreamEvent } from './types'

export type ProtocolType = 'anthropic' | 'openai-compatible' | 'gemini' | 'bedrock'

export type ProtocolFeature =
  | 'thinking' | 'cache_control' | 'tool_search' | 'beta_headers'
  | 'image_input' | 'parallel_tool_use' | 'streaming'
  | 'adaptive_thinking' | 'structured_output' | 'eager_input_streaming'

export interface ProtocolAdapter {
  readonly protocolType: ProtocolType
  readonly providerName: string

  supports(feature: ProtocolFeature, model?: string): boolean

  sendStream(request: AdapterRequest): AsyncIterable<UnifiedStreamEvent>
  sendNonStreaming(request: AdapterRequest): Promise<UnifiedResponse>

  /**
   * 返回一个底层 fetch 被替换的新适配器实例（trace 录制 / 代理注入用）。
   * 实现方必须返回独立实例，不得修改共享实例（OpenAI 兼容协议默认原生 SDK 自建 fetch，
   * 绕过 trace fetch 包装导致 trace 录制缺失；此方法让 fetchOverride 透传到 SDK 层）。
   */
  withFetch?(fetchFn: typeof fetch): ProtocolAdapter

  /** 默认能力；可选 model 供支持 per-model 覆盖的适配器解析（anthropic 忽略） */
  getDefaultCapabilities(model?: string): { contextWindow: number; maxOutputTokens: number }

  /**
   * A6：provider 价格表（未配置时返回 undefined）。
   * 用于 non-anthropic 路线的成本估算；anthropic 路径不实现（走内置 MODEL_COSTS）。
   */
  getPricing?(model?: string): AdapterPricing | undefined

  /**
   * P4：价目来源开关（未实现 = 'snapshot' 语义，即快照优先）。
   * 用于让「settings 价被快照遮蔽」成为可显式关闭的行为，而不是靠改文件名躲。
   */
  getPricingSource?(): PricingSource
}