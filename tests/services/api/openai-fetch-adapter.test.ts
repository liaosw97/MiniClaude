import { afterEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { OpenAICompatibleAdapter } from 'src/services/api/protocol/openai-adapter'
import { createOpenAIFetchAdapter } from 'src/services/api/openai-fetch-adapter'

// ---------------------------------------------------------------------------
// 本地 mock OpenAI 服务（/v1/chat/completions）
// ---------------------------------------------------------------------------

type MockResult = {
  status: number
  headers?: Record<string, string>
  body: string | Uint8Array
}

function startMockServer(handler: (body: Record<string, unknown>) => MockResult) {
  const requests: Array<{ url: string; body: Record<string, unknown> }> = []
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', c => (raw += c))
    req.on('end', () => {
      let body: Record<string, unknown> = {}
      try {
        body = raw ? JSON.parse(raw) : {}
      } catch {
        body = { _raw: raw }
      }
      requests.push({ url: req.url ?? '', body })
      const result = handler(body)
      res.writeHead(result.status, {
        'content-type': 'application/json',
        ...result.headers,
      })
      res.end(result.body)
    })
  })
  return new Promise<{
    url: string
    requests: typeof requests
    close: () => Promise<void>
  }>(resolve => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port
      resolve({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () =>
          new Promise(r => server.close(() => r())),
      })
    })
  })
}

function sse(chunks: unknown[]): string {
  return (
    chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
  )
}

function textChunk(id: string, model: string, content?: string, finishReason: string | null = null) {
  return {
    id,
    object: 'chat.completion.chunk',
    created: 1,
    model,
    choices: [{ index: 0, delta: { content }, finish_reason: finishReason }],
  }
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

const servers: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close()
  }
  vi.restoreAllMocks()
})

function anthropicStreamBody(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    model: 'deepseek-chat',
    max_tokens: 100,
    stream: true,
    system: 'You are helpful.',
    messages: [{ role: 'user', content: 'hi' }],
    ...overrides,
  })
}

// ---------------------------------------------------------------------------
// 用例
// ---------------------------------------------------------------------------

describe('openai-fetch-adapter', () => {
  it('流式文本：翻译 Anthropic body → OpenAI /v1/chat/completions，并序列化 Anthropic SSE', async () => {
    const mock = await startMockServer(body => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-1', 'deepseek-chat', 'Hello'),
        textChunk('chatcmpl-1', 'deepseek-chat', ' world'),
        {
          ...textChunk('chatcmpl-1', 'deepseek-chat', undefined, 'stop'),
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody(),
      }),
    )

    expect(resp.status).toBe(200)
    expect(resp.headers.get('content-type')).toContain('text/event-stream')
    expect(resp.headers.get('request-id')).toBeTruthy()

    // mock 收到的 OpenAI 请求
    expect(mock.requests).toHaveLength(1)
    expect(mock.requests[0].url).toBe('/v1/chat/completions')
    const sent = mock.requests[0].body as any
    expect(sent.model).toBe('deepseek-chat')
    expect(sent.stream).toBe(true)
    expect(sent.messages[0]).toMatchObject({ role: 'system', content: 'You are helpful.' })
    expect(sent.messages[1]).toMatchObject({ role: 'user' })

    const text = await resp.text()
    // message_start 恰好一次（6.3 #1 回归）
    expect(text.match(/event: message_start/g)).toHaveLength(1)
    expect(text).toContain('event: content_block_start')
    expect(text).toContain('"type":"text_delta","text":"Hello"')
    expect(text).toContain('"type":"text_delta","text":" world"')
    expect(text).toContain('event: message_delta')
    expect(text).toContain('"stop_reason":"end_turn"')
    expect(text).toContain('"input_tokens":5')
    expect(text).toContain('"output_tokens":2')
    expect(text).toContain('event: message_stop')
  })

  it('严格 OpenAI 协议：usage 在独立 chunk（choices: []）时仍补发到 message_delta（6.3 #4 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      // 严格 OpenAI：usage-only chunk 在流末尾，choices 为空数组（不产生事件）
      body: sse([
        textChunk('chatcmpl-6', 'deepseek-chat', 'Hello'),
        textChunk('chatcmpl-6', 'deepseek-chat', undefined, 'stop'),
        {
          id: 'chatcmpl-6',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'deepseek-chat',
          choices: [],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody(),
      }),
    )
    expect(resp.status).toBe(200)
    const text = await resp.text()

    // usage 不丢：独立 usage chunk 补发到 message_delta
    expect(text).toContain('"input_tokens":5')
    expect(text).toContain('"output_tokens":2')
    // 补发不覆盖 stop_reason（携带最后已知 stopReason）
    expect(text).toContain('"stop_reason":"end_turn"')
    expect(text).toContain('event: message_stop')
  })

  it('工具调用流式：tool_calls chunks → tool_use content blocks + stop_reason tool_use', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        {
          id: 'chatcmpl-2',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'deepseek-chat',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_1',
                    type: 'function',
                    function: { name: 'search', arguments: '{"q":' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-2',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'deepseek-chat',
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-2',
          object: 'chat.completion.chunk',
          created: 1,
          model: 'deepseek-chat',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody(),
      }),
    )
    const text = await resp.text()

    expect(text).toContain('"type":"tool_use","id":"call_1","name":"search"')
    expect(text).toContain('"type":"input_json_delta","partial_json":"{\\"q\\":"')
    expect(text).toContain('"stop_reason":"tool_use"')
    // 流必须正常结束：无 error SSE，有 message_stop（防 tool_use_stop 尾部抛错被漏过）
    expect(text).not.toContain('event: error')
    expect(text).toContain('event: message_stop')
  })

  it('错误映射：OpenAI 401 → Anthropic envelope + status', async () => {
    const mock = await startMockServer(() => ({
      status: 401,
      body: JSON.stringify({ error: { message: 'Invalid API key', type: 'invalid_request_error' } }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'bad-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody(),
      }),
    )
    expect(resp.status).toBe(401)
    const parsed = JSON.parse(await resp.text())
    expect(parsed.type).toBe('error')
    expect(parsed.error.type).toBe('authentication_error')
  })

  it('非流式：OpenAI JSON completion → Anthropic message JSON（含 usage）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-3',
        object: 'chat.completion',
        created: 1,
        model: 'deepseek-chat',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Hi' },
            finish_reason: 'stop',
          },
        ],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: JSON.stringify({
          model: 'deepseek-chat',
          max_tokens: 100,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      }),
    )
    expect(resp.status).toBe(200)
    const parsed = JSON.parse(await resp.text())
    expect(parsed.type).toBe('message')
    expect(parsed.role).toBe('assistant')
    expect(parsed.content).toEqual([{ type: 'text', text: 'Hi' }])
    expect(parsed.stop_reason).toBe('end_turn')
    expect(parsed.usage).toEqual({ input_tokens: 3, output_tokens: 1 })
  })

  it('非流式工具调用（6.3 #2 回归）：tool_calls → tool_use content block + stop_reason tool_use', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-4',
        object: 'chat.completion',
        created: 1,
        model: 'deepseek-chat',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_9',
                  type: 'function',
                  function: { name: 'search', arguments: '{"q":"mini claude"}' },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 8, completion_tokens: 4 },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: JSON.stringify({
          model: 'deepseek-chat',
          max_tokens: 100,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      }),
    )
    const parsed = JSON.parse(await resp.text())
    expect(parsed.stop_reason).toBe('tool_use')
    expect(parsed.content).toEqual([
      { type: 'tool_use', id: 'call_9', name: 'search', input: { q: 'mini claude' } },
    ])
  })

  it('CCH 占位符过滤（五审）：x-anthropic-billing-header system block 不转发给 OpenAI', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-5',
        object: 'chat.completion',
        created: 1,
        model: 'deepseek-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: JSON.stringify({
          model: 'deepseek-chat',
          max_tokens: 100,
          system: [
            { type: 'text', text: 'x-anthropic-billing-header: cc_version=1.0.fp; cc_entrypoint=cli; cch=00000;' },
            { type: 'text', text: 'You are helpful.' },
          ],
          messages: [{ role: 'user', content: 'hi' }],
        }),
      }),
    )

    expect(mock.requests).toHaveLength(1)
    const sent = mock.requests[0].body as any
    const systemMsg = sent.messages.find((m: { role: string }) => m.role === 'system')
    expect(systemMsg.content).toBe('You are helpful.')
    expect(systemMsg.content).not.toContain('x-anthropic-billing-header')
    expect(systemMsg.content).not.toContain('cch=00000')
  })

  it('透传：非 /v1/messages 请求走原 fetch', async () => {
    const fetchOverride = vi.fn(async () => new Response('passthrough'))
    const shim = createOpenAIFetchAdapter({ fetchOverride })

    const resp = await shim(new Request('https://api.anthropic.com/other', { method: 'GET' }))
    expect(fetchOverride).toHaveBeenCalledTimes(1)
    expect(await resp.text()).toBe('passthrough')
  })

  it('透传：anthropic 协议适配器不翻译', async () => {
    const anthropicAdapter = {
      protocolType: 'anthropic',
      providerName: 'Anthropic',
      supports: () => true,
      sendStream: async function* () {},
      sendNonStreaming: async () => ({ message: { role: 'assistant', content: [] }, stopReason: null, usage: { inputTokens: 0, outputTokens: 0 }, model: '', id: '' }),
      getDefaultModel: () => '',
      getDefaultCapabilities: () => ({ contextWindow: 0, maxOutputTokens: 0 }),
    } as never

    const fetchOverride = vi.fn(async () => new Response('passthrough'))
    const shim = createOpenAIFetchAdapter({ adapter: anthropicAdapter, fetchOverride })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody(),
      }),
    )
    expect(fetchOverride).toHaveBeenCalledTimes(1)
    expect(await resp.text()).toBe('passthrough')
  })
})
