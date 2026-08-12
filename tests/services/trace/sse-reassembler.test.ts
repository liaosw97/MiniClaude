import { describe, it, expect, vi } from 'vitest'
import { SSEReassembler } from '../../../src/services/trace/sse-reassembler.js'

describe('SSE reassembler', () => {
  it('should reassemble Anthropic SSE stream', () => {
    const reassembler = new SSEReassembler()
    reassembler.feedLine('event: message_start')
    reassembler.feedLine('data: {"type":"message_start","message":{"id":"msg1","content":[],"model":"claude-3","role":"assistant","stop_reason":null,"usage":{"input_tokens":10}}}')
    reassembler.feedLine('')
    reassembler.feedLine('event: content_block_start')
    reassembler.feedLine('data: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":"Hello"}}')
    reassembler.feedLine('')
    reassembler.feedLine('event: content_block_delta')
    reassembler.feedLine('data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":" world"}}')
    reassembler.feedLine('')
    reassembler.feedLine('event: message_delta')
    reassembler.feedLine('data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"input_tokens":10,"output_tokens":5}}')
    reassembler.feedLine('')
    reassembler.feedLine('event: message_stop')
    reassembler.feedLine('data: {"type":"message_stop"}')
    reassembler.feedLine('')

    const result = reassembler.reconstruct()
    expect(result).not.toBeNull()
    expect(result!.content).toHaveLength(1)
    expect(result!.content[0].text).toBe('Hello world')
    expect(result!.usage?.output_tokens).toBe(5)
  })

  it('should reassemble OpenAI SSE stream', () => {
    const reassembler = new SSEReassembler()
    reassembler.feedLine('data: {"choices":[{"delta":{"role":"assistant"},"index":0}]}')
    reassembler.feedLine('')
    reassembler.feedLine('data: {"choices":[{"delta":{"content":"Hello"},"index":0}]}')
    reassembler.feedLine('')
    reassembler.feedLine('data: {"choices":[{"delta":{"content":" world"},"index":0}]}')
    reassembler.feedLine('')
    reassembler.feedLine('data: {"choices":[{"delta":{},"finish_reason":"stop","index":0}],"usage":{"prompt_tokens":10,"completion_tokens":5}}')
    reassembler.feedLine('')
    reassembler.feedLine('data: [DONE]')
    reassembler.feedLine('')

    const result = reassembler.reconstruct()
    expect(result).not.toBeNull()
    expect(result!.choices[0].message.content).toBe('Hello world')
    expect(result!.usage?.completion_tokens).toBe(5)
  })

  it('should reassemble Gemini SSE stream', () => {
    const reassembler = new SSEReassembler()
    reassembler.feedLine('data: {"candidates":[{"content":{"parts":[{"text":"Hello"}]},"index":0}]}')
    reassembler.feedLine('')
    reassembler.feedLine('data: {"candidates":[{"content":{"parts":[{"text":" world"}]},"index":0}]}')
    reassembler.feedLine('')

    const result = reassembler.reconstruct()
    expect(result).not.toBeNull()
    expect(result!.candidates).toHaveLength(1)
    // #12: Gemini 流式文本累加（此前整体覆盖，只剩末 chunk）
    expect(result!.candidates[0].content.parts[0].text).toBe('Hello world')
  })

  it('should handle unknown protocol gracefully with warning log', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const reassembler = new SSEReassembler()
    reassembler.feedLine('data: {"unknown":"format"}')
    const result = reassembler.reconstruct()
    expect(result).not.toBeNull()
    expect(warnSpy).toHaveBeenCalledWith(
      '[trace] Unknown SSE protocol, falling back to raw text mode: {"unknown":"format"}',
    )
    warnSpy.mockRestore()
  })

  it('should support storeEvents mode', () => {
    const reassembler = new SSEReassembler(true)
    reassembler.feedLine('data: {"test":"data"}')
    reassembler.feedLine('')
    expect(reassembler.getEvents()).toHaveLength(1)
  })

  it('should NOT store events in default mode', () => {
    const reassembler = new SSEReassembler(false)
    reassembler.feedLine('data: {"test":"data"}')
    reassembler.feedLine('')
    expect(reassembler.getEvents()).toHaveLength(0)
  })

  it('should return partial result when stream is in progress', () => {
    const reassembler = new SSEReassembler()
    reassembler.feedLine('data: {"candidates":[{"content":{"parts":[{"text":"Hello"}]},"index":0}]}')
    reassembler.feedLine('')
    // 流未结束，调用 reconstruct 应返回已有部分
    const partial = reassembler.reconstruct()
    expect(partial).not.toBeNull()
    expect(partial!.candidates).toHaveLength(1)
    expect(partial!.candidates[0].content.parts[0].text).toBe('Hello')
  })

  it('should auto-complete on message_stop', () => {
    const reassembler = new SSEReassembler()
    reassembler.feedLine('event: message_stop')
    reassembler.feedLine('data: {"type":"message_stop"}')
    reassembler.feedLine('')
    expect(reassembler.isCompleted()).toBe(true)
  })

  it('should auto-complete on [DONE]', () => {
    const reassembler = new SSEReassembler()
    reassembler.feedLine('data: [DONE]')
    reassembler.feedLine('')
    expect(reassembler.isCompleted()).toBe(true)
  })

  it('should not accumulate raw events when storeEvents is false', () => {
    // O(1) 内存验证：storeEvents=false 时 events 数组应始终为空
    const reassembler = new SSEReassembler(false)
    for (let i = 0; i < 10000; i++) {
      reassembler.feedLine('event: ping')
      reassembler.feedLine('data: {"seq":' + i + '}')
      reassembler.feedLine('')
    }
    // events 数组不应累积任何数据
    expect(reassembler.getEvents()).toHaveLength(0)
  })

  it('#11: 多字节字符跨 chunk 分片不应产生替换符', () => {
    const reassembler = new SSEReassembler()
    const encoder = new TextEncoder()

    const events = [
      { type: 'message_start', message: { id: 'msg1', content: [], model: 'claude-3', role: 'assistant' } },
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '你好世界' } },
    ]
    const payload = events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('')

    // 逐字节喂入（保证切断所有多字节字符边界，验证 TextDecoder stream:true）
    const bytes = encoder.encode(payload)
    for (let i = 0; i < bytes.length; i++) {
      reassembler.feedBytes(bytes.slice(i, i + 1))
    }

    const result = reassembler.reconstruct()
    expect(result).not.toBeNull()
    expect(result!.content[0].text).toBe('你好世界')
  })

  it('#13: OpenAI 流式 tool_calls 增量拼接', () => {
    const reassembler = new SSEReassembler()
    reassembler.feedLine(`data: ${JSON.stringify({
      choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'bash', arguments: '{"cmd":"ls' } }] } }],
    })}\n\n`)
    reassembler.feedLine(`data: ${JSON.stringify({
      choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: ' -la"}' } }] } }],
    })}\n\n`)
    reassembler.feedLine('data: [DONE]\n\n')

    const result = reassembler.reconstruct()
    expect(result).not.toBeNull()
    const toolCall = result!.choices[0].message.tool_calls[0]
    expect(toolCall.id).toBe('call_1')
    expect(toolCall.function.name).toBe('bash')
    expect(toolCall.function.arguments).toBe('{"cmd":"ls -la"}')
  })
})