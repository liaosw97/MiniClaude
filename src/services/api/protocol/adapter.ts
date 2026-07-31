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
  getDefaultCapabilities(): { contextWindow: number; maxOutputTokens: number }
}