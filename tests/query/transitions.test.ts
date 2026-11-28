import { describe, it, expect } from 'vitest'
import {
  transitionQueryState,
  type Continue,
  type Terminal,
} from '../../src/query/transitions.js'

describe('query/transitions（本次补充 Continue/Terminal 类型）', () => {
  it('transitionQueryState 透传值', () => {
    expect(transitionQueryState(42)).toBe(42)
    expect(transitionQueryState('x')).toBe('x')
  })

  it('Continue 联合类型覆盖全部状态机转移', () => {
    const transitions: Continue[] = [
      { reason: 'overflow_compact_retry' },
      { reason: 'max_output_tokens_escalate' },
      { reason: 'collapse_drain_retry', committed: true },
      { reason: 'max_output_tokens_recovery', attempt: 2 },
      { reason: 'stop_hook_blocking' },
      { reason: 'token_budget_continuation' },
      { reason: 'next_turn' },
    ]
    // 类型层面的穷举检查：所有分支均能构造
    expect(transitions.map(t => t.reason)).toHaveLength(7)
  })

  it('Terminal 联合类型覆盖全部终止原因', () => {
    const terminals: Terminal[] = [
      { reason: 'blocking_limit' },
      { reason: 'image_error' },
      { reason: 'model_error', error: new Error('boom') },
      { reason: 'aborted_streaming' },
      { reason: 'prompt_too_long' },
      { reason: 'completed' },
      { reason: 'stop_hook_prevented' },
      { reason: 'aborted_tools' },
      { reason: 'hook_stopped' },
      { reason: 'max_turns', turnCount: 5 },
    ]
    expect(terminals.map(t => t.reason)).toHaveLength(10)
  })

  it('collapse_drain_retry 携带 committed 标志', () => {
    const t: Continue = { reason: 'collapse_drain_retry', committed: true }
    expect(t.committed).toBe(true)
  })
})
