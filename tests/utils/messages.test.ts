import { describe, it, expect, vi, beforeEach } from 'vitest'

// memdir/paths 依赖较重，mock 掉
vi.mock('../../src/memdir/paths.js', () => ({
  isAutoMemoryEnabled: () => false,
}))

import {
  createTurnDurationMessage,
  createAwaySummaryMessage,
  createAgentsKilledMessage,
  createApiMetricsMessage,
  createCompactBoundaryMessage,
  createMicrocompactBoundaryMessage,
  createProgressMessage,
} from '../../src/utils/messages.js'

describe('utils/messages — P1-2 补充类型的构造函数', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('createTurnDurationMessage 构造 SystemTurnDurationMessage', () => {
    const msg = createTurnDurationMessage(1500, {
      tokens: 100,
      limit: 200,
      nudges: 2,
    }, 42)
    expect(msg).toMatchObject({
      type: 'system',
      subtype: 'turn_duration',
      durationMs: 1500,
      budgetTokens: 100,
      budgetLimit: 200,
      budgetNudges: 2,
      messageCount: 42,
    })
    expect(msg.timestamp).toBeTruthy()
    expect(msg.uuid).toBeTruthy()
  })

  it('createAwaySummaryMessage 构造 SystemAwaySummaryMessage', () => {
    const msg = createAwaySummaryMessage('away content')
    expect(msg).toMatchObject({
      type: 'system',
      subtype: 'away_summary',
      content: 'away content',
    })
  })

  it('createAgentsKilledMessage 构造 SystemAgentsKilledMessage', () => {
    const msg = createAgentsKilledMessage()
    expect(msg).toMatchObject({
      type: 'system',
      subtype: 'agents_killed',
    })
  })

  it('createApiMetricsMessage 构造 SystemApiMetricsMessage', () => {
    const msg = createApiMetricsMessage({
      ttftMs: 120,
      otps: 500,
      toolCount: 3,
      hookCount: 1,
    })
    expect(msg).toMatchObject({
      type: 'system',
      subtype: 'api_metrics',
      ttftMs: 120,
      otps: 500,
      toolCount: 3,
      hookCount: 1,
    })
    expect(msg.isP50).toBeUndefined()
  })

  it('createCompactBoundaryMessage 构造 SystemCompactBoundaryMessage（含 compactMetadata）', () => {
    const msg = createCompactBoundaryMessage('auto', 8000, 'uuid-1', 'ctx', 12)
    expect(msg).toMatchObject({
      type: 'system',
      subtype: 'compact_boundary',
      content: 'Conversation compacted',
      level: 'info',
      compactMetadata: {
        trigger: 'auto',
        preTokens: 8000,
        userContext: 'ctx',
        messagesSummarized: 12,
      },
    })
    expect(msg.logicalParentUuid).toBe('uuid-1')
  })

  it('createCompactBoundaryMessage 无 lastPreCompactMessageUuid 时不带 logicalParentUuid', () => {
    const msg = createCompactBoundaryMessage('manual', 1000)
    expect(msg.logicalParentUuid).toBeUndefined()
  })

  it('createMicrocompactBoundaryMessage 构造 SystemMicrocompactBoundaryMessage', () => {
    const msg = createMicrocompactBoundaryMessage(
      'auto',
      5000,
      1200,
      ['tool-1'],
      [],
    )
    expect(msg).toMatchObject({
      type: 'system',
      subtype: 'microcompact_boundary',
    })
  })

  it('createProgressMessage 构造 ProgressMessage<P>（含 data）', () => {
    const msg = createProgressMessage({
      toolUseID: 'tool-1',
      parentToolUseID: 'parent-1',
      data: { type: 'bash_progress', partial: true, chunk: 'x', index: 0 },
    })
    expect(msg).toMatchObject({
      type: 'progress',
      toolUseID: 'tool-1',
      parentToolUseID: 'parent-1',
      data: expect.objectContaining({ type: 'bash_progress' }),
    })
  })
})
