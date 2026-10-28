import { describe, expect, it } from 'vitest'
import { stringWidth } from 'src/ink/stringWidth.js'

/**
 * The JS fallback in src/ink/stringWidth.ts mirrors Bun.stringWidth, which is
 * what the terminal and Ink's layout both assume. Under vitest there is no
 * Bun, so every call here exercises the fallback.
 *
 * Regression: the fallback used to return 2 for every grapheme matched by
 * `emoji-regex`, including bare single-codepoint symbols whose East-Asian
 * width is 1. ⚠ (U+26A0), ✔ (U+2714), ✳ (U+2733), ⚙ (U+2699), ⚔ (U+2694),
 * ☠ (U+2620) and ❤ (U+2764) are all EAW=Neutral/Ambiguous. Reporting 2 made
 * Ink reserve two cells for a one-cell glyph, shifting the rest of the line
 * one column right -- the "text drifts / splits apart" failure.
 *
 * The file's own header comment claimed it handled ⚠ correctly; it did not.
 */

/** Glyphs the fallback disagreed with Bun on, ordered by usage in src/. */
const BARE_SYMBOLS = [
  ['⚠', 0x26a0], // figures.warning -- 16 call sites
  ['✔', 0x2714], // figures.tick
  ['✳', 0x2733], // REPL title prefix / spinner frame
  ['⚙', 0x2699],
  ['⚔', 0x2694],
  ['☠', 0x2620],
  ['❤', 0x2764],
] as const

describe('stringWidth (JS fallback): bare symbols keep their East-Asian width', () => {
  it('reports the text-default symbols the UI actually renders as 1 cell', () => {
    for (const [ch] of BARE_SYMBOLS) {
      expect(stringWidth(ch), `${ch} U+${ch.codePointAt(0)!.toString(16)}`).toBe(1)
    }
  })

  it('still reports genuinely wide single-codepoint emoji as 2', () => {
    // These are EAW=Wide, so the bare-codepoint rule must not narrow them.
    for (const ch of ['✅', '❌', '👋', '⌚', '⌛', '⚡']) {
      expect(stringWidth(ch), ch).toBe(2)
    }
  })
})

describe('stringWidth (JS fallback): presentation sequences are 2', () => {
  it('widens bare symbols once VS16 requests emoji presentation', () => {
    for (const ch of ['⚠️', '❤️', '⚔️', '☠️', '©️', '™️', '↔️', '☀️', '✂️', '✈️']) {
      expect(stringWidth(ch), JSON.stringify(ch)).toBe(2)
    }
  })

  it('handles keycaps, flags and ZWJ families', () => {
    expect(stringWidth('1️⃣')).toBe(2)
    expect(stringWidth('#️⃣')).toBe(2)
    expect(stringWidth('🇨🇳')).toBe(2)
    expect(stringWidth('👨‍👩‍👧')).toBe(2)
  })

  it('keeps an incomplete keycap (VS16 without U+20E3) narrow', () => {
    expect(stringWidth('1️')).toBe(1)
    expect(stringWidth('#️')).toBe(1)
    expect(stringWidth('*️')).toBe(1)
  })

  it('reports a lone regional indicator as 1', () => {
    expect(stringWidth('🇨')).toBe(1)
    expect(stringWidth('🇳')).toBe(1)
  })
})

describe('stringWidth (JS fallback): the glyphs Ink lays out every frame', () => {
  it('matches the East-Asian-Ambiguous glyphs from the UI chrome', () => {
    // If the font widens these, measure-glyph-width.ts reports a mismatch;
    // but Ink's own assumption (and thus this function) must stay 1.
    for (const ch of ['─', '│', '→', '—', '●', '█', '…', '①', '╱']) {
      expect(stringWidth(ch), ch).toBe(1)
    }
  })

  it('matches every spinner frame', () => {
    // src/components/Spinner/utils.ts:4 -- the cycle differs per platform,
    // but all candidates are narrow.
    for (const ch of ['·', '✢', '✳', '✶', '✻', '✽', '*']) {
      expect(stringWidth(ch), ch).toBe(1)
    }
  })

  it('keeps CJK wide and ASCII narrow', () => {
    expect(stringWidth('你')).toBe(2)
    expect(stringWidth('中文')).toBe(4)
    expect(stringWidth('abc')).toBe(3)
    expect(stringWidth('')).toBe(0)
  })

  it('sums widths across a mixed string', () => {
    // 1 (ascii) + 1 (⚠) + 1 (ascii) + 2 (cjk)
    expect(stringWidth('a⚠b你')).toBe(5)
  })
})
