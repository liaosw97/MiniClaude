// tests/services/compact/reactiveCompact.test.ts
// 覆盖第 30 轮 reactiveCompact stub 导出（ant-only 移除后行为）
import { describe, it, expect } from 'vitest'
import {
  runReactiveCompact,
  isReactiveOnlyMode,
  isReactiveCompactEnabled,
  isWithheldPromptTooLong,
  isWithheldMediaSizeError,
  reactiveCompactOnPromptTooLong,
  tryReactiveCompact,
} from '../../../src/services/compact/reactiveCompact'

describe('reactiveCompact（stub，ant-only 功能移除）', () => {
  it('runReactiveCompact 透传输入', async () => {
    const input = { a: 1 }
    expect(await runReactiveCompact(input)).toBe(input)
  })

  it('reactive 模式与开关均为 false（外部构建永不触发）', () => {
    expect(isReactiveOnlyMode()).toBe(false)
    expect(isReactiveCompactEnabled()).toBe(false)
  })

  it('withheld 判定恒 false', () => {
    expect(isWithheldPromptTooLong({})).toBe(false)
    expect(isWithheldMediaSizeError({})).toBe(false)
  })

  it('reactiveCompactOnPromptTooLong 返回 exhausted 失败结果', async () => {
    const r = await reactiveCompactOnPromptTooLong([], {}, {})
    expect(r).toEqual({ ok: false, reason: 'exhausted' })
  })

  it('tryReactiveCompact 返回 undefined（不触发 compact）', async () => {
    expect(await tryReactiveCompact({})).toBeUndefined()
  })
})
