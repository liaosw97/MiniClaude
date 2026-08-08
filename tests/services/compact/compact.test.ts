// tests/services/compact/compact.test.ts
// 覆盖第 30 轮 compact.ts 清零涉及的 strip 逻辑
import { describe, it, expect } from 'vitest'
import {
  stripImagesFromMessages,
  stripReinjectedAttachments,
} from '../../../src/services/compact/compact'
import type { Message } from '../../../src/types/message'

function userMsg(content: unknown): Message {
  return { type: 'user', message: { content }, isMeta: false, timestamp: '' } as unknown as Message
}

function assistantMsg(): Message {
  return { type: 'assistant', message: { content: [{ type: 'text', text: 'x' }] } } as unknown as Message
}

describe('stripImagesFromMessages', () => {
  it('image/document 块替换为 [image]/[document] 文本', () => {
    const [out] = stripImagesFromMessages([
      userMsg([
        { type: 'text', text: 'keep' },
        { type: 'image', source: { type: 'base64', data: 'x' } },
        { type: 'document', source: { type: 'base64', data: 'x' } },
      ]),
    ])
    const content = (out as { message: { content: Array<{ type: string; text: string }> } }).message.content
    expect(content).toEqual([
      { type: 'text', text: 'keep' },
      { type: 'text', text: '[image]' },
      { type: 'text', text: '[document]' },
    ])
  })

  it('嵌套在 tool_result content 内的媒体也被剥离', () => {
    const [out] = stripImagesFromMessages([
      userMsg([
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: [
            { type: 'text', text: 'a' },
            { type: 'image', source: { type: 'base64', data: 'y' } },
          ],
        },
      ]),
    ])
    const toolContent = (out as { message: { content: Array<{ content: Array<{ type: string; text: string }> }> } })
      .message.content[0]!.content
    expect(toolContent).toEqual([
      { type: 'text', text: 'a' },
      { type: 'text', text: '[image]' },
    ])
  })

  it('无媒体块的消息原样返回（同一对象引用）', () => {
    const msg = userMsg([{ type: 'text', text: 'only text' }])
    const [out] = stripImagesFromMessages([msg])
    expect(out).toBe(msg)
  })

  it('非 user 消息不被触碰', () => {
    const msg = assistantMsg()
    const [out] = stripImagesFromMessages([msg])
    expect(out).toBe(msg)
  })

  it('字符串 content 的 user 消息原样返回', () => {
    const msg = { type: 'user', message: { content: 'plain' }, isMeta: false } as unknown as Message
    const [out] = stripImagesFromMessages([msg])
    expect(out).toBe(msg)
  })
})

describe('stripReinjectedAttachments', () => {
  it('EXPERIMENTAL_SKILL_SEARCH 关闭时 no-op（原样返回）', () => {
    const msg = { type: 'attachment', attachment: { type: 'skill_discovery' } } as unknown as Message
    const out = stripReinjectedAttachments([msg])
    expect(out).toHaveLength(1)
    expect(out[0]).toBe(msg)
  })
})
