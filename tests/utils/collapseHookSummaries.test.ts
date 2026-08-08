// tests/utils/collapseHookSummaries.test.ts
import { describe, it, expect } from 'vitest'
import { collapseHookSummaries } from '../../src/utils/collapseHookSummaries'
import type { SystemStopHookSummaryMessage } from '../../src/types/message'

function hookSummary(overrides: Partial<SystemStopHookSummaryMessage> = {}): SystemStopHookSummaryMessage {
  return {
    type: 'system',
    subtype: 'stop_hook_summary',
    hookCount: 1,
    hookInfos: [],
    hookErrors: [],
    preventedContinuation: false,
    hasOutput: false,
    level: 'info',
    ...overrides,
  } as SystemStopHookSummaryMessage
}

function plainMessage(): SystemStopHookSummaryMessage {
  return { type: 'user', subtype: '', message: { content: 'plain' } } as unknown as SystemStopHookSummaryMessage
}

describe('collapseHookSummaries', () => {
  it('空输入返回空数组', () => {
    expect(collapseHookSummaries([])).toEqual([])
  })

  it('单条 summary 原样返回（不合并）', () => {
    const single = hookSummary({ hookLabel: 'PostToolUse', hookCount: 1 })
    expect(collapseHookSummaries([single])).toEqual([single])
  })

  it('多条同 label 连续 summary 合并：计数求和、错误/信息合并、布尔取 OR', () => {
    const a = hookSummary({
      hookLabel: 'PostToolUse',
      hookCount: 2,
      hookInfos: [{ toolName: 'Read' }],
      hookErrors: ['err-a'],
      preventedContinuation: false,
      hasOutput: false,
      totalDurationMs: 10,
    })
    const b = hookSummary({
      hookLabel: 'PostToolUse',
      hookCount: 3,
      hookInfos: [{ toolName: 'Edit' }],
      hookErrors: ['err-b'],
      preventedContinuation: true,
      hasOutput: true,
      totalDurationMs: 40,
    })
    const result = collapseHookSummaries([a, b])
    expect(result).toHaveLength(1)
    const merged = result[0] as SystemStopHookSummaryMessage
    expect(merged.hookCount).toBe(5)
    expect(merged.hookInfos).toEqual([{ toolName: 'Read' }, { toolName: 'Edit' }])
    expect(merged.hookErrors).toEqual(['err-a', 'err-b'])
    expect(merged.preventedContinuation).toBe(true)
    expect(merged.hasOutput).toBe(true)
    // 并行工具调用耗时重叠，取 max 最接近墙钟
    expect(merged.totalDurationMs).toBe(40)
  })

  it('totalDurationMs 缺失时按 0 参与 max', () => {
    const a = hookSummary({ hookLabel: 'PostToolUse', totalDurationMs: undefined })
    const b = hookSummary({ hookLabel: 'PostToolUse', totalDurationMs: 25 })
    const result = collapseHookSummaries([a, b])
    expect(result).toHaveLength(1)
    expect((result[0] as SystemStopHookSummaryMessage).totalDurationMs).toBe(25)
  })

  it('不同 label 的相邻 summary 不合并', () => {
    const a = hookSummary({ hookLabel: 'PostToolUse', hookCount: 1 })
    const b = hookSummary({ hookLabel: 'PreToolUse', hookCount: 1 })
    const result = collapseHookSummaries([a, b])
    expect(result).toHaveLength(2)
  })

  it('同 label 被其它消息隔开时不合并', () => {
    const a = hookSummary({ hookLabel: 'PostToolUse', hookCount: 1 })
    const mid = plainMessage()
    const c = hookSummary({ hookLabel: 'PostToolUse', hookCount: 1 })
    const result = collapseHookSummaries([a, mid, c])
    expect(result).toHaveLength(3)
  })

  it('非 summary 消息透传且位置保持', () => {
    const mid = plainMessage()
    const a = hookSummary({ hookLabel: 'PostToolUse', hookCount: 1 })
    const result = collapseHookSummaries([mid, a])
    expect(result).toHaveLength(2)
    expect(result[0]).toBe(mid)
    expect(result[1]).toBe(a)
  })
})
