import { afterEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { OpenAICompatibleAdapter } from 'src/services/api/protocol/openai-adapter'
import { createOpenAIFetchAdapter } from 'src/services/api/openai-fetch-adapter'
import {
  getCacheObservationReport,
  resetCacheObservationForTestingOnly,
} from 'src/services/api/cacheObservation'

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
        close: () => new Promise(r => server.close(() => r())),
      })
    })
  })
}

function sse(chunks: unknown[]): string {
  return chunks.map(c => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n'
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

const servers: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.close()
  }
  vi.restoreAllMocks()
  resetCacheObservationForTestingOnly()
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
// 用例 6：shim 透传 thinking / output_config.effort
// ---------------------------------------------------------------------------

describe('A1 shim 透传（用例 6）', () => {
  it('body 带 thinking + output_config.effort → mock 收到 reasoning_effort', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-1', 'deepseek-chat', 'Hello'),
        { ...textChunk('chatcmpl-1', 'deepseek-chat', undefined, 'stop'), usage: { prompt_tokens: 5, completion_tokens: 2 } },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      thinkingMode: 'reasoning_effort',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({
          thinking: { type: 'enabled', budget_tokens: 2048 },
          output_config: { effort: 'high' },
          max_tokens: 1000,
        }),
      }),
    )

    expect(mock.requests).toHaveLength(1)
    const sent = mock.requests[0].body as any
    expect(sent.reasoning_effort).toBe('high') // #7:默认恒等映射,effort=high → high(不再下移为 medium)
    expect(sent.max_tokens).toBe(1000)
    // reasoning_effort 模式思考开启 → 无 temperature
    expect(sent.temperature).toBeUndefined()
    const report = getCacheObservationReport()
    expect(report.requests).toHaveLength(1)
    expect(report.requests[0]?.requestHash).toBeTruthy()
  })

  it('body 无 thinking（/think off 关闭路径）→ 不发 reasoning_effort', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-2',
        object: 'chat.completion',
        model: 'deepseek-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      thinkingMode: 'reasoning_effort',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({ stream: false }),
      }),
    )
    const sent = mock.requests[0].body as any
    expect(sent.reasoning_effort).toBeUndefined()
  })

  it('thinkingMode auto：不发 reasoning 参数但响应 reasoning_content 仍解析', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        {
          ...textChunk('chatcmpl-3', 'deepseek-chat'),
          choices: [{ index: 0, delta: { content: '', reasoning_content: '思考中' }, finish_reason: null }],
        },
        { ...textChunk('chatcmpl-3', 'deepseek-chat', 'Hello', 'stop'), usage: { prompt_tokens: 5, completion_tokens: 2 } },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      thinkingMode: 'auto',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({
          thinking: { type: 'enabled', budget_tokens: 2048 },
        }),
      }),
    )
    const text = await resp.text()
    // auto 模式：请求无 reasoning_effort
    expect((mock.requests[0].body as any).reasoning_effort).toBeUndefined()
    // 响应 thinking 块正确回译
    expect(text).toContain('"type":"thinking","thinking":"","signature":""')
    expect(text).toContain('"type":"thinking_delta","thinking":"思考中"')
  })
})

// ---------------------------------------------------------------------------
// 用例 7：SSE 回译 —— thinking 块 stop 先于 text 块 stop
// ---------------------------------------------------------------------------

describe('A1 SSE 回译（用例 7）', () => {
  it('thinking → text：content_block_stop 顺序 thinking 先于 text', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        {
          ...textChunk('chatcmpl-4', 'deepseek-chat'),
          choices: [{ index: 0, delta: { content: '', reasoning_content: '思考' }, finish_reason: null }],
        },
        { ...textChunk('chatcmpl-4', 'deepseek-chat', '答案', 'stop'), usage: { prompt_tokens: 6, completion_tokens: 3 } },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      thinkingMode: 'reasoning_effort',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({ thinking: { type: 'enabled', budget_tokens: 2048 } }),
      }),
    )
    const text = await resp.text()
    // thinking 块（index 0）stop 先于 text 块（index 1）stop——消息顺序保证
    const stopIdx = (needle: string) => text.indexOf(needle)
    expect(stopIdx('"type":"thinking"')).toBeLessThan(stopIdx('"type":"text"'))
    expect(stopIdx('"index":0')).toBeLessThan(stopIdx('"index":1'))
  })
})

// ---------------------------------------------------------------------------
// 用例 11-13：A2 图片输入
// ---------------------------------------------------------------------------

describe('A2 图片输入（用例 11-13）', () => {
  function imageAdapter(imageInput: boolean, overrides: Record<string, unknown> = {}) {
    return new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com',
      apiKey: 'test-key',
      imageInput,
      ...overrides,
    })
  }

  it('imageInput:true：base64 块 → data URL；url 块 → 原 URL 直通（用例 11）', () => {
    const adapter = imageAdapter(true)
    const messages = (adapter as any).toOpenAIMessages({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' },
            },
            { type: 'image', source: { type: 'url', data: 'https://example.com/x.png' } },
            { type: 'text', text: '描述这张图' },
          ],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 100,
      stream: true,
    } as never)
    const userMsg = messages.find((m: { role: string }) => m.role === 'user')
    const parts = userMsg.content as Array<{ type: string; image_url?: { url: string } }>
    expect(parts[0]).toMatchObject({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,aGVsbG8=' },
    })
    expect(parts[1]).toMatchObject({
      type: 'image_url',
      image_url: { url: 'https://example.com/x.png' },
    })
    expect(parts[2]).toMatchObject({ type: 'text', text: '描述这张图' })
  })

  it('imageInput:false（默认）：image 块被丢弃（回归现状，不发 image_url）（用例 12）', () => {
    const adapter = imageAdapter(false)
    const messages = (adapter as any).toOpenAIMessages({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
            { type: 'text', text: 'hi' },
          ],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 100,
      stream: true,
    } as never)
    const userMsg = messages.find((m: { role: string }) => m.role === 'user')
    // 图片被丢弃后只剩单个文本块 → content 降级为字符串（不再是无意义的单元素数组）
    expect(userMsg.content).toBe('hi')
  })

  it('模型级图片差异化：provider imageInput:true + override {model:{image_input:false}} → 该模型丢弃（用例 13）', () => {
    const adapter = imageAdapter(true, {
      modelCapabilityOverrides: { 'claude-sonnet-4-20250514': { image_input: false } },
    })
    expect(adapter.supports('image_input')).toBe(true) // provider 级默认开启
    expect(adapter.supports('image_input', 'claude-sonnet-4-20250514')).toBe(false) // per-model 强制关
    expect(adapter.supports('image_input', 'other-model')).toBe(true)

    const msg = (model: string) =>
      (adapter as any).toOpenAIMessages({
        model,
        messages: [
          {
            role: 'user',
            content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }],
          },
        ],
        system: [],
        tools: [],
        maxTokens: 100,
        stream: true,
      } as never)
    // 强制关的模型：图片丢弃（无 image_url；content 空则 flush 跳过，可能无 user 消息）
    const disabled = msg('claude-sonnet-4-20250514')
    const hasImageUrl = disabled.some(
      (m: { role: string; content?: Array<{ type: string }> }) =>
        m.role === 'user' && (m.content ?? []).some(p => p.type === 'image_url'),
    )
    expect(hasImageUrl).toBe(false)
    // 其他模型：正常转 image_url
    const enabled = msg('other-model')
    const userEnabled = enabled.find((m: { role: string }) => m.role === 'user')
    expect(userEnabled.content[0]).toMatchObject({
      type: 'image_url',
      image_url: { url: 'data:image/png;base64,aGVsbG8=' },
    })
  })

  it("模型级图片差异化：'*' override 强制关同样生效（优先级最高）", () => {
    const adapter = imageAdapter(true, {
      modelCapabilityOverrides: { '*': { image_input: false } },
    })
    expect(adapter.supports('image_input', 'any-model')).toBe(false)
    const messages = (adapter as any).toOpenAIMessages({
      model: 'any-model',
      messages: [
        {
          role: 'user',
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 100,
      stream: true,
    } as never)
    const userMsg = messages.find((m: { role: string }) => m.role === 'user')
    // 图片全被丢弃 → content 空则 flush 跳过，可能无 user 消息；有则必不含 image_url
    if (userMsg) {
      expect(userMsg.content.some((p: { type: string }) => p.type === 'image_url')).toBe(false)
    } else {
      expect(messages.some((m: { role: string }) => m.role === 'user')).toBe(false)
    }
  })

  it("override key 按请求模型名（canonical 名）生效，modelMapping 不影响能力判断（疑点 1 强化）", () => {
    // 真实场景：请求模型是 canonical Claude 名，modelMapping 仅影响 wire 发送名
    const adapter = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com',
      apiKey: 'test-key',
      imageInput: true,
      modelMapping: { 'claude-sonnet-4-20250514': 'deepseek-chat' },
      modelCapabilityOverrides: { 'claude-sonnet-4-20250514': { image_input: false } },
    })
    // 声明层：该请求模型 supports false
    expect(adapter.supports('image_input', 'claude-sonnet-4-20250514')).toBe(false)
    expect(adapter.supports('image_input', 'other-model')).toBe(true)
    // wire 层：toOpenAIMessages 按 req.model（canonical 名）判断 → 该模型图片丢弃
    const messages = (adapter as any).toOpenAIMessages({
      model: 'claude-sonnet-4-20250514',
      messages: [
        {
          role: 'user',
          content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } }],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 100,
      stream: true,
    } as never)
    expect(
      messages.some(
        (m: { role: string; content?: Array<{ type: string }> }) =>
          m.role === 'user' && (m.content ?? []).some(p => p.type === 'image_url'),
      ),
    ).toBe(false)
    // 同时验证 buildRequestBody 的 wire 模型名仍走 modelMapping（不受 override 影响）
    const body = (adapter as any).buildRequestBody(
      {
        model: 'claude-sonnet-4-20250514',
        messages: [],
        system: [],
        tools: [],
        maxTokens: 100,
        stream: true,
      } as never,
      true,
    )
    expect(body.model).toBe('deepseek-chat')
  })

  it('tool_result 内嵌图片：imageInput:true → parts 数组透传（text + image_url）（改造①）', () => {
    const adapter = imageAdapter(true)
    const messages = (adapter as any).toOpenAIMessages({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              toolUseId: 'call_1',
              content: [
                { type: 'text', text: 'result' },
                { type: 'image', source: { type: 'base64', data: 'aGVsbG8=' } },
              ],
            },
          ],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 100,
      stream: true,
    } as never)
    const toolMsg = messages.find((m: { role: string }) => m.role === 'tool')
    expect(toolMsg.content).toEqual([
      { type: 'text', text: 'result' },
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,aGVsbG8=' },
      },
    ])
  })

  it('tool_result 内嵌图片：toolResultImages:false → 回退纯文本（仅 text）', () => {
    const adapter = imageAdapter(true, { toolResultImages: false })
    const messages = (adapter as any).toOpenAIMessages({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              toolUseId: 'call_1',
              content: [
                { type: 'text', text: 'result' },
                { type: 'image', source: { type: 'base64', data: 'aGVsbG8=' } },
              ],
            },
          ],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 100,
      stream: true,
    } as never)
    const toolMsg = messages.find((m: { role: string }) => m.role === 'tool')
    expect(toolMsg.content).toBe('result') // 仅文本，图片丢弃
  })

  it('tool_result 内嵌图片：imageInput:false → 维持纯文本（回归现状）', () => {
    const adapter = imageAdapter(false)
    const messages = (adapter as any).toOpenAIMessages({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              toolUseId: 'call_1',
              content: [
                { type: 'text', text: 'result' },
                { type: 'image', source: { type: 'base64', data: 'aGVsbG8=' } },
              ],
            },
          ],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 100,
      stream: true,
    } as never)
    const toolMsg = messages.find((m: { role: string }) => m.role === 'tool')
    expect(toolMsg.content).toBe('result')
  })

  it('tool_result 内嵌图片：isError 时 parts 分支保留前置错误标注（改造①）', () => {
    const adapter = imageAdapter(true)
    const messages = (adapter as any).toOpenAIMessages({
      model: 'm',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              toolUseId: 'call_1',
              isError: true,
              content: [],
            },
          ],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 100,
      stream: true,
    } as never)
    const toolMsg = messages.find((m: { role: string }) => m.role === 'tool')
    expect(toolMsg.content).toEqual([{ type: 'text', text: '[tool error] ' }])
  })

  it('改造②：未显式 imageInput 时，模型名含视觉关键词自动开启（wire 名）', () => {
    // 无 modelMapping：直接传 wire 视觉名 → 自开
    const adapter = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com',
      apiKey: 'test-key',
    })
    expect(adapter.supports('image_input', 'deepseek-v4-flash-vision-exp')).toBe(true)
    expect(adapter.supports('image_input', 'qwen-vl-max')).toBe(true)
    expect(adapter.supports('image_input', 'gpt-4o-multimodal')).toBe(true)
    expect(adapter.supports('image_input', 'deepseek-chat')).toBe(false)
    expect(adapter.supports('image_input', 'deepseek-v4-flash[1m]')).toBe(false)

    // 真实生产路径：请求 model 是 canonical Claude 名，wire 名经 modelMapping 映射为
    // 视觉名，name 检测必须基于映射后的 wire 名，否则永远不触发（用户验证结论）。
    const mapped = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com',
      apiKey: 'test-key',
      modelMapping: {
        'claude-sonnet-4-6': 'qwen-vl-max',
        'claude-sonnet-4-20250514': 'deepseek-v4-flash-vision-exp',
        'claude-haiku-4-5': 'deepseek-chat',
      },
    })
    // canonical 名本身不命中关键词，但映射后 wire 名命中 → 自开
    expect(mapped.supports('image_input', 'claude-sonnet-4-6')).toBe(true)
    expect(mapped.supports('image_input', 'claude-sonnet-4-20250514')).toBe(true)
    // 映射后 wire 名仍非视觉 → 不开
    expect(mapped.supports('image_input', 'claude-haiku-4-5')).toBe(false)

    // 显式 imageInput:false 优先于名称自动检测（强制关；即使 wire 名命中关键词）
    const off = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com',
      apiKey: 'test-key',
      imageInput: false,
      modelMapping: { 'claude-sonnet-4-6': 'qwen-vl-max' },
    })
    expect(off.supports('image_input', 'qwen-vl-max')).toBe(false)
    expect(off.supports('image_input', 'claude-sonnet-4-6')).toBe(false)

    // modelCapabilityOverrides 强制关仍按 canonical 名匹配（优先级最高，压过名称自动检测）
    const overridden = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com',
      apiKey: 'test-key',
      modelMapping: { 'claude-sonnet-4-6': 'qwen-vl-max' },
      modelCapabilityOverrides: { 'claude-sonnet-4-6': { image_input: false } },
    })
    expect(overridden.supports('image_input', 'claude-sonnet-4-6')).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// 用例 14-16：A3 结构化输出
// ---------------------------------------------------------------------------

describe('A3 结构化输出（用例 14-16）', () => {
  it("structuredOutputMode:'json_schema' + output_config.format → response_format.json_schema.schema 正确组装（用例 14）", async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-5',
        object: 'chat.completion',
        model: 'deepseek-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: '{"a":1}' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      structuredOutputMode: 'json_schema',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({
          stream: false,
          output_config: {
            format: JSON.stringify({ type: 'object', properties: { a: { type: 'number' } } }),
          },
        }),
      }),
    )
    const sent = mock.requests[0].body as any
    expect(sent.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'output',
        schema: { type: 'object', properties: { a: { type: 'number' } } },
        strict: false,
      },
    })
  })

  it('非法 JSON schema 不抛错（容错忽略）（用例 15）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-6',
        object: 'chat.completion',
        model: 'deepseek-chat',
        choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      structuredOutputMode: 'json_schema',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({ stream: false, output_config: { format: '{invalid json' } }),
      }),
    )
    expect(resp.status).toBe(200)
    const sent = mock.requests[0].body as any
    expect(sent.response_format).toBeUndefined()
  })

  it("structuredOutputMode:'none'（默认）：不发 response_format；supports 维持 true（用例 16）", async () => {
    const adapter = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com',
      apiKey: 'test-key',
    })
    expect(adapter.supports('structured_output')).toBe(true)
    const body = (adapter as any).buildRequestBody(
      {
        model: 'm',
        messages: [],
        system: [],
        tools: [],
        maxTokens: 100,
        stream: true,
        outputFormat: '{"type":"object"}',
      } as never,
      true,
    )
    expect(body.response_format).toBeUndefined()
  })

  it('per-model structuredOutputMode 覆盖 provider 级（纯 wire 字段，用例 8 补充）：models.<id>=json_schema 的模型发 response_format，其他模型不发', async () => {
    const adapter = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com',
      apiKey: 'test-key',
      structuredOutputMode: 'none',
      modelConfigs: {
        'claude-sonnet-4-20250514': { structuredOutputMode: 'json_schema' },
      },
    })
    // 该模型：json_schema → 发 response_format
    const body = (adapter as any).buildRequestBody(
      {
        model: 'claude-sonnet-4-20250514',
        messages: [],
        system: [],
        tools: [],
        maxTokens: 100,
        stream: true,
        outputFormat: '{"type":"object","properties":{"a":{"type":"number"}}}',
      } as never,
      true,
    )
    expect(body.response_format).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'output',
        schema: { type: 'object', properties: { a: { type: 'number' } } },
        strict: false,
      },
    })
    // 其他模型：回落 provider 级 'none' → 不发
    const other = (adapter as any).buildRequestBody(
      {
        model: 'other-model',
        messages: [],
        system: [],
        tools: [],
        maxTokens: 100,
        stream: true,
        outputFormat: '{"type":"object"}',
      } as never,
      true,
    )
    expect(other.response_format).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// 用例 17-20：A4 usage 缓存统计
// ---------------------------------------------------------------------------

describe('A4 usage 缓存统计（用例 17-20）', () => {
  it('DeepSeek 字段 → cache_read 命中，miss 计为普通 input（不再映射 creation）（用例 17）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-7', 'deepseek-chat', 'Hello'),
        {
          ...textChunk('chatcmpl-7', 'deepseek-chat', undefined, 'stop'),
          usage: {
            prompt_tokens: 10,
            completion_tokens: 4,
            prompt_cache_hit_tokens: 7,
            prompt_cache_miss_tokens: 3,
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
    const text = await resp.text()
    expect(text).toContain('"cache_read_input_tokens":7')
    // #4 方案 2：prompt_cache_miss_tokens 是「未命中缓存的普通输入」，不是缓存写入。
    // 映射到 creation 会让 input+read+creation 求和（10-7=3, +7, +3 = 13）超出 prompt_tokens。
    expect(text).not.toContain('cache_creation_input_tokens')
    expect(text).toContain('"input_tokens":3') // 10 - 7 hit = 3 miss，作为 input
    const report = getCacheObservationReport()
    expect(report.requests).toHaveLength(1)
    expect(report.requests[0]?.requestHash).toBeTruthy()
    expect(report.usages).toHaveLength(1)
    expect(report.usages[0]?.source).toBe('stream')
    expect(report.usages[0]?.reportedHitTokens).toBe(7)
    expect(report.usages[0]?.reportedHitFields).toEqual(['prompt_cache_hit_tokens'])
    expect(report.usages[0]?.reportedMissTokens).toBe(3)
    expect(report.usages[0]?.reportedMissFields).toEqual(['prompt_cache_miss_tokens'])
  })

  it('OpenAI 嵌套字段 prompt_tokens_details.cached_tokens → 提取成功（用例 18）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-8', 'gpt-4o', 'Hello'),
        {
          ...textChunk('chatcmpl-8', 'gpt-4o', undefined, 'stop'),
          usage: {
            prompt_tokens: 10,
            completion_tokens: 4,
            prompt_tokens_details: { cached_tokens: 6 },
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
    const text = await resp.text()
    expect(text).toContain('"cache_read_input_tokens":6')
    // 无 creation 字段 → 不发 cache_creation_input_tokens
    expect(text).not.toContain('cache_creation_input_tokens')
  })

  it('缺失/0 值安全：不覆盖、不 NaN（用例 19）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-9', 'deepseek-chat', 'Hello'),
        {
          ...textChunk('chatcmpl-9', 'deepseek-chat', undefined, 'stop'),
          usage: { prompt_tokens: 10, completion_tokens: 4, prompt_cache_hit_tokens: 0 },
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
    // 0 值不算缓存命中（extractCacheTokens 要求 > 0）
    expect(text).not.toContain('cache_read_input_tokens')
    expect(text).toContain('"input_tokens":10')
    expect(text).toContain('"output_tokens":4')
  })

  it('usageCacheFields 自定义覆盖生效（用例 20）', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-10', 'deepseek-chat', 'Hello'),
        {
          ...textChunk('chatcmpl-10', 'deepseek-chat', undefined, 'stop'),
          usage: { prompt_tokens: 10, completion_tokens: 4, my_cache_read: 5 },
        },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      usageCacheFields: { read: ['my_cache_read'] },
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody(),
      }),
    )
    const text = await resp.text()
    expect(text).toContain('"cache_read_input_tokens":5')
  })

  it('缺少 id/model 的首个 SSE chunk 仍生成稳定 message_start', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        {
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'fallback' }, finish_reason: null }],
        },
        {
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage: { prompt_tokens: 3, completion_tokens: 1 },
        },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const response = await shim(new Request('http://placeholder/v1/messages', {
      method: 'POST',
      body: anthropicStreamBody(),
    }))
    const text = await response.text()
    expect(text).toContain('"type":"message_start"')
    expect(text).toContain('"model":"deepseek-chat"')
    expect(text).toContain('"text":"fallback"')
  })

  it('首个 tool chunk 缺少 id 时保持回退 tool id 并完成工具块', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        {
          object: 'chat.completion.chunk',
          choices: [{
            index: 0,
            delta: { tool_calls: [{ index: 0, function: { name: 'lookup', arguments: '{"q":"x"}' } }] },
            finish_reason: null,
          }],
        },
        {
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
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

    const response = await shim(new Request('http://placeholder/v1/messages', {
      method: 'POST',
      body: anthropicStreamBody(),
    }))
    const text = await response.text()
    expect(text).toContain('"type":"tool_use"')
    expect(text).toContain('"id":"call_0"')
    expect(text).toContain('"stop_reason":"tool_use"')
  })

  it('usage-only chunk 不会丢失前一 chunk 的 stop_reason 和 usage', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        {
          id: 'chatcmpl-usage-only',
          model: 'deepseek-chat',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }],
        },
        {
          id: 'chatcmpl-usage-only',
          model: 'deepseek-chat',
          object: 'chat.completion.chunk',
          choices: [],
          usage: { prompt_tokens: 8, completion_tokens: 2 },
        },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const response = await shim(new Request('http://placeholder/v1/messages', {
      method: 'POST',
      body: anthropicStreamBody(),
    }))
    const parsedEvents = (await response.text())
      .split('\n')
      .filter(line => line.startsWith('data: '))
      .map(line => JSON.parse(line.slice(6)))
    const messageDelta = parsedEvents.find(event => event.type === 'message_delta')
    expect(messageDelta?.delta?.stop_reason).toBe('end_turn')
    expect(messageDelta?.usage).toEqual({ input_tokens: 8, output_tokens: 2 })
  })

  it('重复 finish_reason 只产生一个结束事件', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
      body: sse([
        textChunk('chatcmpl-repeat-finish', 'deepseek-chat', 'ok', 'stop'),
        textChunk('chatcmpl-repeat-finish', 'deepseek-chat', undefined, 'stop'),
        { id: 'chatcmpl-repeat-finish', model: 'deepseek-chat', choices: [], usage: { prompt_tokens: 4, completion_tokens: 1 } },
      ]),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({ baseURL: `${mock.url}/v1`, apiKey: 'test-key' })
    const shim = createOpenAIFetchAdapter({ adapter })
    const response = await shim(new Request('http://placeholder/v1/messages', {
      method: 'POST',
      body: anthropicStreamBody(),
    }))
    const events = (await response.text())
      .split('\n')
      .filter(line => line.startsWith('data: '))
      .map(line => JSON.parse(line.slice(6)))
    expect(events.filter(event => event.type === 'message_delta')).toHaveLength(1)
  })
  it('非流式：reasoning_content → thinking 块 + cache 字段回译', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-11',
        object: 'chat.completion',
        model: 'deepseek-chat',
        choices: [
          {
            index: 0,
            message: { role: 'assistant', content: 'Answer', reasoning_content: 'thinking...' },
            finish_reason: 'stop',
          },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 4,
          prompt_cache_hit_tokens: 6,
          prompt_cache_miss_tokens: 4,
        },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      thinkingMode: 'reasoning_effort',
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({ stream: false, thinking: { type: 'enabled', budget_tokens: 2048 } }),
      }),
    )
    const parsed = JSON.parse(await resp.text())
    // 疑点 3：非流式 thinking 块 signature 一致回译（sendNonStreaming 发 signature:''，Anthropic JSON 原样携带）
    expect(parsed.content[0]).toEqual({ type: 'thinking', thinking: 'thinking...', signature: '' })
    expect(parsed.content[1]).toEqual({ type: 'text', text: 'Answer' })
    expect(parsed.usage).toEqual({
      input_tokens: 4,
      output_tokens: 4,
      cache_read_input_tokens: 6,
    })
    const report = getCacheObservationReport()
    expect(report.requests).toHaveLength(1)
    expect(report.usages).toHaveLength(1)
    expect(report.usages[0]?.reportedHitTokens).toBe(6)
  })

  it('显式 usageCacheFields.creation 开启缓存写入统计:input 扣减后三者求和仍等于 prompt_tokens', async () => {
    const mock = await startMockServer(() => ({
      status: 200,
      body: JSON.stringify({
        id: 'chatcmpl-12',
        object: 'chat.completion',
        model: 'gateway-model',
        choices: [
          { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' },
        ],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 2,
          prompt_cache_hit_tokens: 6,
          prompt_cache_miss_tokens: 4,
        },
      }),
    }))
    servers.push(mock)

    const adapter = new OpenAICompatibleAdapter({
      baseURL: `${mock.url}/v1`,
      apiKey: 'test-key',
      // 确认网关的 miss 字段确实代表「缓存写入」时显式开启
      usageCacheFields: { creation: ['prompt_cache_miss_tokens'] },
    })
    const shim = createOpenAIFetchAdapter({ adapter })

    const resp = await shim(
      new Request('http://placeholder/v1/messages', {
        method: 'POST',
        body: anthropicStreamBody({ stream: false }),
      }),
    )
    const parsed = JSON.parse(await resp.text())
    const report = getCacheObservationReport()
    expect(report.requests).toHaveLength(1)
    expect(report.usages).toHaveLength(1)
    expect(report.usages[0]?.source).toBe('non-stream')
    expect(report.usages[0]?.reportedHitTokens).toBe(6)
    expect(parsed.usage).toEqual({
      input_tokens: 0, // 10 − 6 read − 4 creation
      output_tokens: 2,
      cache_read_input_tokens: 6,
      cache_creation_input_tokens: 4,
    })
    const { input_tokens, cache_read_input_tokens, cache_creation_input_tokens } = parsed.usage
    expect(input_tokens + cache_read_input_tokens + cache_creation_input_tokens).toBe(10)
  })
})
