import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('src/bootstrap/state.js', () => ({ getSdkBetas: () => [] }))
vi.mock('src/utils/context.js', () => ({
  getContextWindowForModel: vi.fn((model: string) => model === 'small' ? 40_000 : model === 'tiny' || model === 'negative' ? 10_000 : 200_000),
}))
vi.mock('src/services/api/claude.js', () => ({
  getMaxOutputTokensForModel: vi.fn((model: string) => model === 'small' ? 8_000 : model === 'tiny' ? 8_000 : 32_000),
}))

import { getAutoCompactThreshold, getEffectiveContextWindowSize, calculateTokenWarningState } from '../../../src/services/compact/autoCompact.js'

describe('autoCompact model context budget', () => {
  const originalEnv = { ...process.env }

  afterEach(() => {
    process.env = { ...originalEnv }
    vi.clearAllMocks()
  })

  it('reserves the lesser of model output capacity and the compaction summary cap', () => {
    expect(getEffectiveContextWindowSize('small')).toBe(32_000)
    expect(getEffectiveContextWindowSize('large')).toBe(180_000)
  })

  it('computes distinct automatic-compaction thresholds from model windows', () => {
    expect(getAutoCompactThreshold('small')).toBe(19_000)
    expect(getAutoCompactThreshold('large')).toBe(167_000)
  })

  it('caps env percentage overrides at the normal headroom threshold', () => {
    process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = '99'
    expect(getAutoCompactThreshold('small')).toBe(19_000)
  })

  it('never returns a negative auto-compaction threshold for a tiny effective window', () => {
    expect(getEffectiveContextWindowSize('tiny')).toBe(2_000)
    expect(getAutoCompactThreshold('tiny')).toBe(0)
  })

  it('keeps warning percentages finite when an unusually small budget clamps to zero', () => {
    expect(calculateTokenWarningState(0, 'tiny').percentLeft).toBe(0)
  })

  it('keeps zero threshold under percentage override when effective budget is negative', () => {
    process.env.CLAUDE_AUTOCOMPACT_PCT_OVERRIDE = '99'
    process.env.CLAUDE_CODE_MAX_CONTEXT_TOKENS = '10000'
    expect(getEffectiveContextWindowSize('negative')).toBe(-10_000)
    expect(getAutoCompactThreshold('negative')).toBe(0)
  })

  it('uses a positive bounded context-window override', () => {
    process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW = '10000'
    expect(getEffectiveContextWindowSize('small')).toBe(2_000)
  })
})
