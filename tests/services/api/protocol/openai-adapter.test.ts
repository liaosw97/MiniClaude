import { describe, it, expect, vi } from 'vitest'
import OpenAI from 'openai'
import { OpenAICompatibleAdapter } from 'src/services/api/protocol/openai-adapter'
import type { AdapterRequest } from 'src/services/api/protocol/types'

function createAdapter() {
  return new OpenAICompatibleAdapter({
    baseURL: 'https://api.deepseek.com',
    apiKey: 'test-key',
    modelMapping: { 'claude-sonnet-4-20250514': 'deepseek-chat' },
  })
}

describe('OpenAICompatibleAdapter message conversion', () => {
  it('should convert system messages', () => {
    const adapter = createAdapter()
    const req: AdapterRequest = {
      model: 'claude-sonnet-4-20250514',
      messages: [],
      system: ['You are a helpful assistant.'],
      tools: [],
      maxTokens: 1000,
      stream: true,
    }
    const messages = (adapter as any).toOpenAIMessages(req)
    expect(messages[0]).toMatchObject({ role: 'system', content: 'You are a helpful assistant.' })
  })

  it('should convert user messages with text content', () => {
    const adapter = createAdapter()
    const req: AdapterRequest = {
      model: 'claude-sonnet-4-20250514',
      messages: [{ role: 'user', content: [{ type: 'text', text: 'Hello' }] }],
      system: [],
      tools: [],
      maxTokens: 1000,
      stream: true,
    }
    const messages = (adapter as any).toOpenAIMessages(req)
    const userMsg = messages.find(m => m.role === 'user')
    expect(userMsg).toBeDefined()
  })

  it('should convert tool_result to role:"tool" message (not user text)', () => {
    const adapter = createAdapter()
    const req: AdapterRequest = {
      model: 'claude-sonnet-4-20250514',
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              toolUseId: 'call_1',
              content: [{ type: 'text', text: '42' }],
            },
          ],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 1000,
      stream: true,
    }
    const messages = (adapter as any).toOpenAIMessages(req)
    // 纯工具结果：只产出一条 role:"tool" 消息，不产空 user 消息
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({
      role: 'tool',
      tool_call_id: 'call_1',
      content: '42',
    })
  })

  it('should keep text/tool_result ordering with flush', () => {
    const adapter = createAdapter()
    const req: AdapterRequest = {
      model: 'claude-sonnet-4-20250514',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'before' },
            {
              type: 'tool_result',
              toolUseId: 'call_1',
              content: [{ type: 'text', text: '42' }],
              isError: true,
            },
            { type: 'text', text: 'after' },
          ],
        },
      ],
      system: [],
      tools: [],
      maxTokens: 1000,
      stream: true,
    }
    const messages = (adapter as any).toOpenAIMessages(req)
    expect(messages).toHaveLength(3)
    // 单文本块降级为字符串形态（多块/含 image_url 时仍为 parts 数组）
    expect(messages[0]).toMatchObject({ role: 'user', content: 'before' })
    expect(messages[1]).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: '[tool error] 42' })
    expect(messages[2]).toMatchObject({ role: 'user', content: 'after' })
  })

  it('should convert assistant messages with tool calls', () => {
    const adapter = createAdapter()
    const req: AdapterRequest = {
      model: 'claude-sonnet-4-20250514',
      messages: [{
        role: 'assistant',
        content: [
          { type: 'text', text: 'Let me search' },
          { type: 'tool_use', id: 'call_1', name: 'search', input: { q: 'test' } },
        ],
      }],
      system: [],
      tools: [],
      maxTokens: 1000,
      stream: true,
    }
    const messages = (adapter as any).toOpenAIMessages(req)
    const assistantMsg = messages.find(m => m.role === 'assistant')
    expect(assistantMsg).toBeDefined()
    expect(assistantMsg.tool_calls).toBeDefined()
    expect(assistantMsg.tool_calls[0].function.name).toBe('search')
  })

  it('should strip thinking blocks from assistant messages', () => {
    const adapter = createAdapter()
    const req: AdapterRequest = {
      model: 'claude-sonnet-4-20250514',
      messages: [{
        role: 'assistant',
        content: [
          { type: 'text', text: 'Answer' },
          { type: 'thinking', thinking: 'thinking...', signature: 'sig' },
        ],
      }],
      system: [],
      tools: [],
      maxTokens: 1000,
      stream: true,
    }
    const messages = (adapter as any).toOpenAIMessages(req)
    const assistantMsg = messages.find(m => m.role === 'assistant')
    expect(assistantMsg.content).toBe('Answer')
  })

  it('should map model names using modelMapping', () => {
    const adapter = createAdapter()
    const mapped = (adapter as any).mapModel('claude-sonnet-4-20250514')
    expect(mapped).toBe('deepseek-chat')
  })

  it('should pass through unmapped model names', () => {
    const adapter = createAdapter()
    const mapped = (adapter as any).mapModel('unknown-model')
    expect(mapped).toBe('unknown-model')
  })

  it('should convert tools to OpenAI format', () => {
    const adapter = createAdapter()
    const tool = (adapter as any).toOpenAITool({
      name: 'search',
      description: 'Search the web',
      inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
    })
    expect(tool.type).toBe('function')
    expect(tool.function.name).toBe('search')
    expect(tool.function.description).toBe('Search the web')
  })
})
// ---------------------------------------------------------------------------
// #9 剩余小项回归
// ---------------------------------------------------------------------------

describe('#9 剩余小项', () => {
  function req(messages: AdapterRequest['messages']): AdapterRequest {
    return {
      model: 'claude-sonnet-4-20250514',
      messages,
      system: [],
      tools: [],
      maxTokens: 1000,
      stream: true,
    }
  }

  it('user 单文本块降级为字符串，多文本块仍为 parts 数组', () => {
    const adapter = createAdapter()
    const single = (adapter as any).toOpenAIMessages(
      req([{ role: 'user', content: [{ type: 'text', text: 'hello' }] }]),
    )
    expect(single[0]).toEqual({ role: 'user', content: 'hello' })

    const multi = (adapter as any).toOpenAIMessages(
      req([
        {
          role: 'user',
          content: [
            { type: 'text', text: 'a' },
            { type: 'text', text: 'b' },
          ],
        },
      ]),
    )
    expect(multi[0]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'a' },
        { type: 'text', text: 'b' },
      ],
    })
  })

  it('getDefaultModel 未配置 defaultModel 时返回空串（不再兜底 deepseek-chat）', () => {
    const adapter = createAdapter()
    expect(adapter.getDefaultModel('sonnet')).toBe('')
    // modelMapping 命中时仍优先返回映射值
    expect(adapter.getDefaultModel('sonnet')).not.toBe('deepseek-chat')

    const withDefault = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com/v1',
      apiKey: 'k',
      defaultModel: 'qwen-plus',
    })
    expect(withDefault.getDefaultModel('sonnet')).toBe('qwen-plus')
  })

  it('非流式 tool_use 参数 JSON 非法 → 回退 {}（与流式 normalizeContentFromAPI 一致）', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            id: 'chatcmpl-bad-args',
            object: 'chat.completion',
            created: 1,
            model: 'deepseek-chat',
            choices: [
              {
                index: 0,
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: null,
                  tool_calls: [
                    {
                      id: 'call_1',
                      type: 'function',
                      function: { name: 'search', arguments: '{"q": ' },
                    },
                  ],
                },
              },
            ],
            usage: { prompt_tokens: 3, completion_tokens: 2 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
    )
    const adapter = new OpenAICompatibleAdapter({
      baseURL: 'https://api.example.com/v1',
      apiKey: 'k',
      fetch: fetchMock as unknown as typeof fetch,
    })
    const resp = await adapter.sendNonStreaming(req([
      { role: 'user', content: [{ type: 'text', text: 'hi' }] },
    ]))
    const toolUse = resp.message.content.find(b => b.type === 'tool_use')
    expect(toolUse).toMatchObject({ type: 'tool_use', id: 'call_1', name: 'search' })
    // 不得再产出 { raw: '...' } 形状（模型会拿到错误参数）
    expect((toolUse as { input: unknown }).input).toEqual({})
  })
})
