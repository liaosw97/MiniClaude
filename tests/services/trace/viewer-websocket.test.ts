// tests/services/trace/viewer-websocket.test.ts
import { describe, it, expect } from 'vitest'
import { aggregateWSEvents } from '../../../src/services/trace/viewer/src/viewer/data/websocket'

function ev(type: string, data: Record<string, unknown> = {}): Record<string, unknown> {
  return { type, ...data }
}

describe('aggregateWSEvents（viewer WebSocket 事件聚合）', () => {
  it('空事件流返回 null', () => {
    expect(aggregateWSEvents([])).toBeNull()
  })

  it('message_start 建立响应骨架（id/model/role/usage）', () => {
    const r = aggregateWSEvents([
      ev('message_start', {
        message: { id: 'm-1', model: 'claude-3', role: 'assistant', usage: { input_tokens: 7 } },
      }),
    ])
    expect(r).toMatchObject({
      id: 'm-1',
      model: 'claude-3',
      role: 'assistant',
      content: [],
      usage: { input_tokens: 7 },
    })
  })

  it('content_block_start + text_delta 累积为文本块', () => {
    const r = aggregateWSEvents([
      ev('message_start', { message: { id: 'm-1', model: 'x', role: 'assistant' } }),
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }),
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: 'Hello' } }),
      ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text: ' World' } }),
      ev('content_block_stop', { index: 0 }),
    ])
    expect(r!.content[0]).toMatchObject({ type: 'text', text: 'Hello World' })
  })

  it('input_json_delta 累积 partial_json 并解析为工具输入', () => {
    const r = aggregateWSEvents([
      ev('message_start', { message: { id: 'm-1', model: 'x', role: 'assistant' } }),
      ev('content_block_start', { index: 0, content_block: { type: 'tool_use', input: {} } }),
      ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: '{"a"' } }),
      ev('content_block_delta', { index: 0, delta: { type: 'input_json_delta', partial_json: ':1}' } }),
      ev('content_block_stop', { index: 0 }),
    ])
    const block = r!.content[0] as Record<string, unknown>
    expect(block.input).toEqual({ a: 1 })
    // 临时 _partialJson 字段应在 stop 时清理
    expect('_partialJson' in block).toBe(false)
  })

  it('message_delta 更新 stop_reason 与 output_tokens', () => {
    const r = aggregateWSEvents([
      ev('message_start', { message: { id: 'm-1', model: 'x', role: 'assistant', usage: { input_tokens: 1 } } }),
      ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }),
    ])
    expect(r!.stop_reason).toBe('end_turn')
    expect(r!.usage.output_tokens).toBe(9)
  })
})
