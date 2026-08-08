// tests/utils/codex-fetch-adapter.test.ts
import { describe, it, expect } from 'vitest'
import { convertToOpenAIMessage } from '../../src/utils/codex-fetch-adapter'
import type { Message } from '../../src/types/message'

function msg(overrides: Record<string, unknown>): Message {
  return overrides as unknown as Message
}

describe('convertToOpenAIMessage', () => {
  it('字符串 content 直接透传', () => {
    const out = convertToOpenAIMessage(msg({ role: 'human', content: 'hello' }))
    expect(out).toEqual({ role: 'user', content: 'hello' })
  })

  it('human → user、assistant → assistant', () => {
    expect(convertToOpenAIMessage(msg({ role: 'human', content: 'x' })).role).toBe('user')
    expect(convertToOpenAIMessage(msg({ role: 'assistant', content: 'x' })).role).toBe('assistant')
  })

  it('text 块转 OpenAI text 格式', () => {
    const out = convertToOpenAIMessage(
      msg({
        role: 'human',
        content: [{ type: 'text', text: 'see this' }],
      }),
    )
    expect(out.content).toEqual([{ type: 'text', text: 'see this' }])
  })

  it('base64 image 块转 image_url（data URL 拼装 media_type/data）', () => {
    const out = convertToOpenAIMessage(
      msg({
        role: 'human',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: 'image/png',
              data: 'AAAA',
            },
          },
        ],
      }),
    )
    expect(out.content).toEqual([
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,AAAA' },
      },
    ])
  })

  it('image 块缺 media_type/data 时兜底（不抛错）', () => {
    const out = convertToOpenAIMessage(
      msg({
        role: 'human',
        content: [{ type: 'image', source: { type: 'base64' } }],
      }),
    )
    const block = out.content as Array<{ image_url?: { url: string } }>
    expect(block[0]!.image_url!.url).toBe('data:image/jpeg;base64,')
  })
})
