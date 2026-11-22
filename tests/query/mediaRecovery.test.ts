import { describe, expect, it, vi } from 'vitest'
import type { Message } from '../../src/types/message.js'
import { stripImagesFromMessages } from '../../src/services/compact/compact.js'
import {
  countMediaBlocks,
  tryStripMediaForOverflow,
} from '../../src/query/mediaRecovery.js'

describe('tryStripMediaForOverflow', () => {
  it('returns stripped messages when the media count actually drops', () => {
    const messages = ['user: image', 'assistant: text']
    const result = tryStripMediaForOverflow({
      messages,
      hasAttempted: false,
      strip: value => value.filter(entry => !entry.includes('image')),
      countMedia: value => value.filter(entry => entry.includes('image')).length,
      aborted: () => false,
    })
    expect(result).toEqual({
      ok: true,
      messages: ['assistant: text'],
      mediaStripped: 1,
    })
  })

  it('refuses to retry a turn with no strippable media', () => {
    const strip = vi.fn((value: string[]) => value)
    const result = tryStripMediaForOverflow({
      messages: ['assistant: text'],
      hasAttempted: false,
      strip,
      countMedia: () => 0,
      aborted: () => false,
    })
    expect(result).toEqual({ ok: false, reason: 'media_unstrippable' })
    // A strip that cannot help must not even run.
    expect(strip).not.toHaveBeenCalled()
  })

  it('refuses to retry when the strip leaves the media count unchanged', () => {
    const result = tryStripMediaForOverflow({
      messages: ['user: image'],
      hasAttempted: false,
      strip: value => [...value],
      countMedia: () => 1,
      aborted: () => false,
    })
    expect(result).toEqual({ ok: false, reason: 'media_unstrippable' })
  })

  it('strips at most once per turn', () => {
    const strip = vi.fn((value: string[]) => value.slice(1))
    const result = tryStripMediaForOverflow({
      messages: ['user: image', 'user: image2'],
      hasAttempted: true,
      strip,
      countMedia: value => value.length,
      aborted: () => false,
    })
    expect(result).toEqual({ ok: false, reason: 'already_attempted' })
    expect(strip).not.toHaveBeenCalled()
  })

  it('does not strip after cancellation', () => {
    const strip = vi.fn((value: string[]) => [])
    const result = tryStripMediaForOverflow({
      messages: ['user: image'],
      hasAttempted: false,
      strip,
      countMedia: value => value.length,
      aborted: () => true,
    })
    expect(result).toEqual({ ok: false, reason: 'aborted' })
    expect(strip).not.toHaveBeenCalled()
  })
})

describe('countMediaBlocks', () => {
  it('counts image and document blocks directly in user messages', () => {
    expect(
      countMediaBlocks([
        userMessage([{ type: 'text', text: 'hi' }, { type: 'image' }, { type: 'document' }]),
      ]),
    ).toBe(2)
  })

  it('counts media nested inside tool_result content', () => {
    expect(
      countMediaBlocks([
        userMessage([
          {
            type: 'tool_result',
            content: [{ type: 'image' }, { type: 'text', text: 'ok' }],
          },
        ]),
      ]),
    ).toBe(1)
  })

  it('ignores assistant messages, string content and media-free turns', () => {
    expect(
      countMediaBlocks([
        { type: 'assistant', message: { content: [{ type: 'image' }] } },
        { type: 'user', message: { content: 'plain string' } },
        userMessage([{ type: 'text', text: 'no media' }]),
        { type: 'user' },
        null,
        undefined,
      ]),
    ).toBe(0)
  })

  it('agrees with stripImagesFromMessages: after a strip nothing is left to strip', () => {
    const messages = [
      userMessage([
        { type: 'image' },
        {
          type: 'tool_result',
          content: [{ type: 'document' }, { type: 'image' }],
        },
        { type: 'text', text: 'tail' },
      ]),
      { type: 'assistant', message: { content: [{ type: 'text', text: 'ok' }] } },
    ] as unknown as Message[]

    expect(countMediaBlocks(messages)).toBe(3)

    const stripped = stripImagesFromMessages(messages)
    expect(countMediaBlocks(stripped)).toBe(0)

    // The gate in query.ts is "media count > 0", so the retried turn must not
    // withhold the error again — that is what stops the retry from spiraling.
    const retry = tryStripMediaForOverflow({
      messages: stripped,
      hasAttempted: false,
      strip: stripImagesFromMessages,
      countMedia: countMediaBlocks,
      aborted: () => false,
    })
    expect(retry).toEqual({ ok: false, reason: 'media_unstrippable' })
  })
})

function userMessage(content: unknown[]): unknown {
  return { type: 'user', message: { content } }
}
