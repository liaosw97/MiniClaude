import { describe, it, expect } from 'vitest'
import type { UnifiedStreamEvent, UnifiedMessage, AdapterRequest, UnifiedResponse, ContentBlock } from 'src/services/api/protocol/types'

describe('UnifiedStreamEvent', () => {
  it('should accept all 8 event types', () => {
    const events: UnifiedStreamEvent[] = [
      { type: 'text', delta: 'Hello' },
      { type: 'tool_use_start', id: 'call_1', name: 'test', input: {} },
      { type: 'tool_use_delta', id: 'call_1', delta: { arguments: '{}' } },
      { type: 'tool_use_stop', id: 'call_1' },
      { type: 'thinking', delta: '...', signature: 'sig' },
      { type: 'message_start', id: 'msg_1', model: 'claude-3' },
      { type: 'message_delta', stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 20 } },
      { type: 'error', error: new Error('test'), requestId: 'req_1' },
    ]
    expect(events).toHaveLength(8)
  })

  it('should validate AdapterRequest structure', () => {
    const req: AdapterRequest = {
      messages: [],
      system: [],
      tools: [],
      model: 'test',
      maxTokens: 100,
      stream: true,
    }
    expect(req.model).toBe('test')
  })

  it('should validate UnifiedResponse structure', () => {
    const res: UnifiedResponse = {
      id: 'msg_1',
      model: 'claude-3',
      stopReason: 'end_turn',
      usage: { inputTokens: 10, outputTokens: 20 },
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'Hello' }],
      },
    }
    expect(res.id).toBe('msg_1')
    expect(res.usage.inputTokens).toBe(10)
  })

  it('should support ContentBlock union types', () => {
    const blocks: ContentBlock[] = [
      { type: 'text', text: 'hello' },
      { type: 'tool_use', id: 'call_1', name: 'test', input: {} },
      { type: 'tool_result', toolUseId: 'call_1', content: [] },
      { type: 'thinking', thinking: '...', signature: 'sig' },
    ]
    expect(blocks).toHaveLength(4)
  })
})