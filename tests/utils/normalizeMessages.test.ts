// tests/utils/normalizeMessages.test.ts
// 覆盖第 15 轮 messages.ts 清零涉及的核心消息规范化逻辑
import { describe, it, expect } from 'vitest'
import { normalizeMessages } from '../../src/utils/messages'
import type { Message } from '../../src/types/message'

function userMsg(overrides: Record<string, unknown> = {}): Message {
  return {
    type: 'user',
    message: { content: 'hello' },
    isMeta: false,
    timestamp: 't1',
    uuid: 'uuid-user-1',
    ...overrides,
  } as unknown as Message
}

function assistantMsg(overrides: Record<string, unknown> = {}): Message {
  return {
    type: 'assistant',
    message: {
      content: [{ type: 'text', text: 'reply' }],
    },
    timestamp: 't2',
    uuid: 'uuid-asst-1',
    isMeta: false,
    ...overrides,
  } as unknown as Message
}

describe('normalizeMessages', () => {
  it('user 字符串 content 转为 text 块', () => {
    const [out] = normalizeMessages([userMsg()])
    expect(out.type).toBe('user')
    const content = (out as { message: { content: Array<{ type: string; text?: string }> } }).message.content
    expect(content).toEqual([{ type: 'text', text: 'hello' }])
  })

  it('单块 assistant 消息不拆分、uuid 不变', () => {
    const msg = assistantMsg()
    const [out] = normalizeMessages([msg])
    expect(out.type).toBe('assistant')
    expect(out.uuid).toBe('uuid-asst-1')
  })

  it('多 content block 的 assistant 消息拆分为多条并派生新 UUID', () => {
    const msg = assistantMsg({
      message: {
        content: [
          { type: 'text', text: 'a' },
          { type: 'text', text: 'b' },
          { type: 'tool_use', id: 'tu1', name: 'Read', input: {} },
        ],
      },
    })
    const out = normalizeMessages([msg])
    expect(out).toHaveLength(3)
    // isNewChain 激活 → 后续消息 uuid 派生（不等于原 uuid）
    expect(out[0]!.uuid).not.toBe('uuid-asst-1')
    // 每条只含一个 content block
    for (const m of out) {
      const content = (m as { message: { content: unknown[] } }).message.content
      expect(content).toHaveLength(1)
    }
  })

  it('多块 user 消息拆分后每条单块', () => {
    const msg = userMsg({
      message: {
        content: [
          { type: 'text', text: 'q1' },
          { type: 'text', text: 'q2' },
        ],
      },
    })
    const out = normalizeMessages([msg])
    expect(out).toHaveLength(2)
  })

  it('system/attachment/progress 消息透传', () => {
    const system = { type: 'system', subtype: 'informational', message: { content: 's' } } as unknown as Message
    const attachment = { type: 'attachment', attachment: { type: 'file' } } as unknown as Message
    const progress = { type: 'progress', data: { type: 'bash_progress' } } as unknown as Message
    const out = normalizeMessages([system, attachment, progress])
    expect(out.map(m => m.type)).toEqual(['system', 'attachment', 'progress'])
  })

  it('空输入返回空数组', () => {
    expect(normalizeMessages([])).toEqual([])
  })
})
