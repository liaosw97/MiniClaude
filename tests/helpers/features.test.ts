import { describe, expect, it } from 'vitest'
import { feature } from 'bun:bundle'
import { withFeatures } from './features.js'

describe('withFeatures', () => {
  it('opens only the requested features inside the callback', async () => {
    expect(feature('HISTORY_SNIP')).toBe(false)

    await withFeatures(['HISTORY_SNIP'], async () => {
      expect(feature('HISTORY_SNIP')).toBe(true)
      expect(feature('CONTEXT_COLLAPSE')).toBe(false)
    })
  })

  it('restores the closed state after the callback, even when it throws', async () => {
    await expect(
      withFeatures(['REACTIVE_COMPACT'], async () => {
        expect(feature('REACTIVE_COMPACT')).toBe(true)
        throw new Error('boom')
      }),
    ).rejects.toThrow('boom')

    expect(feature('REACTIVE_COMPACT')).toBe(false)
    expect(feature('HISTORY_SNIP')).toBe(false)
  })
})
