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