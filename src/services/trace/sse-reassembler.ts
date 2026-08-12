// src/services/trace/sse-reassembler.ts

interface SSEEvent {
  event?: string
  data: string
  timestamp: number
}

export interface ReassembledResponse {
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>
  choices?: any[]
  candidates?: any[]
  usage?: any
  model?: string
  stop_reason?: string
  [key: string]: unknown
}

export class SSEReassembler {
  private buffer: string = ''
  private currentEvent: string = ''
  private result: ReassembledResponse = {}
  private events: SSEEvent[] = []
  private storeEvents: boolean
  private protocol: 'anthropic' | 'openai' | 'gemini' | 'unknown' = 'unknown'
  private completed: boolean = false
  /** #11: 复用 TextDecoder，多字节字符跨 chunk 分片时避免 U+FFFD 替换符 */
  private decoder = new TextDecoder()

  constructor(storeEvents: boolean = false) {
    this.storeEvents = storeEvents
  }

  feedLine(line: string): void {
    if (line === '') {
      this.currentEvent = ''
      return
    }

    if (line.startsWith('event: ')) {
      this.currentEvent = line.slice(7).trim()
      return
    }

    if (line.startsWith('data: ')) {
      const data = line.slice(6).trim()
      if (this.storeEvents) {
        this.events.push({ event: this.currentEvent, data, timestamp: Date.now() })
      }

      if (data === '[DONE]') {
        this.completed = true
        return
      }

      try {
        const parsed = JSON.parse(data)

        // Anthropic 协议
        if (parsed.type === 'message_start') {
          this.protocol = 'anthropic'
          this.result = { ...parsed.message }
          return
        }
        if (parsed.type === 'content_block_start') {
          if (this.protocol === 'anthropic' && parsed.content_block) {
            if (!this.result.content) this.result.content = []
            this.result.content.push(parsed.content_block)
          }
          return
        }
        if (parsed.type === 'content_block_delta') {
          if (this.protocol === 'anthropic' && parsed.delta) {
            const block = this.result.content?.[parsed.index]
            if (!block) return
            if (parsed.delta.type === 'text_delta') {
              block.text = (block.text || '') + parsed.delta.text
            } else if (parsed.delta.type === 'input_json_delta') {
              // tool_use 的 JSON 参数增量拼接
              if (!block.input) block.input = ''
              block.input += parsed.delta.partial_json
            }
          }
          return
        }
        if (parsed.type === 'message_delta') {
          if (this.protocol === 'anthropic') {
            if (parsed.delta?.stop_reason) this.result.stop_reason = parsed.delta.stop_reason
            if (parsed.usage) this.result.usage = parsed.usage
          }
          return
        }
        if (parsed.type === 'message_stop') {
          this.completed = true
          return
        }

        // OpenAI 协议
        if (parsed.choices && Array.isArray(parsed.choices)) {
          this.protocol = 'openai'
          if (!this.result.choices) this.result.choices = []
          for (const choice of parsed.choices) {
            if (!this.result.choices[choice.index]) {
              this.result.choices[choice.index] = { message: { content: '', role: 'assistant' } }
            }
            const msg = this.result.choices[choice.index].message
            if (choice.delta?.content) {
              msg.content = (msg.content || '') + choice.delta.content
            }
            // #13: 流式 tool_calls 增量拼接（参数 JSON 分片累加）
            if (choice.delta?.tool_calls) {
              if (!msg.tool_calls) msg.tool_calls = []
              for (const tc of choice.delta.tool_calls) {
                const tcIdx = tc.index ?? msg.tool_calls.length
                if (!msg.tool_calls[tcIdx]) {
                  msg.tool_calls[tcIdx] = {
                    id: tc.id ?? '',
                    type: tc.type ?? 'function',
                    function: { name: '', arguments: '' },
                  }
                }
                if (tc.id) msg.tool_calls[tcIdx].id = tc.id
                if (tc.function?.name) msg.tool_calls[tcIdx].function.name += tc.function.name
                if (tc.function?.arguments) msg.tool_calls[tcIdx].function.arguments += tc.function.arguments
              }
            }
            if (choice.finish_reason) {
              this.result.choices[choice.index].finish_reason = choice.finish_reason
            }
          }
          if (parsed.usage) this.result.usage = parsed.usage
          return
        }

        // Gemini 协议
        if (parsed.candidates && Array.isArray(parsed.candidates)) {
          this.protocol = 'gemini'
          // #12: 逐 chunk 累加而不是整体覆盖（顶层 spread 会丢掉前序文本）
          if (!this.result.candidates) this.result.candidates = []
          for (const candidate of parsed.candidates) {
            const idx = candidate.index ?? 0
            if (!this.result.candidates[idx]) {
              this.result.candidates[idx] = { ...candidate, content: { parts: [] } }
            }
            const target = this.result.candidates[idx]
            if (!target.content) target.content = { parts: [] }
            const parts: any[] = candidate.content?.parts ?? []
            for (const part of parts) {
              const last = target.content.parts[target.content.parts.length - 1]
              if (typeof part.text === 'string') {
                if (last && typeof last.text === 'string') {
                  last.text += part.text
                } else {
                  target.content.parts.push({ ...part })
                }
              } else {
                target.content.parts.push({ ...part })
              }
            }
            if (candidate.finishReason) target.finishReason = candidate.finishReason
            if (candidate.finish_reason) target.finish_reason = candidate.finish_reason
          }
          // 顶层累计字段（usageMetadata 取末 chunk 的累计值）
          for (const k of ['usageMetadata', 'modelVersion']) {
            if (parsed[k] !== undefined) this.result[k] = parsed[k]
          }
          return
        }

        // 未知协议
        if (this.protocol === 'unknown') {
          console.warn(`[trace] Unknown SSE protocol, falling back to raw text mode: ${data.substring(0, 80)}`)
          this.result = { ...this.result, raw: [...((this.result.raw as any[]) || []), parsed] }
        }
      } catch {
        // 非 JSON 数据，忽略
      }
    }
  }

  feedBytes(chunk: Uint8Array): void {
    // #11: decode 使用 stream:true 复用实例，跨 chunk 的多字节字符不被破坏
    const text = this.decoder.decode(chunk, { stream: true })
    this.buffer += text
    const lines = this.buffer.split('\n')
    this.buffer = lines.pop() || ''
    for (const line of lines) {
      this.feedLine(line)
    }
  }

  reconstruct(): ReassembledResponse | null {
    return Object.keys(this.result).length > 0 ? this.result : null
  }

  getEvents(): SSEEvent[] {
    return this.events
  }

  isCompleted(): boolean {
    return this.completed
  }
}