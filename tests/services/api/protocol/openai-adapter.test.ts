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
    expect(messages[0]).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'before' }] })
    expect(messages[1]).toMatchObject({ role: 'tool', tool_call_id: 'call_1', content: '[tool error] 42' })
    expect(messages[2]).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'after' }] })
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