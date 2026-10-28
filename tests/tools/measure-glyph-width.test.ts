import { describe, expect, it } from 'vitest'
import { stringWidth } from 'src/ink/stringWidth.js'
import {
  evaluate,
  inkAssumedWidth,
  verdictExitCode,
  type Measurement,
} from '../../tools/measure-glyph-width'

/**
 * Regression for a real misreport: the first version of this probe printed
 *
 *   "字体宽度与 Ink 的假设一致，缺陷 B 可以排除"
 *
 * when every single measurement had timed out, because the "no mismatches"
 * counter never incremented and the code conflated "measured and consistent"
 * with "measured nothing". That is the worst possible failure for a
 * diagnostic: it turns a missing signal into a false all-clear.
 *
 * These tests pin the distinction.
 */

describe('evaluate: no usable data must never look like success', () => {
  it('reports no-data when every measurement timed out', () => {
    const measurements: Measurement[] = [
      { cp: 0x2500, ch: '─', measured: undefined },
      { cp: 0x2502, ch: '│', measured: undefined },
      { cp: 0x4f60, ch: '你', measured: undefined },
    ]
    expect(evaluate(measurements)).toEqual({ kind: 'no-data', timeouts: 3 })
    // Exit code 2, NOT 0 -- a script must not treat this as "verified".
    expect(verdictExitCode(evaluate(measurements))).toBe(2)
  })

  it('reports no-data when measurements are NaN (line-wrapped glyph)', () => {
    const measurements: Measurement[] = [
      { cp: 0x2500, ch: '─', measured: Number.NaN },
      { cp: 0x2502, ch: '│', measured: Number.NaN },
    ]
    const verdict = evaluate(measurements)
    expect(verdict.kind).toBe('no-data')
    expect(verdictExitCode(verdict)).toBe(2)
  })

  it('reports no-data for an empty input', () => {
    expect(evaluate([])).toEqual({ kind: 'no-data', timeouts: 0 })
  })
})

describe('evaluate: real verdicts', () => {
  it('reports consistent only when everything was measured and matches', () => {
    const measurements: Measurement[] = [
      { cp: 0x2500, ch: '─', measured: 1 }, // ambiguous, Ink says 1
      { cp: 0x4f60, ch: '你', measured: 2 }, // CJK, Ink says 2
      { cp: 0x0061, ch: 'a', measured: 1 }, // ASCII
    ]
    const verdict = evaluate(measurements)
    expect(verdict).toEqual({ kind: 'consistent' })
    expect(verdictExitCode(verdict)).toBe(0)
  })

  it('reports mismatch when the font renders an ambiguous glyph 2 cells wide', () => {
    const measurements: Measurement[] = [
      { cp: 0x2500, ch: '─', measured: 2 }, // ─ rendered wide -> disagrees with Ink's 1
      { cp: 0x4f60, ch: '你', measured: 2 },
    ]
    const verdict = evaluate(measurements)
    expect(verdict.kind).toBe('mismatch')
    expect(verdict).toMatchObject({ count: 1 })
    expect(verdictExitCode(verdict)).toBe(1)
  })

  it('reports incomplete when some measurements are missing', () => {
    const measurements: Measurement[] = [
      { cp: 0x2500, measured: 1 },
      { cp: 0x2502, ch: '│', measured: undefined },
    ]
    const verdict = evaluate(measurements)
    expect(verdict).toEqual({ kind: 'incomplete', measured: 1, timeouts: 1 })
    // Partial data still never claims a mismatch or a clean bill of health.
    expect(verdictExitCode(verdict)).toBe(0)
  })

  it('prefers mismatch over incomplete', () => {
    const measurements: Measurement[] = [
      { cp: 0x2500, measured: 2 }, // mismatch
      { cp: 0x2502, ch: '│', measured: undefined }, // timeout
    ]
    const verdict = evaluate(measurements)
    expect(verdict.kind).toBe('mismatch')
    expect(verdictExitCode(verdict)).toBe(1)
  })
})

describe('inkAssumedWidth delegates to the app width model', () => {
  it('treats East-Asian Ambiguous glyphs as narrow', () => {
    // These are exactly the glyphs in the UI that desync when the font
    // renders them 2 cells wide.
    for (const cp of [0x2500, 0x2502, 0x2192, 0x2014, 0x25cf, 0x2588, 0x2026, 0x2460, 0x2571]) {
      expect(inkAssumedWidth(cp)).toBe(1)
    }
  })

  it('treats spinner frames as narrow, including the Ambiguous ones', () => {
    // src/components/Spinner/utils.ts:8 -- '·' (U+00B7) and '✽' (U+273D) are
    // Ambiguous, so a CJK font could widen them and shift the spinner row.
    for (const [ch, cp] of [
      ['·', 0x00b7],
      ['✢', 0x2722],
      ['✳', 0x2733],
      ['✶', 0x2736],
      ['✻', 0x273b],
      ['✽', 0x273d],
    ] as const) {
      expect(inkAssumedWidth(cp, ch)).toBe(1)
    }
  })

  it('uses the app width model rather than a hand-copied table', () => {
    // The previous hand-rolled range table called ✅ (U+2705) narrow while
    // Ink measures it 2, so the probe accused a correct terminal of being
    // wrong. Asserting agreement with stringWidth() directly is what keeps
    // the probe honest.
    for (const ch of ['✅', '❌', '⚠', '✔', '✳', '⚙', '☠', '❤', 'ℹ']) {
      expect(inkAssumedWidth(ch.codePointAt(0)!, ch)).toBe(stringWidth(ch))
    }
  })

  it('treats CJK and emoji as wide', () => {
    for (const cp of [0x4f60, 0x4e2d, 0x1f44b]) {
      expect(inkAssumedWidth(cp, String.fromCodePoint(cp))).toBe(2)
    }
  })

  it('treats multi-codepoint clusters as one wide glyph', () => {
    // Emoji presentation sequences, keycaps, regional indicators and ZWJ
    // families all measure as a single 2-cell glyph.
    for (const ch of ['❤️', '1️⃣', '🇨🇳', '👨‍👩‍👧', '⚔️', '⚠️']) {
      expect(inkAssumedWidth(ch.codePointAt(0)!, ch)).toBe(2)
    }
  })

  it('treats ASCII as narrow', () => {
    expect(inkAssumedWidth(0x0061)).toBe(1)
    expect(inkAssumedWidth(0x0020)).toBe(1)
  })
})
