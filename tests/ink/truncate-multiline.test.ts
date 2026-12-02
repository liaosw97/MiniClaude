import { beforeAll, describe, expect, it } from 'vitest'
import {
  appendChildNode,
  createNode,
  createTextNode,
  setStyle,
  type DOMElement,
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
 * The status line renders a multi-line command's stdout (claude-hud) inside a
 * single <Text wrap="truncate">. The truncate path in render-node-to-output.ts
 * used to truncate the WHOLE string (newlines and all) whenever any one line
 * exceeded the container width, collapsing every line down to one. The HUD
 * then showed only its first line after the first statusline command returned.
 *
 * The fix: truncate mode over multi-line text keeps every line, truncating each
 * overflowing line independently. This test pins that.
 */

const W = 24
const V = 8

const stylePool = new StylePool()
const charPool = new CharPool()
const hyperlinkPool = new HyperlinkPool()

// Minimal VT good enough for the emitted ANSI (glyphs + cursor moves).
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

let emptyFrame: () => Frame

beforeAll(() => {
  emptyFrame = (): Frame => ({
    screen: createScreen(0, 0, stylePool, charPool, hyperlinkPool),
    viewport: { width: W, height: V },
    cursor: { x: 0, y: 0, visible: true },
  })
})

/**
 * One <Text wrap="truncate"> holding a single text node with embedded
 * newlines — the shape StatusLine.tsx produces for statusLineText.
 */
function makeTruncateTree(text: string): {
  root: DOMElement
  renderOnce: (vt: VT, prev: Frame) => Frame
} {
  const root = createNode('ink-root')
  const box = createNode('ink-box')
  setStyle(box, { flexDirection: 'column' })
  appendChildNode(root, box)
  const textNode = createNode('ink-text')
  setStyle(textNode, { textWrap: 'truncate' })
  appendChildNode(textNode, createTextNode(text))
  appendChildNode(box, textNode)

  const renderer = createRenderer(root, stylePool)
  const log = new LogUpdate({ isTTY: true, stylePool })

  return {
    root,
    renderOnce(vt: VT, prev: Frame): Frame {
      root.yogaNode?.setWidth(W)
      root.yogaNode?.calculateLayout(W)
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
      return frame
    },
  }
}

describe('truncate mode over embedded newlines', () => {
  it('keeps every line when one line is wider than the container', () => {
    // Line 0 fits; line 1 overflows (30 > 24); line 2 fits. A whole-string
    // truncate would keep only a prefix of line 0 and drop lines 1-2.
    const text = ['[Opus] project git', 'X'.repeat(30), 'Context 45%'].join('\n')
    const tree = makeTruncateTree(text)
    const vt = new VT()
    const frame = tree.renderOnce(vt, emptyFrame())

    const visible = vt.snapshot()
      .map(l => l.replace(/\s+$/, ''))
      .filter(l => l.length > 0)

    // All three source lines must appear, each independently truncated to width.
    // The over-wide line keeps its own row (cut to W-1 chars + ellipsis) instead
    // of collapsing the whole block into line 0.
    expect(visible[0]).toBe('[Opus] project git')
    expect(visible[1]).toBe(`${'X'.repeat(W - 1)}…`)
    expect(visible[2]).toBe('Context 45%')
    expect(visible.length).toBe(3)
    void frame
  })
})
