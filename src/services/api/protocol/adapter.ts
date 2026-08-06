// MiniClaude/src/services/api/protocol/adapter.ts
import type { AdapterRequest, UnifiedResponse, UnifiedStreamEvent } from './types'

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

  getDefaultModel(tier: 'sonnet' | 'haiku' | 'opus'): string
  /** 默认能力；可选 model 供支持 per-model 覆盖的适配器解析（anthropic 忽略） */
  getDefaultCapabilities(model?: string): { contextWindow: number; maxOutputTokens: number }
}