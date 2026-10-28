import { describe, expect, it } from 'vitest'
import type { Frame } from 'src/ink/frame.js'
import { LogUpdate } from 'src/ink/log-update.js'
import {
  CellWidth,
  CharPool,
  HyperlinkPool,
  StylePool,
  createScreen,
  setCellAt,
} from 'src/ink/screen.js'

/**
 * Regression tests for main-screen incremental rendering (LogUpdate).
 *
 * These tests do NOT reuse LogUpdate's own viewport maths to compute the
 * expectation — that would be circular. Instead they replay the emitted ANSI
 * into an independent VT model and then assert a model-free invariant:
 *
 *   There must exist ONE scroll offset S such that every visible terminal row
 *   equals content row (S + r), and every visible glyph equals the source
 *   glyph. If no such S exists, the renderer has written content to the wrong
 *   rows — the on-screen symptom is text drifting / lines splitting.
 *
 * `screen.damage` is set to the full screen so the tests isolate LogUpdate
 * from Output's damage bookkeeping (covered separately by renderer tests).
 */

const W = 20
const V = 10

const stylePool = new StylePool()
const charPool = new CharPool()
const hyperlinkPool = new HyperlinkPool()

function emptyFrame(): Frame {
  return {
    screen: createScreen(0, 0, stylePool, charPool, hyperlinkPool),
    viewport: { width: W, height: V },
    cursor: { x: 0, y: 0, visible: true },
  }
}

/**
 * @param damagedRows Rows the React tree actually re-rendered this frame.
 *   Production damage is the bounding box of the written nodes, not the whole
 *   screen — passing a full-screen damage would make every test exercise the
 *   "unreachable scrollback row changed" path and mask the behaviour under
 *   test. Default: all rows (used by the alignment tests, which need the diff
 *   to emit everything so the VT model can be compared).
 */
function makeFrame(lines: string[], damagedRows?: number[]): Frame {
  const height = Math.max(lines.length, 1)
  const screen = createScreen(W, height, stylePool, charPool, hyperlinkPool)
  for (let y = 0; y < lines.length; y++) {
    const line = lines[y]!
    for (let x = 0; x < line.length && x < W; x++) {
      setCellAt(screen, x, y, {
        char: line[x]!,
        styleId: stylePool.none,
        width: CellWidth.Narrow,
        hyperlink: undefined,
      })
    }
  }
  if (damagedRows && damagedRows.length > 0) {
    const top = Math.min(...damagedRows)
    const bottom = Math.max(...damagedRows)
    screen.damage = { x: 0, y: top, width: W, height: bottom - top + 1 }
  } else {
    screen.damage = { x: 0, y: 0, width: W, height }
  }
  return {
    screen,
    viewport: { width: W, height: V },
    cursor: { x: 0, y: height, visible: false },
  }
}

/** Minimal VT: just enough to model cursor movement, erase, and scrolling. */
class VT {
  rows: string[][] = Array.from({ length: V }, () => Array<string>(W).fill(' '))
  x = 0
  y = 0
  scrolls = 0

  private lineFeed(): void {
    if (this.y === V - 1) {
      this.rows.shift()
      this.rows.push(Array<string>(W).fill(' '))
      this.scrolls++
    } else {
      this.y++
    }
  }

  private clearRow(row: number, from = 0, to = W): void {
    for (let col = from; col < to; col++) this.rows[row]![col] = ' '
  }

  feed(data: string): void {
    let i = 0
    while (i < data.length) {
      const ch = data[i]!
      if (ch === '\x1b') {
        i = this.escape(data, i)
        continue
      }
      if (ch === '\r') {
        this.x = 0
        i++
        continue
      }
      if (ch === '\n') {
        this.lineFeed()
        i++
        continue
      }
      this.rows[this.y]![this.x] = ch
      if (this.x < W - 1) this.x++
      i++
    }
  }

  private escape(data: string, start: number): number {
    const kind = data[start + 1]
    if (kind === '[') {
      let end = start + 2
      while (end < data.length && !(data[end]! >= '@' && data[end]! <= '~')) end++
      this.csi(data.slice(start + 2, end), data[end])
      return end + 1
    }
    if (kind === ']') {
      let end = start + 2
      while (end < data.length && data[end] !== '\x07') end++
      return end + 1
    }
    return start + 2
  }

  private csi(body: string, final: string | undefined): void {
    const raw = body.startsWith('?') ? body.slice(1) : body
    const param = (index: number, fallback: number): number => {
      const value = parseInt(raw.split(';')[index] ?? '', 10)
      return Number.isFinite(value) ? value : fallback
    }
    switch (final) {
      case 'A':
        this.y = Math.max(0, this.y - param(0, 1))
        return
      case 'B':
        this.y = Math.min(V - 1, this.y + param(0, 1))
        return
      case 'C':
        this.x = Math.min(W - 1, this.x + param(0, 1))
        return
      case 'D':
        this.x = Math.max(0, this.x - param(0, 1))
        return
      case 'G':
        this.x = Math.min(W - 1, Math.max(0, param(0, 1) - 1))
        return
      case 'H':
      case 'f':
        this.y = Math.min(V - 1, Math.max(0, param(0, 1) - 1))
        this.x = Math.min(W - 1, Math.max(0, param(1, 1) - 1))
        return
      case 'J': {
        const mode = param(0, 0)
        if (mode === 2 || mode === 3) {
          for (let row = 0; row < V; row++) this.clearRow(row)
        }
        return
      }
      case 'K': {
        const mode = param(0, 0)
        if (mode === 2) this.clearRow(this.y)
        else if (mode === 0) this.clearRow(this.y, this.x)
        else this.clearRow(this.y, 0, this.x + 1)
        return
      }
      case 'S':
        for (let n = 0; n < param(0, 1); n++) this.lineFeed()
        return
      case 'T':
        for (let n = 0; n < param(0, 1); n++) {
          this.rows.pop()
          this.rows.unshift(Array<string>(W).fill(' '))
        }
        return
      default:
        return
    }
  }

  snapshot(): string[] {
    return this.rows.map(row => row.join('').replace(/\s+$/, ''))
  }
}

function applyDiff(vt: VT, diff: ReturnType<LogUpdate['render']>): void {
  for (const patch of diff) {
    switch (patch.type) {
      case 'stdout':
        vt.feed(patch.content)
        break
      case 'clear':
        for (let n = 0; n < patch.count; n++) {
          vt.feed('\r\x1b[2K')
          if (n < patch.count - 1) vt.feed('\x1b[1A')
        }
        break
      case 'clearTerminal':
        vt.rows = Array.from({ length: V }, () => Array<string>(W).fill(' '))
        vt.x = 0
        vt.y = 0
        break
      case 'cursorMove':
        if (patch.x < 0) vt.feed(`\x1b[${-patch.x}D`)
        if (patch.x > 0) vt.feed(`\x1b[${patch.x}C`)
        if (patch.y < 0) vt.feed(`\x1b[${-patch.y}A`)
        if (patch.y > 0) vt.feed(`\x1b[${patch.y}B`)
        break
      case 'cursorTo':
        vt.feed(`\x1b[${patch.col}G`)
        break
      case 'carriageReturn':
        vt.feed('\r')
        break
      case 'styleStr':
        vt.feed(patch.str)
        break
      case 'hyperlink':
      case 'cursorHide':
      case 'cursorShow':
        break
    }
  }
}

/**
 * Find a scroll offset S such that the visible terminal rows are exactly
 * content rows [S, S+V). Blank content rows may be absent from the tail.
 * Returns the offset, or undefined when the screen is not self-consistent.
 */
function findScrollOffset(
  visible: string[],
  content: string[],
): { offset: number } | undefined {
  // Offset candidates: every row the last content line could be sitting on,
  // plus the "content does not fill the viewport" case (offset 0, blank tail).
  for (let offset = 0; offset <= Math.max(0, content.length); offset++) {
    let ok = true
    for (let row = 0; row < V && ok; row++) {
      const contentRow = offset + row
      const expected =
        contentRow < content.length
          ? (content[contentRow] ?? '').slice(0, W).replace(/\s+$/, '')
          : ''
      const actual = visible[row]!
      if (actual !== expected) ok = false
    }
    if (ok) return { offset }
  }
  return undefined
}

function renderSequence(frames: string[][]): {
  vt: VT
  failures: Array<{ frame: number; detail: string }>
} {
  const vt = new VT()
  const log = new LogUpdate({ isTTY: true, stylePool })
  let prev = emptyFrame()
  const failures: Array<{ frame: number; detail: string }> = []

  for (let i = 0; i < frames.length; i++) {
    const next = makeFrame(frames[i]!)
    applyDiff(vt, log.render(prev, next, false, true))
    if (findScrollOffset(vt.snapshot(), frames[i]!) === undefined) {
      failures.push({
        frame: i,
        detail: `height=${frames[i]!.length} visible=${JSON.stringify(vt.snapshot())}`,
      })
    }
    prev = next
  }
  return { vt, failures }
}

const lines = (count: number, tag = ''): string[] =>
  Array.from({ length: count }, (_, i) => `L${String(i).padStart(3, '0')}${tag}`)

function countFullResets(
  frames: Array<{ lines: string[]; damagedRows: number[] }>,
): { resets: number; reasons: string[] } {
  const log = new LogUpdate({ isTTY: true, stylePool })
  let prev = emptyFrame()
  let resets = 0
  const reasons: string[] = []
  for (const frame of frames) {
    const next = makeFrame(frame.lines, frame.damagedRows)
    for (const patch of log.render(prev, next, false, true)) {
      if (patch.type === 'clearTerminal') {
        resets++
        reasons.push(patch.reason)
      }
    }
    prev = next
  }
  return { resets, reasons }
}

describe('LogUpdate main-screen integrity', () => {
  it('keeps every visible row aligned while content streams in', () => {
    const frames: string[][] = []
    for (let n = 1; n <= 30; n++) frames.push(lines(n))
    const { failures } = renderSequence(frames)
    expect(failures).toEqual([])
  })

  it('keeps alignment when content overflows and then shrinks', () => {
    // Regression for "text drifts / lines split": once the transcript has
    // scrolled past the viewport, a shrinking frame must not write rows that
    // are already in scrollback.
    const frames: string[][] = []
    for (let n = 1; n <= 26; n++) frames.push(lines(n))
    for (let k = 1; k <= 10; k++) {
      const next = lines(26 - k)
      next[next.length - 1] = `tail-${k}`
      frames.push(next)
    }
    const { failures } = renderSequence(frames)
    expect(failures).toEqual([])
  })

  it('keeps alignment when height oscillates by one row', () => {
    // Spinner appears/disappears while streaming: net height change is zero
    // but rows move.
    const frames: string[][] = []
    for (let n = 1; n <= 24; n++) frames.push(lines(n))
    for (let k = 0; k < 12; k++) {
      const next = lines(24)
      if (k % 2 === 0) next.push('spinner')
      next[23] = `edit-${k}`
      frames.push(next)
    }
    const { failures } = renderSequence(frames)
    expect(failures).toEqual([])
  })

  it('keeps alignment when content is far taller than the viewport', () => {
    // Matches the shape seen in production debug logs (screen=616x63 with a
    // 63-row terminal): the virtual screen is many viewports tall.
    const frames: string[][] = []
    for (let n = 1; n <= 120; n += 2) frames.push(lines(n))
    const { failures } = renderSequence(frames)
    expect(failures).toEqual([])
  })

  it('keeps alignment across a full reset (shrink larger than viewport)', () => {
    // log-update falls back to clearTerminal when more rows must be cleared
    // than fit in the viewport. After a reset the cursor model restarts at
    // (0,0), so this exercises a different code path from incremental diffs.
    const frames: string[][] = []
    for (let n = 1; n <= 40; n++) frames.push(lines(n))
    frames.push(lines(5, '-after-reset'))
    for (let n = 6; n <= 40; n++) frames.push(lines(n, '-again'))
    const { failures } = renderSequence(frames)
    expect(failures).toEqual([])
  })

  it('keeps alignment when rows shift down without a height change', () => {
    // Net-zero rewrite: a block above collapses while the tail grows. Total
    // height is unchanged, so the renderer takes the steady-state path even
    // though every row below the edit has moved.
    const frames: string[][] = []
    const top = lines(10, '-top')
    frames.push([...top, ...lines(6, '-tool'), ...lines(8, '-tail')])
    frames.push([...top, ...lines(3, '-tool'), ...lines(8, '-tail'), 'new-1'])
    frames.push([...top, ...lines(1, '-tool'), ...lines(8, '-tail'), 'new-1', 'new-2'])
    frames.push([...top, ...lines(8, '-tail'), 'new-1', 'new-2', 'new-3'])
    const { failures } = renderSequence(frames)
    expect(failures).toEqual([])
  })

  it('never clears the screen while content still fits the viewport', () => {
    // H < V: nothing can be in scrollback, so a full reset is never warranted.
    const frames: Array<{ lines: string[]; damagedRows: number[] }> = []
    for (let k = 1; k <= 10; k++) {
      const rows = Array.from({ length: V - 2 }, (_, i) => `row ${String(i).padStart(3, '0')}`)
      rows[rows.length - 1] = `streaming ${'x'.repeat(k)}`
      frames.push({ lines: rows, damagedRows: [rows.length - 1] })
    }
    const { resets } = countFullResets(frames)
    expect(resets).toBe(0)
  })

  it('uses an incremental diff for edits inside the visible window', () => {
    // The transcript is far taller than the viewport (the production shape:
    // screen.height is the yoga height of the whole transcript). Editing a row
    // that is still on screen must not trigger clearTerminal -- a reset there
    // would wipe scrollback and repaint the whole screen every frame.
    const H = 60
    const base = lines(H)
    const editedRow = H - Math.floor(V / 2)
    const frames = [{ lines: base, damagedRows: [H - 1] }]
    for (let k = 0; k < 10; k++) {
      const next = [...base]
      next[editedRow] = `edit-${k}`
      frames.push({ lines: next, damagedRows: [editedRow] })
    }
    const { resets } = countFullResets(frames)
    expect(resets).toBe(0)
  })

  it('treats the first visible row as reachable, not as scrollback', () => {
    // Boundary case for the scrollback classification.
    //
    // A frame of H content rows plus the parked cursor row writes H+1 rows,
    // so the terminal scrolls max(0, H+1-V) rows. With H=30, V=10 that is 21:
    // content rows 0..20 are in scrollback, and row 21 is the first VISIBLE
    // row. Editing row 21 must therefore be an ordinary incremental repair,
    // not a clearTerminal.
    //
    // This pins the boundary at H-V+1 (matching log-update's scrollbackRows).
    // Shifting it by one makes the renderer clear the screen for edits that
    // are still on screen — visible as the occasional full-screen jump.
    const H = 30
    const firstVisible = H - V + 1
    const base = lines(H)
    const frames = [{ lines: base, damagedRows: [H - 1] }]
    for (let k = 0; k < 5; k++) {
      const next = [...base]
      next[firstVisible] = `first-visible-${k}`
      // Damage spans from the first visible row down, like a container rewrite.
      frames.push({ lines: next, damagedRows: [firstVisible, H - 1] })
    }
    const { resets } = countFullResets(frames)
    expect(resets).toBe(0)
  })

  it('clears the screen when a row above the visible window changes', () => {
    // Characterization test, not a bug: once a row has scrolled out of the
    // viewport the terminal cannot bring it back, so the only correct repair
    // is clearTerminal + full repaint. Keeping this pinned prevents a future
    // "optimization" from writing to rows that are no longer addressable.
    const H = 60
    const base = lines(H)
    const frames = [{ lines: base, damagedRows: [H - 1] }]
    for (let k = 0; k < 5; k++) {
      const next = [...base]
      next[0] = `offscreen-edit-${k}`
      frames.push({ lines: next, damagedRows: [0] })
    }
    const { resets, reasons } = countFullResets(frames)
    expect(resets).toBe(5)
    expect(new Set(reasons)).toEqual(new Set(['offscreen']))
  })

  it('keeps alignment across grow / shrink / edit fuzz', () => {
    let seed = 0x2f6e2b1
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      return seed / 0x7fffffff
    }
    const frames: string[][] = [lines(12)]
    let height = 12
    for (let i = 0; i < 150; i++) {
      const roll = rand()
      if (roll < 0.45 && height < 30) height++
      else if (roll < 0.7 && height > 3) height--
      const next = lines(height)
      next[Math.floor(rand() * height)] = `edit-${i}`
      frames.push(next)
    }
    const { failures } = renderSequence(frames)
    expect(failures).toEqual([])
  })
})
