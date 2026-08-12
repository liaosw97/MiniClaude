import { describe, it, expect } from 'vitest'
import { adaptTraceRecords, recordToEntry, isTraceRecord, isBroadcastRecord } from '../../../../src/services/trace/viewer/src/viewer/data/adapt.js'

describe('adaptTraceRecords（#21 TraceRecord → TraceEntry）', () => {
  it('应将 request+response 按 turn 配对为单一条目', () => {
    const records = [
      {
        type: 'request',
        timestamp: '2026-08-01T00:00:01Z',
        data: {
          turn: 1,
          method: 'POST',
          path: '/v1/messages',
          body: { model: 'claude-3-opus', messages: [{ role: 'user', content: 'hi' }] },
        },
      },
      {
        type: 'response',
        timestamp: '2026-08-01T00:00:02Z',
        data: {
          turn: 1,
          status: 200,
          body: { model: 'claude-3-opus', content: [{ type: 'text', text: 'hello' }], usage: { input_tokens: 10, output_tokens: 5 } },
          normalized_usage: { input_tokens: 10, output_tokens: 5 },
        },
      },
    ]

    const entries = adaptTraceRecords(records as any)
    expect(entries).toHaveLength(1)

    const entry = entries[0]
    expect(entry.turn).toBe('1')
    expect(entry.request.method).toBe('POST')
    expect(entry.request.path).toBe('/v1/messages')
    expect((entry.request.body as any).model).toBe('claude-3-opus')
    expect(entry.response.status).toBe(200)
    expect((entry.response.body as any).content[0].text).toBe('hello')
    expect((entry.response.usage as any).input_tokens).toBe(10)
  })

  it('request_id 使用稳定公式 hist-<turn>-<ts>，保证去重不误折叠', () => {
    const records = [
      { type: 'request', timestamp: 't1', data: { turn: 1, method: 'POST', path: '/a' } },
      { type: 'response', timestamp: 't2', data: { turn: 1, status: 200 } },
      { type: 'request', timestamp: 't3', data: { turn: 2, method: 'POST', path: '/b' } },
      { type: 'response', timestamp: 't4', data: { turn: 2, status: 200 } },
    ]
    const entries = adaptTraceRecords(records as any)
    expect(entries).toHaveLength(2)
    expect(entries[0].request_id).toMatch(/^hist-1-/)
    expect(entries[1].request_id).toMatch(/^hist-2-/)
    expect(entries[0].request_id).not.toBe(entries[1].request_id)
  })

  it('广播格式记录应原样透传（幂等）', () => {
    const broadcast = {
      request_id: 'req-abc',
      turn: '3',
      timestamp: '2026-08-01T00:00:00Z',
      duration_ms: 1500,
      request: { method: 'POST', path: '/v1/messages', body: { model: 'm' } },
      response: { status: 200, body: { ok: true } },
      transport: 'fetch',
    }
    const entries = adaptTraceRecords([broadcast])
    expect(entries).toHaveLength(1)
    expect(entries[0].request_id).toBe('req-abc')
    expect(entries[0].request.path).toBe('/v1/messages')
    expect(entries[0].response.status).toBe(200)
  })

  it('无 turn 的独立记录降级为单侧条目', () => {
    const entries = adaptTraceRecords([
      { type: 'response', timestamp: 't', data: { status: 200, body: { model: 'x' } } },
    ] as any)
    expect(entries).toHaveLength(1)
    expect(entries[0].response.status).toBe(200)
  })

  it('混合输入：广播 + TraceRecord 一并适配', () => {
    const mixed = [
      { request_id: 'live-1', request: { method: 'POST', path: '/p' }, response: { status: 200 } },
      { type: 'request', timestamp: 't1', data: { turn: 9, method: 'GET', path: '/q' } },
      { type: 'response', timestamp: 't2', data: { turn: 9, status: 404 } },
    ] as any
    const entries = adaptTraceRecords(mixed)
    expect(entries).toHaveLength(2)
    expect(entries.some(e => e.request_id === 'live-1')).toBe(true)
    expect(entries.some(e => e.request.path === '/q' && e.response.status === 404)).toBe(true)
  })

  it('非数组输入返回空数组', () => {
    expect(adaptTraceRecords(undefined as any)).toEqual([])
    expect(adaptTraceRecords(null as any)).toEqual([])
    expect(adaptTraceRecords('x' as any)).toEqual([])
  })
})

describe('recordToEntry', () => {
  it('无效输入返回 null', () => {
    expect(recordToEntry(null)).toBeNull()
    expect(recordToEntry('x')).toBeNull()
    expect(recordToEntry({ foo: 1 })).toBeNull()
  })
})

describe('格式识别', () => {
  it('isTraceRecord / isBroadcastRecord', () => {
    expect(isTraceRecord({ type: 'request', timestamp: 't', data: {} })).toBe(true)
    expect(isTraceRecord({ request_id: 'x', request: {} })).toBe(false)
    expect(isBroadcastRecord({ request_id: 'x', request: {} })).toBe(true)
    expect(isBroadcastRecord({ type: 'request', data: {} })).toBe(false)
  })
})
