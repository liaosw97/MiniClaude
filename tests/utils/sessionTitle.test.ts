// tests/utils/sessionTitle.test.ts
import { describe, it, expect } from 'vitest'
import { extractConversationText } from '../../src/utils/sessionTitle'
import type { Message } from '../../src/types/message'

function m(overrides: Record<string, unknown>): Message {
  return overrides as unknown as Message
}

describe('extractConversationText', () => {
  it('提取 user/assistant 的字符串 content', () => {
    const text = extractConversationText([
      m({ type: 'user', message: { content: '你好' } }),
      m({ type: 'assistant', message: { content: '回复' } }),
    ])
    expect(text).toContain('你好')
    expect(text).toContain('回复')
  })

  it('跳过 meta 消息（isMeta: true）', () => {
    const text = extractConversationText([
      m({ type: 'user', message: { content: 'real' } }),
      m({ type: 'user', message: { content: 'meta' }, isMeta: true }),
    ])
    expect(text).toContain('real')
    expect(text).not.toContain('meta')
  })

  it('跳过非 human origin（系统/工具消息）', () => {
    const text = extractConversationText([
      m({ type: 'user', message: { content: 'human' } }),
      m({ type: 'user', message: { content: 'tool' }, origin: { kind: 'tool' } }),
    ])
    expect(text).toContain('human')
    expect(text).not.toContain('tool')
  })

  it('从数组 content 提取 text 块', () => {
    const text = extractConversationText([
      m({
        type: 'assistant',
        message: {
          content: [
            { type: 'thinking', thinking: 'skip me' },
            { type: 'text', text: 'keep me' },
          ],
        },
      }),
    ])
    expect(text).toContain('keep me')
    expect(text).not.toContain('skip me')
  })

  it('跳过 system/tool_use_summary 等非 user/assistant 类型', () => {
    const text = extractConversationText([
      m({ type: 'system', message: { content: 'sys' } }),
      m({ type: 'user', message: { content: 'only me' } }),
    ])
    expect(text).not.toContain('sys')
    expect(text).toContain('only me')
  })
})
