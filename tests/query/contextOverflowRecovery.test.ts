import { describe, expect, it, vi } from 'vitest'
import { tryCompactForOverflow } from '../../src/query/overflowRecovery.js'

describe('tryCompactForOverflow', () => {
  it('returns reduced history only when compaction lowers its measured token count', async () => {
    const messages = ['old', 'recent']
    const result = await tryCompactForOverflow({
      messages,
      compact: async () => ['summary'],
      measure: value => value.length === 2 ? 200 : 80,
      aborted: () => false,
    })
    expect(result).toEqual(['summary'])
  })

  it('accepts a shorter replacement when stale usage makes estimated tokens tie', async () => {
    const messages = [{ usage: 100, history: 'old context' }]
    const result = await tryCompactForOverflow({
      messages,
      compact: async () => [{ usage: 100, history: 'summary' }],
      measure: () => 100,
      measureHistory: value => value[0]?.history.length ?? 0,
      aborted: () => false,
    })
    expect(result).toEqual([{ usage: 100, history: 'summary' }])
  })

  it('does not retry when compaction fails, makes no progress, or cancellation wins', async () => {
    const messages = ['original']
    const unchanged = await tryCompactForOverflow({
      messages,
      compact: async () => ['rewritten'],
      measure: () => 100,
      aborted: () => false,
    })
    expect(unchanged).toBeUndefined()

    const failed = await tryCompactForOverflow({
      messages,
      compact: async () => { throw new Error('compact failed') },
      measure: () => 100,
      aborted: () => false,
    })
    expect(failed).toBeUndefined()

    const cancelled = await tryCompactForOverflow({
      messages,
      compact: vi.fn(async () => ['summary']),
      measure: value => value.length,
      aborted: () => true,
    })
    expect(cancelled).toBeUndefined()
  })
})
