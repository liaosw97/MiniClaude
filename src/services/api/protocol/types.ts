// MiniClaude/src/services/api/protocol/types.ts

export interface TextContent { type: 'text'; text: string; cacheControl?: { type: 'ephemeral' } }
export interface ToolUseContent { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
export interface ToolResultContent { type: 'tool_result'; toolUseId: string; content: ContentBlock[]; isError?: boolean } // 有意递归：ContentBlock 包含 ToolResultContent
export interface ThinkingContent { type: 'thinking'; thinking: string; signature?: string }

/** A2：图片块（仿 Anthropic 形状；source.data 存 base64 data 或 URL，取决于 source.type） */
export interface ImageContent {
  type: 'image'
  source: { type: 'base64' | 'url'; media_type?: string; data?: string }
}

export type ContentBlock = TextContent | ToolUseContent | ToolResultContent | ThinkingContent | ImageContent

export interface UnifiedMessage { role: 'user' | 'assistant' | 'system'; content: ContentBlock[]; name?: string } // role 'system' 为 OpenAI Chat API 兼容预备，Anthropic 中 system 为顶层参数
export interface UnifiedTool { name: string; description: string; inputSchema: Record<string, unknown>; deferLoading?: boolean }

export interface Usage { inputTokens: number; outputTokens: number; cacheCreationTokens?: number; cacheReadTokens?: number }

export type UnifiedStreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_use_start'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_use_delta'; id: string; delta: Record<string, unknown> }
  | { type: 'tool_use_stop'; id: string }
  | { type: 'thinking'; delta: string; signature?: string }
  | { type: 'message_start'; id: string; model: string }
  | { type: 'message_delta'; stopReason?: string; usage?: Usage }
  | { type: 'error'; error: Error; requestId?: string }

export interface AdapterRequest {
  messages: UnifiedMessage[]
  system: string[]
  tools: UnifiedTool[]
  model: string
  maxTokens: number
  temperature?: number
  /** adaptive = 无 budget（claude.ts 对 adaptive 模型下发 {type:'adaptive'}）；enabled 保留 budget */
  thinking?: { type: 'enabled' | 'adaptive'; budgetTokens?: number }
  /** A1：Claude effort 等级（low/medium/high/max，来自 output_config.effort），映射为 OpenAI reasoning_effort */
  effort?: string
  /** A3：结构化输出 JSON schema 字符串（来自 output_config.format） */
  outputFormat?: string
  toolChoice?: { type: 'auto' | 'any' | 'none' } | { type: 'tool'; name: string }
  stream: boolean
  signal?: AbortSignal
}

export interface UnifiedResponse {
  message: UnifiedMessage
  stopReason: string | null
  usage: Usage
  model: string
  id: string
}