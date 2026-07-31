// MiniClaude/src/services/api/protocol/types.ts

export interface TextContent { type: 'text'; text: string; cacheControl?: { type: 'ephemeral' } }
export interface ToolUseContent { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
export interface ToolResultContent { type: 'tool_result'; toolUseId: string; content: ContentBlock[]; isError?: boolean } // 有意递归：ContentBlock 包含 ToolResultContent
export interface ThinkingContent { type: 'thinking'; thinking: string; signature?: string }

export type ContentBlock = TextContent | ToolUseContent | ToolResultContent | ThinkingContent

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
  thinking?: { type: 'enabled'; budgetTokens: number }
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