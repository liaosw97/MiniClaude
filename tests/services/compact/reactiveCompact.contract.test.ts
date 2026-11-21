// tests/services/compact/reactiveCompact.contract.test.ts
//
// 契约测试：src/query.ts 与 src/commands/compact/compact.ts 对 reactiveCompact
// 的调用点反推出的导出/返回形状。stub 可以一直“不生效”，但不能悄悄改形状——
// 改形状会让 feature 打开时的实现无法接上（见计划 §6.1 契约表）。
//
// 注意：tsconfig 不包含 tests/，所以这里断言的是运行期契约；
// 类型级契约由 `npx tsc --noEmit` 对 src 侧调用点保证。
import { describe, expect, it } from 'vitest'
import {
  isReactiveCompactEnabled,
  isReactiveOnlyMode,
  isWithheldMediaSizeError,
  isWithheldPromptTooLong,
  reactiveCompactOnPromptTooLong,
  runReactiveCompact,
  tryReactiveCompact,
} from '../../../src/services/compact/reactiveCompact'

describe('reactiveCompact 导出契约', () => {
  it('exposes every member the call sites destructure', () => {
    for (const member of [
      isReactiveCompactEnabled,
      isReactiveOnlyMode,
      isWithheldMediaSizeError,
      isWithheldPromptTooLong,
      reactiveCompactOnPromptTooLong,
      runReactiveCompact,
      tryReactiveCompact,
    ]) {
      expect(typeof member).toBe('function')
    }
  })

  it('boolean gates used by query.ts / commands/compact stay false in external builds', () => {
    expect(isReactiveCompactEnabled()).toBe(false)
    expect(isReactiveOnlyMode()).toBe(false)
    expect(isWithheldPromptTooLong({ type: 'assistant' })).toBe(false)
    expect(isWithheldMediaSizeError({ type: 'assistant' })).toBe(false)
  })

  it('tryReactiveCompact resolves to undefined (query.ts compares against undefined)', async () => {
    // query.ts: `let compacted = reactiveCompact ? await tryReactiveCompact({...}) : undefined`
    // 然后 `if (compacted === undefined && isWithheld413 ...)` → 必须用 undefined 表示“未压缩”
    await expect(tryReactiveCompact({})).resolves.toBeUndefined()
  })

  it('reactiveCompactOnPromptTooLong reports an exhausted outcome, not a throw', async () => {
    const outcome = await reactiveCompactOnPromptTooLong([], {}, {})
    expect(outcome.ok).toBe(false)
    expect(outcome.reason).toBe('exhausted')
  })

  it('runReactiveCompact passes messages through unchanged', async () => {
    const messages = [{ role: 'user', content: 'hi' }]
    await expect(runReactiveCompact(messages)).resolves.toBe(messages)
  })
})
