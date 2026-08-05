// MiniClaude/src/services/api/protocol/openai-adapter.ts
import OpenAI from 'openai'
import type { ProtocolAdapter, ProtocolFeature } from './adapter'
import type { AdapterRequest, ContentBlock, UnifiedResponse, UnifiedStreamEvent, Usage } from './types'

export interface OpenAIAdapterConfig {
  baseURL: string
  apiKey: string
  modelMapping?: Record<string, string>
  modelCapabilityOverrides?: Record<string, Partial<Record<ProtocolFeature, boolean>>>
  defaultModels?: { sonnet?: string; haiku?: string; opus?: string }
  /** 最后兜底默认模型（应对 modelMapping/defaultModels 均未配置的非 DeepSeek 供应商） */
  defaultModel?: string
  /** 流式 usage 上报开关（默认 true；旧版 vLLM / 部分网关 400 拒绝 stream_options 时设 false） */
  includeUsage?: boolean
  /** provider 级上下文窗口 / 最大输出（默认 128K / 4096；DeepSeek 64K / Qwen 32K 需显式配置） */
  contextWindow?: number
  maxOutputTokens?: number
  /** 透传 proxy/mTLS fetch 与自定义请求选项（H2） */
  fetch?: typeof fetch
  fetchOptions?: OpenAI.RequestOptions
}

function blockContentToString(blocks: ContentBlock[]): string {
  return blocks.map(b => (b.type === 'text' ? b.text : '')).join('')
}

/** ANTHROPIC_CUSTOM_HEADERS（curl 风格 "Name: Value" 每行一个）→ OpenAI SDK defaultHeaders */
function parseCustomHeaders(): Record<string, string> | undefined {
  const raw = process.env.ANTHROPIC_CUSTOM_HEADERS
  if (!raw) return undefined
  const headers: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const colonIdx = line.indexOf(':')
    if (colonIdx === -1) continue
    const name = line.slice(0, colonIdx).trim()
    const value = line.slice(colonIdx + 1).trim()
    if (name) headers[name] = value
  }
  return Object.keys(headers).length > 0 ? headers : undefined
}

interface ToolCallAcc {
  id: string
  name: string
  arguments: string
}

export class OpenAICompatibleAdapter implements ProtocolAdapter {
  readonly protocolType = 'openai-compatible' as const
  readonly providerName = 'OpenAI Compatible'

  constructor(private config: OpenAIAdapterConfig) {}

  /** F1：BetaToolChoice → OpenAI tool_choice 映射；'auto'/undefined 不传（默认行为） */
  private toOpenAIToolChoice(
    toolChoice: AdapterRequest['toolChoice'],
  ): OpenAI.Chat.ChatCompletionToolChoiceOption | undefined {
    if (!toolChoice || toolChoice.type === 'auto') return undefined
    if (toolChoice.type === 'any') return 'required'
    if (toolChoice.type === 'none') return 'none'
    if (toolChoice.type === 'tool') return { type: 'function', function: { name: toolChoice.name } }
    return undefined
  }

  supports(feature: ProtocolFeature, model?: string): boolean {
    // 1. per-model override
    if (model && this.config.modelCapabilityOverrides?.[model]?.[feature] !== undefined) {
      return this.config.modelCapabilityOverrides[model][feature]!
    }
    // 2. 全局 override
    if (this.config.modelCapabilityOverrides?.['*']?.[feature] !== undefined) {
      return this.config.modelCapabilityOverrides['*'][feature]!
    }
    // 3. 默认值
    // 注意：image_input 不在默认 true 中 — 统一 ContentBlock 类型尚没有 image block，
    // 即便声明支持，toOpenAIMessages 也会静默丢弃图片。避免能力误报。
    const defaultTrue: ProtocolFeature[] = ['streaming', 'parallel_tool_use', 'structured_output']
    return defaultTrue.includes(feature)
  }

  private mapModel(model: string): string {
    if (this.config.modelMapping?.[model]) {
      return this.config.modelMapping[model]
    }
    return model
  }

  private toOpenAIMessages(req: AdapterRequest): OpenAI.Chat.ChatCompletionMessageParam[] {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = []

    // system 消息：Anthropic 是顶层参数，OpenAI 是 messages 中的一条
    if (req.system.length > 0) {
      messages.push({
        role: 'system',
        content: req.system.join('\n'),
      })
    }

    for (const msg of req.messages) {
      switch (msg.role) {
        case 'user': {
          const content: OpenAI.Chat.ChatCompletionContentPart[] = []
          // text 与 tool_result 交替时，先 flush 已累积的 user content 为一条 user 消息，
          // 再为每个 tool_result 发独立 role:"tool" 消息 —— OpenAI 协议要求工具结果以
          // role:"tool" + tool_call_id 紧跟 assistant tool_calls 消息，否则严格端点 400
          // （"An assistant message with 'tool_calls' must be followed by tool messages"）。
          const flushUser = () => {
            if (content.length === 0) return
            messages.push({ role: 'user', content: [...content] })
            content.length = 0
          }
          for (const block of msg.content) {
            if (block.type === 'text') {
              content.push({ type: 'text', text: block.text })
            } else if (block.type === 'tool_result') {
              flushUser()
              // tool_result.content 是 ContentBlock[]，提取为纯文本传输（避免嵌套转义）。
              // OpenAI 无 is_error 字段，错误结果前缀标注便于模型理解。
              messages.push({
                role: 'tool',
                tool_call_id: block.toolUseId,
                content: `${block.isError ? '[tool error] ' : ''}${blockContentToString(block.content)}`,
              })
            }
          }
          flushUser()
          break
        }
        case 'assistant': {
          const assistantMsg: OpenAI.Chat.ChatCompletionAssistantMessageParam = {
            role: 'assistant',
            content: '',
          }
          const toolCalls: OpenAI.Chat.ChatCompletionMessageToolCall[] = []
          for (const block of msg.content) {
            if (block.type === 'text') {
              assistantMsg.content = (assistantMsg.content || '') + block.text
            } else if (block.type === 'tool_use') {
              toolCalls.push({
                id: block.id,
                type: 'function',
                function: {
                  name: block.name,
                  arguments: JSON.stringify(block.input),
                },
              })
            } else if (block.type === 'thinking') {
              // OpenAI 不支持 thinking，丢弃
            }
          }
          if (toolCalls.length > 0) {
            assistantMsg.tool_calls = toolCalls
          }
          messages.push(assistantMsg)
          break
        }
        case 'system': {
          messages.push({ role: 'system', content: blockContentToString(msg.content) })
          break
        }
      }
    }

    return messages
  }

  private toOpenAITool(tool: import('./types').UnifiedTool): OpenAI.Chat.ChatCompletionTool {
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema as Record<string, unknown>,
      },
    }
  }

  private toUnifiedEvents(
    chunk: OpenAI.Chat.Completions.ChatCompletionChunk,
    accumulators: Map<number, ToolCallAcc>,
  ): UnifiedStreamEvent[] {
    const events: UnifiedStreamEvent[] = []
    const delta = chunk.choices?.[0]?.delta

    if (!delta) return events

    // message_start（每个 stream 仅发射一次：-1 键作为"已发射"标记，
    // 否则逐 chunk 重复发射会重置 ccrClient 流式累积器/usage）
    if (chunk.id && chunk.model && !accumulators.has(-1)) {
      accumulators.set(-1, { id: chunk.id, name: '', arguments: '' })
      events.push({ type: 'message_start', id: chunk.id, model: chunk.model })
    }

    // text delta
    if (delta.content) {
      events.push({ type: 'text', delta: delta.content })
    }

    // tool_use
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const index = tc.index
        if (!accumulators.has(index)) {
          accumulators.set(index, {
            id: tc.id || `call_${index}`,
            name: tc.function?.name || '',
            arguments: '',
          })
          events.push({
            type: 'tool_use_start',
            id: tc.id || `call_${index}`,
            name: tc.function?.name || '',
            input: {},
          })
        }
        const acc = accumulators.get(index)!
        if (tc.function?.arguments) {
          acc.arguments += tc.function.arguments
        }
        if (tc.function?.name) {
          acc.name = tc.function.name
        }
        if (tc.id) {
          acc.id = tc.id
        }
        // F2：空 arguments 不产出空 delta（unifiedToSdkStream 也会显式跳过空 arguments）
        if (tc.function?.arguments) {
          events.push({
            type: 'tool_use_delta',
            id: acc.id,
            delta: { arguments: tc.function.arguments },
          })
        }
      }
    }

    // message_delta
    const choice = chunk.choices?.[0]
    if (choice?.finish_reason) {
      const stopReason =
        choice.finish_reason === 'stop'
          ? 'end_turn'
          : choice.finish_reason === 'tool_calls'
            ? 'tool_use'
            : choice.finish_reason === 'length'
              ? 'max_tokens'
              : null
      events.push({ type: 'message_delta', stopReason })
    }

    // tool_use_stop
    if (choice?.finish_reason === 'tool_calls') {
      for (const [index, acc] of accumulators) {
        // 跳过 -1 键（message_start 已发射标记，值不是 tool_use 累积器；
        // 不跳会产生 tool_use_stop(message_id) → unifiedToSdkStream 查不到 id 而抛错）
        if (index === -1) continue
        events.push({ type: 'tool_use_stop', id: acc.id })
      }
    }

    return events
  }

  async *sendStream(request: AdapterRequest): AsyncIterable<UnifiedStreamEvent> {
    const openai = new OpenAI({
      baseURL: this.config.baseURL,
      apiKey: this.config.apiKey,
      ...(this.config.fetch ? { fetch: this.config.fetch } : {}),
      ...(parseCustomHeaders() ? { defaultHeaders: parseCustomHeaders() } : {}),
    })

    const stream = await openai.chat.completions.create(
      {
        model: this.mapModel(request.model),
        messages: this.toOpenAIMessages(request),
        tools: request.tools.length > 0 ? request.tools.map(t => this.toOpenAITool(t)) : undefined,
        tool_choice: this.toOpenAIToolChoice(request.toolChoice),
        stream: true,
        stream_options:
          this.config.includeUsage === false ? undefined : { include_usage: true }, // F7：usage 只在末尾 chunk 附带（旧 vLLM 等端点 400 时可关）
        max_tokens: request.maxTokens,
        temperature: request.temperature,
      },
      // 透传 AbortSignal（signal 属于 RequestOptions，不是 body 字段）
      {
        ...(this.config.fetchOptions ?? {}),
        signal: request.signal,
      },
    )

    const accumulators = new Map<number, ToolCallAcc>()
    // OpenAI 流式 usage 只在最后一个 chunk 附带：部分端点与 finish_reason 同 chunk，
    // 严格 OpenAI 协议则是流末独立 chunk（choices: []，不产生任何事件）。
    // 独立暂存 usage 与最后 stopReason，流结束时若未随 message_delta 发出则补发。
    let lastUsage: Usage | undefined
    let lastStopReason: string | undefined
    let usageEmitted = false

    for await (const chunk of stream) {
      if (chunk.usage) {
        lastUsage = {
          inputTokens: chunk.usage.prompt_tokens || 0,
          outputTokens: chunk.usage.completion_tokens || 0,
        }
      }
      const events = this.toUnifiedEvents(chunk, accumulators)
      for (const event of events) {
        if (event.type === 'message_delta') {
          lastStopReason = event.stopReason
          if (lastUsage) {
            usageEmitted = true
            yield { type: 'message_delta', stopReason: event.stopReason, usage: lastUsage }
          } else {
            yield event
          }
        } else {
          yield event
        }
      }
    }
    // 严格 OpenAI 协议：usage-only chunk（choices: []）不产生事件，在此补发。
    // 必须携带最后已知 stopReason——claude.ts / SDK 对 message_delta 的
    // stop_reason 是直接赋值，缺失或 null 会覆盖已发出的值。
    if (lastUsage && !usageEmitted) {
      yield { type: 'message_delta', stopReason: lastStopReason, usage: lastUsage }
    }
  }

  async sendNonStreaming(request: AdapterRequest): Promise<UnifiedResponse> {
    const openai = new OpenAI({
      baseURL: this.config.baseURL,
      apiKey: this.config.apiKey,
      ...(this.config.fetch ? { fetch: this.config.fetch } : {}),
      ...(parseCustomHeaders() ? { defaultHeaders: parseCustomHeaders() } : {}),
    })

    const response = await openai.chat.completions.create(
      {
        model: this.mapModel(request.model),
        messages: this.toOpenAIMessages(request),
        tools: request.tools.length > 0 ? request.tools.map(t => this.toOpenAITool(t)) : undefined,
        stream: false,
        max_tokens: request.maxTokens,
        temperature: request.temperature,
      },
      {
        ...(this.config.fetchOptions ?? {}),
        signal: request.signal,
      },
    )

    const choice = response.choices[0]
    const toolCalls = choice.message.tool_calls ?? []
    const content: ContentBlock[] = []
    if (choice.message.content) {
      content.push({ type: 'text', text: choice.message.content })
    }
    // 非流式 tool_calls → tool_use content block（此前被静默丢弃，
    // 会导致非流式兑底请求的纯工具响应内容为空）
    for (const tc of toolCalls) {
      // ChatCompletionMessageToolCall 是联合类型（function/custom 变体），窄化到 function 变体
      if (tc.type !== 'function') continue
      const fn = tc.function
      let input: Record<string, unknown> = {}
      try {
        input = fn.arguments
          ? (JSON.parse(fn.arguments) as Record<string, unknown>)
          : {}
      } catch {
        input = { raw: fn.arguments }
      }
      content.push({ type: 'tool_use', id: tc.id, name: fn.name, input })
    }
    return {
      id: response.id,
      model: response.model,
      stopReason:
        toolCalls.length > 0
          ? 'tool_use'
          : choice.finish_reason === 'stop'
            ? 'end_turn'
            : choice.finish_reason === 'length'
              ? 'max_tokens'
              : null,
      usage: {
        inputTokens: response.usage?.prompt_tokens || 0,
        outputTokens: response.usage?.completion_tokens || 0,
      },
      message: {
        role: 'assistant',
        content,
      },
    }
  }

  getDefaultModel(tier: 'sonnet' | 'haiku' | 'opus'): string {
    if (this.config.defaultModels?.[tier]) return this.config.defaultModels[tier]!
    if (this.config.modelMapping) {
      // 键用当前 canonical 名（firstPartyNameToCanonical 输出，src/utils/model/configs.ts）
      const claudeName =
        tier === 'sonnet'
          ? 'claude-sonnet-4-6'
          : tier === 'haiku'
            ? 'claude-haiku-4-5'
            : 'claude-opus-4-6'
      if (this.config.modelMapping[claudeName]) return this.config.modelMapping[claudeName]
    }
    // 供应商硬编码默认值仅作为最后兜底。优先使用 config.defaultModel，
    // 避免非 DeepSeek 供应商（vLLM / Groq / Moonshot 等）拿到错误模型。
    return this.config.defaultModel ?? 'deepseek-chat'
  }

  getDefaultCapabilities(): { contextWindow: number; maxOutputTokens: number } {
    return {
      contextWindow: this.config.contextWindow ?? 128000,
      maxOutputTokens: this.config.maxOutputTokens ?? 4096,
    }
  }
}
