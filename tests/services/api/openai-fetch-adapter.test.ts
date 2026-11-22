import { afterEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { OpenAICompatibleAdapter } from 'src/services/api/protocol/openai-adapter'
import {
  createOpenAIFetchAdapter,
  normalizeContextLengthMessage,
} from 'src/services/api/openai-fetch-adapter'
import { parsePromptTooLongTokenCounts } from 'src/services/api/errors'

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

  it('流式中途上游错误会输出 error SSE，而不是静默成功结束', async () => {
    const adapter = new OpenAICompatibleAdapter({
      baseURL: 'https://unused.example/v1',
      apiKey: 'test-key',
      fetch: async () => new Response(
        'data: {"id":"chatcmpl-mid-error","model":"deepseek-chat","choices":[{"index":0,"delta":{"content":"partial"},"finish_reason":null}]}\n\n' +
        'data: {"error":{"message":"provider stream failed"}}\n\n',
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const response = await shim(new Request('http://placeholder/v1/messages', {
      method: 'POST',
      body: anthropicStreamBody(),
    }))
    const text = await response.text()
    expect(text).toContain('"type":"error"')
    expect(text).not.toContain('"type":"message_stop"')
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

  it('DeepSeek 部分缓存命中：input_tokens 扣除 prompt_cache_hit_tokens（A5 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-7', 'deepseek-chat', 'Hello'),
        {
          ...textChunk('chatcmpl-7', 'deepseek-chat', undefined, 'stop'),
          // DeepSeek usage 格式：prompt_cache_hit_tokens 是 prompt_tokens 的子集
          usage: {
            prompt_tokens: 2000,
            completion_tokens: 500,
            total_tokens: 2500,
            prompt_cache_hit_tokens: 1500,
            prompt_cache_miss_tokens: 500,
          },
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

    // input_tokens = prompt_tokens − cache_hit（对齐 Anthropic 语义：不含缓存命中）
    expect(text).toContain('"input_tokens":500')
    expect(text).toContain('"output_tokens":500')
    // 缓存命中单独计：cache_read_input_tokens = prompt_cache_hit_tokens
    expect(text).toContain('"cache_read_input_tokens":1500')
  })

  it('DeepSeek 全缓存命中：input 与 cache 不再相同（cache==input 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-8', 'deepseek-chat', 'Hello'),
        {
          ...textChunk('chatcmpl-8', 'deepseek-chat', undefined, 'stop'),
          // 全部输入命中缓存（连续对话无上下文变化的常态）
          usage: {
            prompt_tokens: 2000,
            completion_tokens: 100,
            total_tokens: 2100,
            prompt_cache_hit_tokens: 2000,
            prompt_cache_miss_tokens: 0,
          },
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

    // 全命中 → input=0（非缓存输入为 0），缓存单独计 2000 → UI 不再显示
    // 「cache read == input」相同数值；context = 0 + 2000 = 真实总输入
    expect(text).toContain('"input_tokens":0')
    expect(text).toContain('"cache_read_input_tokens":2000')
    expect(text).not.toContain('"cache_read_input_tokens":0')
  })

  it('端点不返回 usage：message_delta 省略 usage 字段，不兑底 {0,0}（A5 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      // 旧 vLLM / include_usage 未开：无 usage chunk
      body: sse([
        textChunk('chatcmpl-9', 'deepseek-chat', 'Hello'),
        textChunk('chatcmpl-9', 'deepseek-chat', undefined, 'stop'),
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

    // message_delta 存在但无 usage 字段（updateUsage(usage, undefined) 保留旧值，
    // 不再用 {0,0} 覆盖已有统计）
    const deltaLines = text.split('\n').filter(l => l.startsWith('data: '))
    const messageDelta = deltaLines
      .map(l => l.slice(6))
      .map(l => { try { return JSON.parse(l) } catch { return null } })
      .find(d => d?.type === 'message_delta')
    expect(messageDelta).toBeTruthy()
    expect(messageDelta).not.toHaveProperty('usage')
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

  it.each([
    [413, 'Payload Too Large', 'api_error'],
    [422, 'Unprocessable Entity', 'api_error'],,
  ] as const)('错误映射：OpenAI %s → 保留 status 与可识别 envelope', async (status, message, errorType) => {
    const mock = await startMockServer(() => ({
      status,
      body: JSON.stringify({ error: { message, type: 'invalid_request_error' } }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })
    const response = await shim(new Request('http://placeholder/v1/messages', {
      method: 'POST',
      body: anthropicStreamBody({ stream: false }),
    }))

    expect(response.status).toBe(status)
    const parsed = JSON.parse(await response.text())
    expect(parsed.type).toBe('error')
    expect(parsed.error.type).toBe(errorType)
    expect(parsed.error.message).toContain(message)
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

  it('重试层：429 时 OpenAI SDK 内部不再重试（#2 回归，maxRetries=0 交由 withRetry）', async () => {
    const mock = await startMockServer(() => ({
      status: 429,
      headers: { 'x-should-retry': 'true' },
      body: JSON.stringify({ error: { message: 'rate limited' } }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })

    await expect(
      adapter.sendNonStreaming({
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        system: [],
        tools: [],
        maxTokens: 16,
        stream: false,
      }),
    ).rejects.toThrow()

    // OpenAI SDK 默认 maxRetries=2 → 上游会收到 3 次请求；显式 0 后只应有 1 次
    expect(mock.requests).toHaveLength(1)
  })

  it('message_start：首个 chunk 缺 id/model 时仍发出且只一次（#6 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      // 非标准网关：chunk 不带 id / model
      body: sse([
        {
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'Hello' }, finish_reason: null }],
        },
        {
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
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

    expect(text.match(/event: message_start/g)).toHaveLength(1)
    // 缺失时回退到请求级 id + 已知 model（不能是空串）
    const start = text.slice(text.indexOf('event: message_start'))
    expect(start).toContain('"model":"deepseek-chat"')
    expect(start).not.toContain('"id":""')
  })

  it('工具调用 ID：首 chunk 无 id、后续 chunk 才下发时不改变已发出的 id（#5 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      // 非标准：首个 tool_call chunk 不带 id，后续 chunk 才补上真实 id
      body: sse([
        {
          id: 'chatcmpl-t',
          model: 'deepseek-chat',
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, function: { name: 'get_weather', arguments: '{"ci' } }] },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-t',
          model: 'deepseek-chat',
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, id: 'call_real', function: { arguments: 'ty":"SF"}' } }] },
              finish_reason: null,
            },
          ],
        },
        {
          id: 'chatcmpl-t',
          model: 'deepseek-chat',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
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

    // 改前：后续 id 覆盖累加器 → unifiedToSdkStream 抛“未知 tool_use id” → SSE error
    expect(text).not.toContain('event: error')
    expect(text).toContain('"type":"tool_use","id":"call_0"')
    // 已发出的 id 不中途变更（否则下游 idToIndex 失配）
    expect(text).not.toContain('call_real')
    expect(text.match(/event: content_block_stop/g)).toHaveLength(1)
    expect(text).toContain('"stop_reason":"tool_use"')
  })

  it('非流式 choices 空数组：抛可识别的上游错误而非 TypeError（#9 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-empty',
        model: 'deepseek-chat',
        choices: [],
        usage: { prompt_tokens: 1, completion_tokens: 0 },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })

    let err: unknown
    try {
      await adapter.sendNonStreaming({
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
        system: [],
        tools: [],
        maxTokens: 16,
        stream: false,
      })
    } catch (e) {
      err = e
    }

    expect(err).toBeInstanceOf(Error)
    // 不能是空数组解构出来的 TypeError
    expect((err as Error).name).not.toBe('TypeError')
    expect((err as Error).message).toContain('choices')
    // 带 status → shim 能映射为 Anthropic api_error 而不是 500 兜底
    expect((err as { status?: number }).status).toBe(502)
  })

  it('stop_reason：finish_reason=stop 但有工具调用时归一化为 tool_use（#5B 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      // 部分兼容端点：有 tool_calls 却回 finish_reason:'stop'
      body: sse([
        {
          id: 'chatcmpl-s',
          model: 'deepseek-chat',
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, id: 'call_a', function: { name: 'get_weather', arguments: '{"city":"SF"}' } }] },
              finish_reason: null,
            },
          ],
        },
        { id: 'chatcmpl-s', model: 'deepseek-chat', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({ baseURL: `${mock.url}/v1`, apiKey: 'test-key' })
    const shim = createOpenAIFetchAdapter({ adapter })
    const resp = await shim(
      new Request('http://placeholder/v1/messages', { method: 'POST', body: anthropicStreamBody() }),
    )
    const text = await resp.text()

    expect(text).toContain('"stop_reason":"tool_use"')
    expect(text).not.toContain('"stop_reason":"end_turn"')
    expect(text.match(/event: content_block_stop/g)).toHaveLength(1)
  })

  it('tool_use_stop 去重：finish_reason 重复下发时不重复关闭工具块（#5B 回归）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        {
          id: 'chatcmpl-d',
          model: 'deepseek-chat',
          choices: [
            {
              index: 0,
              delta: { tool_calls: [{ index: 0, id: 'call_b', function: { name: 'f', arguments: '{}' } }] },
              finish_reason: null,
            },
          ],
        },
        { id: 'chatcmpl-d', model: 'deepseek-chat', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
        { id: 'chatcmpl-d', model: 'deepseek-chat', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({ baseURL: `${mock.url}/v1`, apiKey: 'test-key' })
    const shim = createOpenAIFetchAdapter({ adapter })
    const resp = await shim(
      new Request('http://placeholder/v1/messages', { method: 'POST', body: anthropicStreamBody() }),
    )
    const text = await resp.text()

    expect(text).toContain('"stop_reason":"tool_use"')
    // 改前：两个 tool_use_stop → 两个 content_block_stop；结束 message_delta 也必须只发一次
    expect(text.match(/event: content_block_stop/g)).toHaveLength(1)
    expect(text.match(/event: message_delta/g)).toHaveLength(1)
    expect(text.match(/event: message_delta/g)).toHaveLength(1)
  })

  it('count_tokens：不进入聊天翻译层（#1 回归，避免一次真实推理）', async () => {
    let streamCalls = 0
    let nonStreamingCalls = 0
    const adapter = {
      protocolType: 'openai-compatible',
      providerName: 'stub',
      supports: () => true,
      sendStream: async function* () {
        streamCalls++
      },
      sendNonStreaming: async () => {
        nonStreamingCalls++
        return {
          message: { role: 'assistant', content: [] },
          stopReason: null,
          usage: { inputTokens: 1, outputTokens: 1 },
          model: 'deepseek-chat',
          id: 'x',
        }
      },
    } as never

    const inner = vi.fn(async () => new Response('{"input_tokens":42}', { status: 200 }))
    const shim = createOpenAIFetchAdapter({ adapter, fetchOverride: inner })

    // 1) count_tokens → 透传（含 SDK 追加的 beta 查询串）
    const countResp = await shim(
      new Request('https://gw.example.com/v1/messages/count_tokens?beta=true', {
        method: 'POST',
        body: JSON.stringify({ model: 'deepseek-chat', messages: [{ role: 'user', content: 'hi' }] }),
      }),
    )
    expect(inner).toHaveBeenCalledTimes(1)
    expect(await countResp.text()).toBe('{"input_tokens":42}')
    expect(nonStreamingCalls).toBe(0)
    expect(streamCalls).toBe(0)

    // 2) 真正的 /v1/messages 仍翻译（带路径前缀 + 查询串）
    const msgResp = await shim(
      new Request('https://gw.example.com/openai/v1/messages?beta=true', {
        method: 'POST',
        body: anthropicStreamBody(),
      }),
    )
    expect(msgResp.status).toBe(200)
    // 流式请求 → sendStream（不是 sendNonStreaming）
    expect(streamCalls).toBe(1)
    expect(nonStreamingCalls).toBe(0)
    expect(inner).toHaveBeenCalledTimes(1)
  })
})

// ---------------------------------------------------------------------------
// #9 剩余小项：中止信号兜底
// ---------------------------------------------------------------------------

describe('#9 中止信号兜底', () => {
  it('input 为 Request 且未传 init → 沿用 Request.signal 传给适配器', async () => {
    const seen: Array<AbortSignal | undefined> = []
    const fakeAdapter = {
      protocolType: 'openai-compatible',
      providerName: 'fake',
      supports: () => true,
      async *sendStream(request: { signal?: AbortSignal }) {
        seen.push(request.signal)
        yield { type: 'message_start', id: 'msg_1', model: 'deepseek-chat' }
        yield { type: 'message_delta', stopReason: 'end_turn' }
      },
      sendNonStreaming: async () => {
        throw new Error('unused')
      },
      getDefaultCapabilities: () => ({ contextWindow: 1, maxOutputTokens: 1 }),
    }
    const shim = createOpenAIFetchAdapter({ adapter: fakeAdapter as never })
    const controller = new AbortController()
    const request = new Request('http://placeholder/v1/messages', {
      method: 'POST',
      body: anthropicStreamBody(),
      signal: controller.signal,
    })

    const resp = await shim(request)
    expect(resp.status).toBe(200)
    await resp.text()
    expect(seen).toHaveLength(1)
    // Request 会派生一个新的 AbortSignal，不保证与 controller.signal 同一对象；
    // 断言“确实传了 signal”且该 signal 随 controller 中止即可（改前为 undefined）。
    expect(seen[0]).toBeInstanceOf(AbortSignal)
    expect(seen[0]?.aborted).toBe(false)
    controller.abort()
    expect(seen[0]?.aborted).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// #3 上下文超长错误归一化（errors.ts 只认 "prompt is too long: N tokens > M"）
// ---------------------------------------------------------------------------

describe('#3 上下文超长错误归一化', () => {
  const deepseekAdapter = (url: string) =>
    new OpenAICompatibleAdapter({ baseURL: `${url}/v1`, apiKey: 'test-key' })

  async function callNonStreaming(status: number, body: unknown) {
    const mock = await startMockServer(() => ({
      status,
      body: JSON.stringify(body),
    }))
    servers.push(mock)
    const shim = createOpenAIFetchAdapter({ adapter: deepseekAdapter(mock.url) })
    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({ stream: false }),
      }),
    )
    return { resp, text: await resp.text() }
  }

  it('OpenAI/Azure 文案 → 归一化后可被 errors.ts 解析出两个数字', async () => {
    const { resp, text } = await callNonStreaming(400, {
      error: {
        message:
          "This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens. Please reduce the length of the messages.",
        type: 'invalid_request_error',
        code: 'context_length_exceeded',
      },
    })
    expect(resp.status).toBe(400)
    const parsed = JSON.parse(text)
    expect(parsed.error.message).toContain('prompt is too long: 9000 tokens > 8192 tokens')
    // 原文保留，便于排障
    expect(parsed.error.message).toContain("maximum context length is 8192 tokens")
    expect(parsePromptTooLongTokenCounts(parsed.error.message)).toEqual({
      actualTokens: 9000,
      limitTokens: 8192,
    })
  })

  it('DeepSeek 提示词超长（messages > limit）→ 取 messages 数作为 actual', async () => {
    const { text } = await callNonStreaming(400, {
      error: {
        message:
          "This model's maximum context length is 65536 tokens. However, you requested 70000 tokens (70000 in the messages, 0 in the completion).",
        type: 'invalid_request_error',
        code: 'invalid_request_error',
      },
    })
    const parsed = JSON.parse(text)
    expect(parsePromptTooLongTokenCounts(parsed.error.message)).toEqual({
      actualTokens: 70000,
      limitTokens: 65536,
    })
  })

  it('DeepSeek 仅 max_tokens 超限（messages ≤ limit）→ 不改写，避免误触发压缩', async () => {
    const { text } = await callNonStreaming(400, {
      error: {
        message:
          "This model's maximum context length is 65536 tokens. However, you requested 70000 tokens (2000 in the messages, 68000 in the completion). Please reduce the length of the messages or completion.",
        type: 'invalid_request_error',
        code: 'invalid_request_error',
      },
    })
    const parsed = JSON.parse(text)
    expect(parsed.error.message).not.toContain('prompt is too long')
  })

  it('Qwen/DashScope 文案（无实际值）→ PTL 成立但 gap 不可解析（降级逐组压缩）', async () => {
    const { text } = await callNonStreaming(400, {
      error: {
        message: 'Range of input length should be [1, 30720]',
        type: 'invalid_request_error',
      },
    })
    const parsed = JSON.parse(text)
    expect(parsed.error.message).toContain('prompt is too long: 30720 tokens maximum')
    expect(parsePromptTooLongTokenCounts(parsed.error.message)).toEqual({
      actualTokens: undefined,
      limitTokens: undefined,
    })
  })

  it('keketoken「exceeds the model limit」→ 归一化为无数字 PTL（实测 2026-11-23）', async () => {
    const { text } = await callNonStreaming(400, {
      error: {
        // 真实报文：中英繁三语嵌套在同一段 message 里，code 是无信息的 "400"。
        message:
          'upstream 400: exceeds the model limit. Please shorten the content, remove large attachments, or start a new task.","zh":"本次输入加上历史对话超过了模型上限。请精简内容、删掉大附件，或新建任务。',
        type: 'server_error',
        code: '400',
      },
    })
    const parsed = JSON.parse(text)
    expect(parsed.error.message).toMatch(/^prompt is too long/i)
    // 原文保留便于排障
    expect(parsed.error.message).toContain('exceeds the model limit')
    // 不带数字 → gap 不可解析，调用方降级为逐组压缩
    expect(parsePromptTooLongTokenCounts(parsed.error.message)).toEqual({
      actualTokens: undefined,
      limitTokens: undefined,
    })
  })

  it('同网关的媒体能力拒绝不被当成 PTL（否则压缩降不下来）', async () => {
    const { text } = await callNonStreaming(400, {
      error: {
        message:
          'upstream 400: 这次对话的内容这个模型不接受，与网络无关。请新建任务、换个模型或稍后重试。',
        type: 'server_error',
        code: '400',
      },
    })
    expect(JSON.parse(text).error.message).not.toContain('prompt is too long')
  })

  it('429/5xx 即使文案含 context length 也不改写（status 守门）', async () => {
    const { text } = await callNonStreaming(503, {
      error: {
        message: "This model's maximum context length is 8192 tokens.",
        type: 'server_error',
      },
    })
    expect(JSON.parse(text).error.message).not.toContain('prompt is too long')
  })

  it('流式中途错误（200 之后 event: error）同样归一化', async () => {
    const fakeAdapter = {
      protocolType: 'openai-compatible',
      providerName: 'fake',
      supports: () => true,
      async *sendStream() {
        yield { type: 'message_start', id: 'msg_1', model: 'deepseek-chat' }
        throw new Error(
          "This model's maximum context length is 8192 tokens. However, your messages resulted in 9000 tokens.",
        )
      },
      sendNonStreaming: async () => {
        throw new Error('unused')
      },
      getDefaultCapabilities: () => ({ contextWindow: 1, maxOutputTokens: 1 }),
    }
    const shim = createOpenAIFetchAdapter({ adapter: fakeAdapter as never })
    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody(),
      }),
    )
    expect(resp.status).toBe(200)
    const text = await resp.text()
    expect(text).toContain('event: error')
    // SSE data 是 JSON 字符串，message 里的数字解析需先解出 payload
    const dataLine = text
      .split('\n')
      .find(l => l.startsWith('data: ') && l.includes('"error"'))!
    const payload = JSON.parse(dataLine.slice('data: '.length))
    expect(parsePromptTooLongTokenCounts(payload.error.message)).toEqual({
      actualTokens: 9000,
      limitTokens: 8192,
    })
  })
})

// ---------------------------------------------------------------------------
// 上游机器可读 code 必须逃过 Anthropic 信封（error-classify 依此判定，
// 因为真实网关的 message 是本地化文案，见 tests/fixtures/provider-errors/）
// ---------------------------------------------------------------------------

describe('上游 error.code 透传到 Anthropic 信封', () => {
  async function callWithBody(status: number, body: unknown) {
    const mock = await startMockServer(() => ({
      status,
      body: JSON.stringify(body),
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
        body: anthropicStreamBody({ stream: false }),
      }),
    )
    return { resp, parsed: JSON.parse(await resp.text()) }
  }

  it('403 model_not_allowed（中文 message）→ code 保留', async () => {
    const { resp, parsed } = await callWithBody(403, {
      error: {
        message: '令牌无权访问模型 deepseek-v4.1-flash__probe_nonexistent',
        type: 'access_denied',
        param: null,
        code: 'model_not_allowed',
      },
    })
    expect(resp.status).toBe(403)
    expect(parsed.error.type).toBe('permission_error')
    expect(parsed.error.code).toBe('model_not_allowed')
    // 文案保持中文原文，不被改写
    expect(parsed.error.message).toContain('令牌无权访问模型')
  })

  it('没有 code 的错误不凭空造一个', async () => {
    const { parsed } = await callWithBody(403, {
      error: { message: 'forbidden', type: 'permission_error' },
    })
    expect(parsed.error.code).toBeUndefined()
  })
})

describe('#3 归一化幂等性', () => {  it('已归一化文案不再重复包装（带数字与不带数字两种形态）', () => {
    const withNumbers = 'prompt is too long: 9000 tokens > 8192 tokens'
    expect(normalizeContextLengthMessage(withNumbers, { status: 400 })).toBe(withNumbers)

    const withoutNumbers = 'prompt is too long (upstream: token length exceeds model maximum)'
    expect(normalizeContextLengthMessage(withoutNumbers, { status: 400 })).toBe(withoutNumbers)
  })
})

// ---------------------------------------------------------------------------
// #8 衍生：404 时的协议错配提示（仅当协议由 host 启发式推断）
// ---------------------------------------------------------------------------

describe('#8 衍生：404 协议错配提示', () => {
  async function call404(hostInferredProtocol: boolean) {
    const mock = await startMockServer(() => ({
      status: 404,
      body: JSON.stringify({ error: { message: 'Not Found', type: 'invalid_request_error' } }),
    }))
    servers.push(mock)
    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter, hostInferredProtocol })
    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({ stream: false }),
      }),
    )
    return { resp, parsed: JSON.parse(await resp.text()) }
  }

  it('协议由 host 推断 + 上游 404 → 错误里带 type:"anthropic" 的可操作建议', async () => {
    const { resp, parsed } = await call404(true)
    expect(resp.status).toBe(404)
    expect(parsed.error.type).toBe('not_found_error')
    expect(parsed.error.message).toContain('Not Found')
    expect(parsed.error.message).toContain('type = "anthropic"')
    expect(parsed.error.message).toContain('Anthropic Messages 格式')
  })

  it('显式声明 type（未开启）→ 不追加提示，保持原始 404', async () => {
    const { resp, parsed } = await call404(false)
    expect(resp.status).toBe(404)
    expect(parsed.error.message).not.toContain('type = "anthropic"')
  })
})
