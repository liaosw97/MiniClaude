// tests/bridge/inboundAttachments.test.ts
// 覆盖第 14 轮 resolveAndPrepend stub 行为修正：
// 旧 stub 返回 [] 会清空 prompt，新 stub 返回 content 原样（对齐参考无附件行为）
import { describe, it, expect } from 'vitest'
import { resolveAndPrepend } from '../../src/bridge/inboundAttachments'

describe('resolveAndPrepend（bridge 附件解析 stub）', () => {
  it('返回 content 原样（不返回 [] 清空 prompt）', async () => {
    const content = 'user input'
    expect(await resolveAndPrepend({}, content)).toBe(content)
  })

  it('字符串 content 透传', async () => {
    expect(await resolveAndPrepend({ type: 'user', message: { content: 'hi' } }, 'hi')).toBe('hi')
  })

  it('数组 content 透传（引用不变）', async () => {
    const arr = [{ type: 'text', text: 'a' }]
    expect(await resolveAndPrepend({}, arr)).toBe(arr)
  })

  it('null content 透传', async () => {
    expect(await resolveAndPrepend({}, null)).toBeNull()
  })
})
