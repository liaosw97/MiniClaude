import { beforeAll, describe, expect, it } from 'vitest'
import {
  appendChildNode,
  createNode,
  createTextNode,
  markDirty,
  setAttribute,
  setStyle,
  setTextNodeValue,
} from 'src/ink/dom.js'
import type { Frame } from 'src/ink/frame.js'
import { LogUpdate } from 'src/ink/log-update.js'
import createRenderer from 'src/ink/renderer.js'
import {
  CellWidth,
  CharPool,
  HyperlinkPool,
  StylePool,
  createScreen,
} from 'src/ink/screen.js'

/**
 * End-to-end integrity tests for the real render pipeline:
 *   DOM tree -> renderer (yoga layout + blit/damage) -> LogUpdate -> ANSI
 *
 * The sibling test file (log-update-desync.test.ts) drives LogUpdate with
 * hand-built screens and therefore cannot catch bugs in the blit/damage
 * bookkeeping upstream of it. Stale content after a node shrinks or moves is
 * exactly the failure mode those layers produce ("old characters left behind,
 * text appears to drift").
 *
 * Assertion: replay the emitted ANSI into a VT model; every visible glyph must
 * match the text currently in the DOM. No leftover from a previous frame.
 */

const W = 24
const V = 12

const stylePool = new StylePool()
const charPool = new CharPool()
const hyperlinkPool = new HyperlinkPool()

/** Minimal VT so assertions don't depend on LogUpdate's internal model. */
class VT {
  rows: string[][] = Array.from({ length: V }, () => Array<string>(W).fill(' '))
  x = 0
  y = 0

  private lineFeed(): void {
    if (this.y === V - 1) {
      this.rows.shift()
      this.rows.push(Array<string>(W).fill(' '))
    } else {
      this.y++
    }
  }

  private clearRow(row: number, from = 0, to = W): void {
    for (let col = from; col < to && col < W; col++) this.rows[row]![col] = ' '
  }

  feed(data: string): void {
    let i = 0
    while (i < data.length) {
      const cp = data.codePointAt(i)!
      if (cp === 0x1b) {
        i = this.escape(data, i)
        continue
      }
      if (cp === 0x0d) {
        this.x = 0
        i++
        continue
      }
      if (cp === 0x0a) {
        this.lineFeed()
        i++
        continue
      }
      if (cp < 0x20) {
        i++
        continue
      }
      const ch = String.fromCodePoint(cp)
      this.rows[this.y]![this.x] = ch
      if (this.x < W - 1) this.x++
      i += ch.length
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
      while (end < data.length && !(data[end] === '\x07')) end++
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
        this.x = Math.max(0, Math.min(W - 1, param(0, 1) - 1))
        return
      case 'H':
      case 'f':
        this.y = Math.max(0, Math.min(V - 1, param(0, 1) - 1))
        this.x = Math.max(0, Math.min(W - 1, param(1, 1) - 1))
        return
      case 'J': {
        const mode = param(0, 0)
        if (mode === 2 || mode === 3) {
          for (let row = 0; row < V; row++) this.clearRow(row)
          this.x = 0
          this.y = 0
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
        vt.feed('\x1b[2J\x1b[H')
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
      default:
        break
    }
  }
}

/** Build a column box containing one ink-text child per line. */
function makeTree(lines: string[]): {
  root: ReturnType<typeof createNode>
  textNodes: Array<ReturnType<typeof createTextNode>>
  setLines: (next: string[]) => void
} {
  const root = createNode('ink-root')
  const box = createNode('ink-box')
  setStyle(box, { flexDirection: 'column' })
  appendChildNode(root, box)

  const textNodes: Array<ReturnType<typeof createTextNode>> = []
  for (const line of lines) {
    const text = createNode('ink-text')
    const child = createTextNode(line)
    appendChildNode(text, child)
    appendChildNode(box, text)
    textNodes.push(child)
  }
  return {
    root,
    textNodes,
    setLines(next: string[]) {
      const count = Math.min(next.length, textNodes.length)
      for (let i = 0; i < count; i++) {
        setTextNodeValue(textNodes[i]!, next[i]!)
        markDirty(root)
      }
    },
  }
}

let emptyFrame: () => Frame

beforeAll(() => {
  emptyFrame = (): Frame => ({
    screen: createScreen(0, 0, stylePool, charPool, hyperlinkPool),
    viewport: { width: W, height: V },
    cursor: { x: 0, y: 0, visible: true },
  })
})

/**
 * Real Ink recalculates yoga in root.onComputeLayout before each render
 * (src/ink/ink.tsx). The test drives the renderer directly, so it must do the
 * same -- otherwise the tree keeps its first layout and text edits never
 * change node sizes.
 */
function layout(
  root: ReturnType<typeof createNode>,
  width = W,
): void {
  root.yogaNode?.setWidth(width)
  root.yogaNode?.calculateLayout(width)
}

function expectNoStale(
  visible: string[],
  expectedLines: string[],
): void {
  // Content is bottom-aligned in the viewport; find where it starts.
  const trimmed = expectedLines
    .map(l => l.slice(0, W).replace(/\s+$/, ''))
    .filter(l => l.length > 0)
  const visibleNonEmpty = visible.filter(l => l.length > 0)

  // Every non-empty visible row must be one of the current lines. A row that
  // matches nothing is either a leftover glyph or a split/mixed line.
  for (let i = 0; i < visible.length; i++) {
    const row = visible[i]!
    if (row.length === 0) continue
    if (!trimmed.includes(row)) {
      throw new Error(
        `stale/mixed row ${i}: ${JSON.stringify(row)}\n  current: ${JSON.stringify(trimmed)}`,
      )
    }
  }
  expect(visibleNonEmpty.length).toBeLessThanOrEqual(trimmed.length)
}

describe('render pipeline: no stale content', () => {
  it('clears the tail when a line shrinks', () => {
    const tree = makeTree(['hello world', 'second line'])
    const renderer = createRenderer(tree.root, stylePool)
    const log = new LogUpdate({ isTTY: true, stylePool })
    const vt = new VT()
    let prev = emptyFrame()

    const renderOnce = (): void => {
      layout(tree.root)
      const frame = renderer({
        frontFrame: prev,
        backFrame: emptyFrame(),
        isTTY: true,
        terminalWidth: W,
        terminalRows: V,
        altScreen: false,
        prevFrameContaminated: false,
      })
      applyDiff(vt, log.render(prev, frame, false, true))
      prev = frame
    }

    renderOnce()
    expectNoStale(vt.snapshot(), ['hello world', 'second line'])

    // Shrink the first line in place; the tail of the old content must vanish.
    tree.setLines(['hi', 'second line'])
    renderOnce()

    const snap = vt.snapshot()
    expectNoStale(snap, ['hi', 'second line'])
    // The old word "world" must not survive anywhere on screen.
    expect(snap.join('\n')).not.toContain('world')
  })

  it('clears the old position when a node moves', () => {
    const tree = makeTree(['AAAAAAAA', 'BBBBBBBB'])
    const renderer = createRenderer(tree.root, stylePool)
    const log = new LogUpdate({ isTTY: true, stylePool })
    const vt = new VT()
    let prev = emptyFrame()

    const renderOnce = (): void => {
      layout(tree.root)
      const frame = renderer({
        frontFrame: prev,
        backFrame: emptyFrame(),
        isTTY: true,
        terminalWidth: W,
        terminalRows: V,
        altScreen: false,
        prevFrameContaminated: false,
      })
      applyDiff(vt, log.render(prev, frame, false, true))
      prev = frame
    }

    renderOnce()
    // Shorten the second line so everything below shifts.
    tree.setLines(['AAAAAAAA', 'BB'])
    renderOnce()

    const snap = vt.snapshot()
    expectNoStale(snap, ['AAAAAAAA', 'BB'])
    // The full-width 8×B line must be gone.
    expect(snap.join('\n')).not.toContain('BBBBBBBB')
  })

  it('handles repeated alternating lengths without accumulating ghosts', () => {
    const tree = makeTree(['x'.repeat(20), 'stable'])
    const renderer = createRenderer(tree.root, stylePool)
    const log = new LogUpdate({ isTTY: true, stylePool })
    const vt = new VT()
    let prev = emptyFrame()

    for (let round = 0; round < 8; round++) {
      const width = round % 2 === 0 ? 20 : 3
      tree.setLines(['x'.repeat(width), 'stable'])
      layout(tree.root)
      const frame = renderer({
        frontFrame: prev,
        backFrame: emptyFrame(),
        isTTY: true,
        terminalWidth: W,
        terminalRows: V,
        altScreen: false,
        prevFrameContaminated: false,
      })
      applyDiff(vt, log.render(prev, frame, false, true))
      prev = frame

      const snap = vt.snapshot()
      expectNoStale(snap, ['x'.repeat(width), 'stable'])
      // Longest surviving x-run must equal the current width.
      const longest = Math.max(
        ...snap.map(row => (row.match(/x+/)?.[0] ?? '').length),
        0,
      )
      expect(longest).toBe(width)
    }
  })
})
