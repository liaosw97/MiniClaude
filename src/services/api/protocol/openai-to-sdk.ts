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
  // A2：Anthropic image source（base64: {type:'base64',media_type,data}；url: {type:'url',url}）
  source?: { type?: 'base64' | 'url'; media_type?: string; data?: string; url?: string }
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
  /** A1：body.thinking（enabled 带 budget_tokens / adaptive 无 budget） */
  thinking?: AdapterRequest['thinking']
  /** A1：body.output_config.effort（Claude 等级 low/medium/high/max） */
  effort?: string
  /** A3：body.output_config.format（JSON schema 字符串） */
  outputFormat?: string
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
    case 'image': {
      // A2：Anthropic image block → ImageContent（无损形状转换；
      // 是否转 image_url 由 openai-adapter 按 imageInput 门控决定）
      const src = block.source
      if (!src || typeof src !== 'object') {
        return { type: 'image', source: { type: 'base64' } }
      }
      if (src.type === 'url') {
        return {
          type: 'image',
          source: {
            type: 'url',
            ...(typeof src.url === 'string' ? { data: src.url } : {}),
          },
        }
      }
      return {
        type: 'image',
        source: {
          type: 'base64',
          ...(typeof src.media_type === 'string' ? { media_type: src.media_type } : {}),
          ...(typeof src.data === 'string' ? { data: src.data } : {}),
        },
      }
    }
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
    ...(input.thinking ? { thinking: input.thinking } : {}),
    ...(input.effort ? { effort: input.effort } : {}),
    ...(input.outputFormat ? { outputFormat: input.outputFormat } : {}),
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
  usage: {
    input_tokens: number
    output_tokens: number
    cache_read_input_tokens?: number
    cache_creation_input_tokens?: number
  }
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

/** A1：thinking 块（SDK 官方类型本就含 thinking 块，见方案 §十） */
interface BetaThinkingContentBlock {
  type: 'thinking'
  thinking: string
  signature: string | null
}

interface BetaTextDelta {
  type: 'text_delta'
  text: string
}

interface BetaInputJsonDelta {
  type: 'input_json_delta'
  partial_json: string
}

/** A1：thinking delta（claude.ts content_block_delta 分支处理 thinking_delta） */
interface BetaThinkingDelta {
  type: 'thinking_delta'
  thinking: string
}

export type BetaRawMessageStreamEvent =
  | { type: 'message_start'; event: 'message_start'; message: BetaMessageLike }
  | {
      type: 'content_block_start'
      event: 'content_block_start'
      index: number
      content_block: BetaTextContentBlock | BetaToolUseContentBlock | BetaThinkingContentBlock
    }
  | {
      type: 'content_block_delta'
      event: 'content_block_delta'
      index: number
      delta: BetaTextDelta | BetaInputJsonDelta | BetaThinkingDelta
    }
  | { type: 'content_block_stop'; event: 'content_block_stop'; index: number }
  | {
      type: 'message_delta'
      event: 'message_delta'
      delta: { stop_reason: string | null; stop_sequence: string | null }
      // A5：usage 可选——OpenAI 端点未返回 usage（include_usage 关闭/旧 vLLM）时
      // 省略该字段，claude.ts updateUsage(usage, undefined) 保留旧值而非覆盖为 0
      usage?: {
        input_tokens: number
        output_tokens: number
        cache_read_input_tokens?: number
        cache_creation_input_tokens?: number
      }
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
  // G1: 已开启未关闭的 content block index（文本块 + 工具块 + thinking 块），耗尽时按序补 stop
  const openBlocks = new Set<number>()
  let textBlockIndex: number | null = null
  // A1：thinking 块独立索引（经 nextIndex++ 递增，与 text 块顺序天然正确）；
  // 首个非 thinking 事件到达时先关闭 thinking 块——保证 claude.ts 按 stop 顺序
  // yield thinking 消息先于 text/tool_use 消息（:1902-1927）。
  let thinkingBlockIndex: number | null = null

  for await (const event of events) {
    // A1：首个非 thinking 事件 → 先关闭 thinking 块（再处理该事件）
    if (event.type !== 'thinking' && thinkingBlockIndex !== null) {
      openBlocks.delete(thinkingBlockIndex)
      yield { type: 'content_block_stop', event: 'content_block_stop', index: thinkingBlockIndex }
      thinkingBlockIndex = null
    }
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

      // A1：thinking 事件（openai delta.reasoning_content）→ thinking 块
      case 'thinking': {
        if (thinkingBlockIndex === null) {
          thinkingBlockIndex = nextIndex++
          openBlocks.add(thinkingBlockIndex)
          yield {
            type: 'content_block_start',
            event: 'content_block_start',
            index: thinkingBlockIndex,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          }
        }
        yield {
          type: 'content_block_delta',
          event: 'content_block_delta',
          index: thinkingBlockIndex,
          delta: { type: 'thinking_delta', thinking: event.delta },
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
        // A4：补 cache 字段映射（cache_read_input_tokens / cache_creation_input_tokens，
        // claude.ts updateUsage :2561-2579 对 0/null 不覆盖，NaN 防护天然成立）
        // A5：usage 缺失（include_usage 关闭 / 旧 vLLM 不返回 usage chunk）时省略
        // usage 字段而非兜底 {0,0}——updateUsage 对 undefined 保留旧值，避免
        // output_tokens 被 0 覆盖 / input 无法保留（兜底 0 会被 updateUsage 的
        // `??` 分支清空真实输出统计）。
        const u = event.usage
        yield {
          type: 'message_delta',
          event: 'message_delta',
          delta: { stop_reason: event.stopReason ?? null, stop_sequence: null },
          ...(u
            ? {
                usage: {
                  input_tokens: u.inputTokens ?? 0,
                  output_tokens: u.outputTokens ?? 0,
                  ...(u.cacheReadTokens !== undefined
                    ? { cache_read_input_tokens: u.cacheReadTokens }
                    : {}),
                  ...(u.cacheCreationTokens !== undefined
                    ? { cache_creation_input_tokens: u.cacheCreationTokens }
                    : {}),
                },
              }
            : {}),
        }
        break
      }

      case 'error': {
        throw event.error
      }
    }
  }

  // G1：max_tokens 截断于工具调用中途等场景 —— 未关闭的 content block 补 content_block_stop
  const pendingIndexes = [...openBlocks].sort((a, b) => a - b)
  for (const index of pendingIndexes) {
    yield { type: 'content_block_stop', event: 'content_block_stop', index }
  }
  yield { type: 'message_stop', event: 'message_stop' }
}
