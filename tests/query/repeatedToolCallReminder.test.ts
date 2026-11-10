import { describe, expect, it } from 'vitest'
import { RepeatedToolCallTracker, addReminderToRequest, observeToolCallBatch } from '../../src/query/repeatedToolCallTracker.js'
import { createUserMessage } from '../../src/utils/messages.js'
import type { Message } from '../../src/types/message.js'

describe('RepeatedToolCallTracker', () => {
  it('recognizes reordered object keys and emits a bounded reminder on the third call', () => {
    const tracker = new RepeatedToolCallTracker()
    expect(tracker.observe('lookup', { path: 'a', opts: { z: 1, a: 2 } })).toBeUndefined()
    expect(tracker.observe('lookup', { opts: { a: 2, z: 1 }, path: 'a' })).toBeUndefined()
    const reminder = tracker.observe('lookup', { path: 'a', opts: { a: 2, z: 1 } })
    expect(reminder).toContain('repeating the exact same tool call')
  })

  it('resets consecutive count when tool or arguments change', () => {
    const tracker = new RepeatedToolCallTracker()
    tracker.observe('lookup', { path: 'a' })
    tracker.observe('lookup', { path: 'a' })
    expect(tracker.observe('read', { path: 'a' })).toBeUndefined()
    expect(tracker.observe('read', { path: 'a' })).toBeUndefined()
    expect(tracker.observe('read', { path: 'b' })).toBeUndefined()
  })

  it('escalates only at the detailed threshold and query-local instances start clean', () => {
    const tracker = new RepeatedToolCallTracker()
    tracker.observe('read', { path: 'a' })
    tracker.observe('read', { path: 'a' })
    expect(tracker.observe('read', { path: 'a' })).toContain('repeating the exact same tool call')
    expect(tracker.observe('read', { path: 'a' })).toBeUndefined()
    expect(tracker.observe('read', { path: 'a' })).toContain('consecutive_calls: 5')
    expect(tracker.observe('read', { path: 'a' })).toBeUndefined()

    const nextQuery = new RepeatedToolCallTracker()
    expect(nextQuery.observe('read', { path: 'a' })).toBeUndefined()
  })

  it('counts calls in model order and carries the strongest reminder from the settled batch', () => {
    const tracker = new RepeatedToolCallTracker()
    tracker.observe('read', { path: 'same' })
    tracker.observe('read', { path: 'same' })
    const reminder = observeToolCallBatch(tracker, [
      { name: 'read', input: { path: 'same' } },
      { name: 'read', input: { path: 'same' } },
      { name: 'read', input: { path: 'same' } },
    ])
    expect(reminder).toContain('consecutive_calls: 5')
  })

  it('appends the reminder after existing history without modifying the original messages', () => {
    const history = [
      { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'call-1', name: 'read', input: {} }] } },
      createUserMessage({ content: [{ type: 'tool_result', tool_use_id: 'call-1', content: 'result' }] }),
    ] as unknown as Message[]
    const result = addReminderToRequest(history, 'please change approach')
    expect(result).toHaveLength(3)
    expect(result[0]).toBe(history[0])
    expect(result[1]).toBe(history[1])
    expect(result[2]).toMatchObject({
      type: 'user',
      isMeta: true,
      message: { content: '<system-reminder>\nplease change approach\n</system-reminder>' },
    })
    expect(history).toHaveLength(2)
  })

  it('bounds the quoted preview for large arguments and handles non-JSON values', () => {
    const tracker = new RepeatedToolCallTracker()
    const large = { text: 'x'.repeat(10_000) }
    tracker.observe('write', large)
    tracker.observe('write', large)
    const reminder = tracker.observe('write', large)!
    expect(reminder.length).toBeLessThan(1_000)
    expect(tracker.observe('tool', { value: 1n })).toBeUndefined()
    expect(tracker.observe('tool', { value: 1n })).toBeUndefined()
    expect(tracker.observe('tool', { value: 1n })).toContain('repeating the exact same tool call')
  })
})
