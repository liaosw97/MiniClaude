// MiniClaude/src/services/api/protocol/openai-to-sdk.ts
//
// Phase A 新模块（handoff-phase-a.md §3.1 + §3.2）：
// - toAdapterRequest：Anthropic 形状 params → 协议 AdapterRequest（openai-adapter 输入）
// - unifiedToSdkStream：协议 UnifiedStreamEvent → 伪 BetaRawMessageStreamEvent 流
//   （复用 claude.ts 现有解析/消费段，anthropic 路径零改动）
import type { AdapterRequest, ContentBlock, UnifiedStreamEvent, UnifiedTool } from './types'

// ---------------------------------------------------------------------------
// 3.1 toAdapterRequest
// ---------------------------------------------------------------------------

/** Anthropic MessageParam content block 的结构化子集（仅读取本模块关心的字段） */
interface AnthropicContentBlockLike {
  type: string
  text?: string
  id?: string
  name?: string
  input?: Record<string, unknown>
  tool_use_id?: string
  content?: unknown
  is_error?: boolean
  thinking?: string
  signature?: string
}

interface AnthropicMessageLike {
  role: string
  content: string | AnthropicContentBlockLike[]
}

interface AnthropicToolLike {
  name: string
  description?: string
  input_schema?: Record<string, unknown>
  deferLoading?: boolean
}

export interface ToAdapterRequestInput {
  model: string
  messages: AnthropicMessageLike[]
  system: string[]
  tools: AnthropicToolLike[]
  maxTokens: number
  temperature?: number
  toolChoice?: AdapterRequest['toolChoice']
  signal?: AbortSignal
}

function toTextContent(block: AnthropicContentBlockLike): ContentBlock {
  return { type: 'text', text: block.text ?? '' }
}

function toToolUseContent(block: AnthropicContentBlockLike): ContentBlock {
  return { type: 'tool_use', id: block.id ?? '', name: block.name ?? '', input: block.input ?? {} }
}

function toToolResultContent(block: AnthropicContentBlockLike): ContentBlock {
  // Anthropic tool_result.content 可以是 string 或 ContentBlockParam[]；递归剥离 cache_control
  const raw = block.content
  const content: ContentBlock[] =
    typeof raw === 'string'
      ? [{ type: 'text', text: raw }]
      : Array.isArray(raw)
        ? raw.map(b => sanitizeBlock(b as AnthropicContentBlockLike))
        : []
  return {
    type: 'tool_result',
    toolUseId: block.tool_use_id ?? '',
    content,
    ...(block.is_error ? { isError: true } : {}),
  }
}

function toThinkingContent(block: AnthropicContentBlockLike): ContentBlock {
  return {
    type: 'thinking',
    thinking: block.thinking ?? '',
    ...(block.signature ? { signature: block.signature } : {}),
  }
}

/** 剥离 cache_control 等 Anthropic 专属字段；递归处理 tool_result 内嵌 content */
function sanitizeBlock(block: AnthropicContentBlockLike): ContentBlock {
  switch (block.type) {
    case 'tool_use':
      return toToolUseContent(block)
    case 'tool_result':
      return toToolResultContent(block)
    case 'thinking':
      return toThinkingContent(block)
    case 'text':
    default:
      return toTextContent(block)
  }
}

/**
 * Anthropic 形状 params（claude.ts query() 作用域的 messagesForAPI/system/allTools 等）
 * → 协议 AdapterRequest（openai-adapter 输入）。
 * 剥离 cache_control / thinking 等 OpenAI 不支持字段。
 */
export function toAdapterRequest(input: ToAdapterRequestInput): AdapterRequest {
  const messages: AdapterRequest['messages'] = input.messages.map(message => {
    const role =
      message.role === 'assistant' || message.role === 'user' || message.role === 'system' ? message.role : 'user'
    const content: ContentBlock[] =
      typeof message.content === 'string'
        ? [{ type: 'text', text: message.content }]
        : message.content.map(block => sanitizeBlock(block))
    return { role, content }
  })

  const tools: UnifiedTool[] = input.tools.map(tool => ({
    name: tool.name,
    description: tool.description ?? '',
    inputSchema: tool.input_schema ?? {},
    ...(tool.deferLoading ? { deferLoading: true } : {}),
  }))

  return {
    model: input.model,
    messages,
    system: input.system,
    tools,
    maxTokens: input.maxTokens,
    ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
    ...(input.toolChoice ? { toolChoice: input.toolChoice } : {}),
    stream: true,
    ...(input.signal ? { signal: input.signal } : {}),
  }
}

// ---------------------------------------------------------------------------
// 3.2 unifiedToSdkStream
// ---------------------------------------------------------------------------

/**
 * 伪 BetaRawMessageStreamEvent —— 与 @anthropic-ai/sdk 原始流事件结构对齐，
 * 仅声明 claude.ts 解析/消费段实际读取的字段（claude.ts:1929-2172）。
 */
interface BetaMessageLike {
  id: string
  model: string
  type: 'message'
  role: 'assistant'
  content: []
  stop_reason: string | null
  stop_sequence: string | null
  usage: { input_tokens: number; output_tokens: number }
}

interface BetaTextContentBlock {
  type: 'text'
  text: string
  citations: null
}

interface BetaToolUseContentBlock {
  type: 'tool_use'
  id: string
  name: string
  input: ''
}

interface BetaTextDelta {
  type: 'text_delta'
  text: string
}

interface BetaInputJsonDelta {
  type: 'input_json_delta'
  partial_json: string
}

export type BetaRawMessageStreamEvent =
  | { type: 'message_start'; event: 'message_start'; message: BetaMessageLike }
  | {
      type: 'content_block_start'
      event: 'content_block_start'
      index: number
      content_block: BetaTextContentBlock | BetaToolUseContentBlock
    }
  | {
      type: 'content_block_delta'
      event: 'content_block_delta'
      index: number
      delta: BetaTextDelta | BetaInputJsonDelta
    }
  | { type: 'content_block_stop'; event: 'content_block_stop'; index: number }
  | {
      type: 'message_delta'
      event: 'message_delta'
      delta: { stop_reason: string | null; stop_sequence: string | null }
      usage: { input_tokens: number; output_tokens: number }
    }
  | { type: 'message_stop'; event: 'message_stop' }
  | { type: 'ping'; event: 'ping' }

/**
 * UnifiedStreamEvent → 伪 BetaRawMessageStreamEvent 流。
 *
 * 状态：nextIndex 单一计数器（W5：文本并入 index 0、工具块按序分配）+ idToIndex 映射（G2）。
 * - F2：空 arguments 的 tool_use_delta 跳过
 * - F3：message_start 携带完整 message 对象（claude.ts:1970/2172 依赖）
 * - F5：usage 重映射 input_tokens/output_tokens（缺 cache 字段安全无 NaN，updateUsage :2913-2938）
 * - F6：content_block_delta 前必有 content_block_start（缺失即抛错，非静默乱序）
 * - G1：流耗尽补发未关闭 content block 的 content_block_stop + 最终 message_stop
 * - error 事件 → 迭代器 throw（不能映射为事件）
 */
export async function* unifiedToSdkStream(
  events: AsyncIterable<UnifiedStreamEvent>,
): AsyncGenerator<BetaRawMessageStreamEvent> {
  let nextIndex = 0
  const idToIndex = new Map<string, number>()
  // G1: 已开启未关闭的 content block index（文本块 + 工具块），耗尽时按序补 stop
  const openBlocks = new Set<number>()
  let textBlockIndex: number | null = null

  for await (const event of events) {
    switch (event.type) {
      case 'message_start': {
        yield {
          type: 'message_start',
          event: 'message_start',
          message: {
            id: event.id,
            model: event.model,
            type: 'message',
            role: 'assistant',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        }
        break
      }

      case 'text': {
        if (textBlockIndex === null) {
          textBlockIndex = nextIndex++
          openBlocks.add(textBlockIndex)
          yield {
            type: 'content_block_start',
            event: 'content_block_start',
            index: textBlockIndex,
            content_block: { type: 'text', text: '', citations: null },
          }
        }
        yield {
          type: 'content_block_delta',
          event: 'content_block_delta',
          index: textBlockIndex,
          delta: { type: 'text_delta', text: event.delta },
        }
        break
      }

      case 'tool_use_start': {
        const index = nextIndex++
        idToIndex.set(event.id, index)
        openBlocks.add(index)
        yield {
          type: 'content_block_start',
          event: 'content_block_start',
          index,
          content_block: { type: 'tool_use', id: event.id, name: event.name, input: '' },
        }
        break
      }

      case 'tool_use_delta': {
        const index = idToIndex.get(event.id)
        if (index === undefined) {
          throw new Error(
            `unifiedToSdkStream: tool_use_delta 引用了未知 tool_use id "${event.id}"（缺少对应 content_block_start）`,
          )
        }
        const argumentsDelta = event.delta?.arguments
        // F2：空 arguments 不产出空 delta
        if (typeof argumentsDelta !== 'string' || argumentsDelta.length === 0) break
        yield {
          type: 'content_block_delta',
          event: 'content_block_delta',
          index,
          delta: { type: 'input_json_delta', partial_json: argumentsDelta },
        }
        break
      }

      case 'tool_use_stop': {
        const index = idToIndex.get(event.id)
        if (index === undefined) {
          throw new Error(
            `unifiedToSdkStream: tool_use_stop 引用了未知 tool_use id "${event.id}"（缺少对应 content_block_start）`,
          )
        }
        openBlocks.delete(index)
        yield { type: 'content_block_stop', event: 'content_block_stop', index }
        break
      }

      case 'message_delta': {
        yield {
          type: 'message_delta',
          event: 'message_delta',
          delta: { stop_reason: event.stopReason ?? null, stop_sequence: null },
          usage: {
            input_tokens: event.usage?.inputTokens ?? 0,
            output_tokens: event.usage?.outputTokens ?? 0,
          },
        }
        break
      }

      case 'error': {
        throw event.error
      }

      // 'thinking' 事件：openai 适配器不产生；如未来扩展请在此补充 content_block_start/delta 映射
      case 'thinking':
        break
    }
  }

  // G1：max_tokens 截断于工具调用中途等场景 —— 未关闭的 content block 补 content_block_stop
  const pendingIndexes = [...openBlocks].sort((a, b) => a - b)
  for (const index of pendingIndexes) {
    yield { type: 'content_block_stop', event: 'content_block_stop', index }
  }
  yield { type: 'message_stop', event: 'message_stop' }
}
