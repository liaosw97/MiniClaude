// tests/utils/ccrSession.test.ts
import { describe, it, expect } from 'vitest'
import { ExitPlanModeScanner } from '../../src/utils/ultraplan/ccrSession'
import type { SDKMessage } from '../../src/entrypoints/sdk/coreTypes.generated'

function assistantWithToolUse(id: string): SDKMessage {
  return {
    type: 'assistant',
    message: {
      content: [
        { type: 'tool_use', id, name: 'ExitPlanMode', input: { plan: 'x' } },
      ],
    },
  } as unknown as SDKMessage
}

function userWithToolResult(id: string, opts: { isError?: boolean; text?: string } = {}): SDKMessage {
  return {
    type: 'user',
    message: {
      content: [
        {
          type: 'tool_result',
          tool_use_id: id,
          is_error: opts.isError ?? false,
          content: [{ type: 'text', text: opts.text ?? '' }],
        },
      ],
    },
  } as unknown as SDKMessage
}

function resultMessage(subtype: string): SDKMessage {
  return { type: 'result', subtype } as unknown as SDKMessage
}

describe('ExitPlanModeScanner', () => {
  it('tool_use 后无 tool_result → pending', () => {
    const s = new ExitPlanModeScanner()
    expect(s.ingest([assistantWithToolUse('id-1')])).toMatchObject({ kind: 'pending' })
    expect(s.hasPendingPlan).toBe(true)
  })

  it('tool_result 无错误 → approved（提取 Approved Plan 标记后文本）', () => {
    const s = new ExitPlanModeScanner()
    s.ingest([assistantWithToolUse('id-1')])
    const r = s.ingest([
      userWithToolResult('id-1', { text: '## Approved Plan:\nbuild the thing' }),
    ])
    expect(r).toEqual({ kind: 'approved', plan: 'build the thing' })
    expect(s.hasPendingPlan).toBe(false)
  })

  it('edited plan 标记同样被识别', () => {
    const s = new ExitPlanModeScanner()
    s.ingest([assistantWithToolUse('id-1')])
    const r = s.ingest([
      userWithToolResult('id-1', {
        text: '## Approved Plan (edited by user):\nplan B',
      }),
    ])
    expect(r).toMatchObject({ kind: 'approved', plan: 'plan B' })
  })

  it('tool_result is_error + 含 teleport sentinel → teleport', () => {
    const s = new ExitPlanModeScanner()
    s.ingest([assistantWithToolUse('id-1')])
    const r = s.ingest([
      userWithToolResult('id-1', {
        isError: true,
        text: '__ULTRAPLAN_TELEPORT_LOCAL__\ncome back',
      }),
    ])
    expect(r).toMatchObject({ kind: 'teleport', plan: 'come back' })
  })

  it('tool_result is_error 无 sentinel → rejected，rejectCount 计数', () => {
    const s = new ExitPlanModeScanner()
    s.ingest([assistantWithToolUse('id-1')])
    const r = s.ingest([userWithToolResult('id-1', { isError: true, text: 'nope' })])
    expect(r).toMatchObject({ kind: 'rejected', id: 'id-1' })
    expect(s.rejectCount).toBe(1)
  })

  it('approved 优先级高于同批 terminated（用户批准后远端崩溃）', () => {
    const s = new ExitPlanModeScanner()
    s.ingest([assistantWithToolUse('id-1')])
    const r = s.ingest([
      userWithToolResult('id-1', { text: '## Approved Plan:\nwin' }),
      resultMessage('error_during_execution'),
    ])
    expect(r).toMatchObject({ kind: 'approved' })
  })

  it('error subtype 的 result 消息 → terminated', () => {
    const s = new ExitPlanModeScanner()
    const r = s.ingest([resultMessage('error_max_turns')])
    expect(r).toMatchObject({ kind: 'terminated', subtype: 'error_max_turns' })
  })

  it('被拒绝后再次批准：rejected 集合使旧 id 不再作为 target', () => {
    const s = new ExitPlanModeScanner()
    s.ingest([assistantWithToolUse('id-1')])
    s.ingest([userWithToolUse_resultOnly('id-1')])
    // 第二次 tool_use 是新 id，应能 pending
    const r = s.ingest([assistantWithToolUse('id-2')])
    expect(r).toMatchObject({ kind: 'pending' })
  })
})

// 辅助：仅 tool_result 的 user 消息（rejected 分支）
function userWithToolUse_resultOnly(id: string): SDKMessage {
  return userWithToolResult(id, { isError: true, text: '' })
}
