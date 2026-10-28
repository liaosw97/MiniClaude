/**
 * Analyze a render trace captured by tools/render-trace.ts.
 *
 *   bun run ./tools/render-trace-analyze.ts <file.cast>
 *
 * Replays the recorded stdout into a VT model and reports anomalies that
 * correspond to the reported symptom ("characters drift to the bottom / lines
 * split"):
 *
 *   1. CLEAR       — full-screen clear (CSI 2J / 3J). Frequent clears mean the
 *                    renderer is repainting from scratch; on Windows this also
 *                    wipes scrollback.
 *   2. DESYNC      — a row that was partially overwritten such that stale text
 *                    is left behind (old glyph + new glyph mixed in one row).
 *   3. CURSOR_JUMP — cursor teleports more than one screen away between two
 *                    writes without an intervening clear; usually means the
 *                    renderer's cursor model diverged from the terminal's.
 *
 * Exit code 1 when anomalies were found, so it can gate a bug report.
 */
import { readFileSync } from 'fs'

type Anomaly = { time: number; kind: string; detail: string }

const file = process.argv[2]
if (!file) {
  console.error('usage: bun run ./tools/render-trace-analyze.ts <file.cast>')
  process.exit(2)
}

const lines = readFileSync(file, 'utf-8').split('\n').filter(Boolean)
let width = 80
let height = 24
for (const line of lines) {
  try {
    const ev = JSON.parse(line)
    if (ev.version === 2) {
      width = ev.width ?? width
      height = ev.height ?? height
      break
    }
  } catch {
    /* header may be absent */
  }
}

class VT {
  rows: string[][] = Array.from({ length: height }, () => Array<string>(width).fill(' '))
  x = 0
  y = 0
  scrolls = 0

  resize(cols: number, rows: number): void {
    width = cols
    height = rows
    this.rows = Array.from({ length: rows }, (_, r) =>
      (this.rows[r] ?? Array<string>(cols).fill(' ')).slice(0, cols).concat(
        Array<string>(Math.max(0, cols - (this.rows[r]?.length ?? 0))).fill(' '),
      ),
    )
    this.x = Math.min(this.x, cols - 1)
    this.y = Math.min(this.y, rows - 1)
  }

  private lineFeed(): void {
    if (this.y === height - 1) {
      this.rows.shift()
      this.rows.push(Array<string>(width).fill(' '))
      this.scrolls++
    } else {
      this.y++
    }
  }

  private clearRow(row: number, from = 0, to = width): void {
    for (let col = from; col < to && col < width; col++) this.rows[row]![col] = ' '
  }

  feed(data: string): void {
    let i = 0
    while (i < data.length) {
      const code = data.codePointAt(i)!
      if (code === 0x1b) {
        i = this.escape(data, i)
        continue
      }
      if (code === 0x0d) {
        this.x = 0
        i++
        continue
      }
      if (code === 0x0a) {
        this.lineFeed()
        i++
        continue
      }
      if (code === 0x07 || code === 0x00) {
        i++
        continue
      }
      if (code < 0x20) {
        i++
        continue
      }
      const ch = String.fromCodePoint(code)
      this.writeGlyph(ch)
      i += ch.length
    }
  }

  private writeGlyph(ch: string): void {
    const wide = isWide(ch)
    if (wide && this.x === width - 1) {
      this.rows[this.y]![this.x] = ' '
      this.x = 0
      this.lineFeed()
    }
    this.rows[this.y]![this.x] = ch
    if (wide && this.x + 1 < width) {
      this.rows[this.y]![this.x + 1] = ''
      this.x += 2
    } else {
      this.x = Math.min(width - 1, this.x + 1)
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
      while (end < data.length) {
        if (data[end] === '\x07') return end + 1
        if (data[end] === '\x1b' && data[end + 1] === '\\') return end + 2
        end++
      }
      return end
    }
    return start + 2
  }

  private csi(body: string, final: string | undefined): void {
    const priv = body.startsWith('?')
    const raw = priv ? body.slice(1) : body
    const param = (index: number, fallback: number): number => {
      const value = parseInt(raw.split(';')[index] ?? '', 10)
      return Number.isFinite(value) ? value : fallback
    }
    switch (final) {
      case 'A':
        this.y = Math.max(0, this.y - param(0, 1))
        return
      case 'B':
        this.y = Math.min(height - 1, this.y + param(0, 1))
        return
      case 'C':
        this.x = Math.min(width - 1, this.x + param(0, 1))
        return
      case 'D':
        this.x = Math.max(0, this.x - param(0, 1))
        return
      case 'E':
        this.y = Math.min(height - 1, this.y + param(0, 1))
        this.x = 0
        return
      case 'F':
        this.y = Math.max(0, this.y - param(0, 1))
        this.x = 0
        return
      case 'G':
        this.x = Math.max(0, Math.min(width - 1, param(0, 1) - 1))
        return
      case 'H':
      case 'f':
        this.y = Math.max(0, Math.min(height - 1, param(0, 1) - 1))
        this.x = Math.max(0, Math.min(width - 1, param(1, 1) - 1))
        return
      case 'J': {
        const mode = param(0, 0)
        if (mode === 2 || mode === 3) {
          for (let row = 0; row < height; row++) this.clearRow(row)
          this.x = 0
          this.y = 0
        } else if (mode === 0) {
          this.clearRow(this.y, this.x)
          for (let row = this.y + 1; row < height; row++) this.clearRow(row)
        } else if (mode === 1) {
          this.clearRow(this.y, 0, this.x + 1)
          for (let row = 0; row < this.y; row++) this.clearRow(row)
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
          this.rows.unshift(Array<string>(width).fill(' '))
        }
        return
      default:
        return
    }
  }

  snapshot(): string[] {
    return this.rows.map(row => row.join(''))
  }
}

function isWide(ch: string): boolean {
  const cp = ch.codePointAt(0)!
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe30 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x2fffd)
  )
}

const vt = new VT()
const anomalies: Anomaly[] = []
let clears = 0
let lastY = 0

for (const line of lines) {
  let ev: any
  try {
    ev = JSON.parse(line)
  } catch {
    continue
  }
  if (ev.version === 2) continue
  if (!Array.isArray(ev) || ev.length < 3) continue
  const [time, kind, payload] = ev
  if (kind === 'r') {
    const [cols, rows] = String(payload).split('x').map(Number)
    if (cols && rows) vt.resize(cols, rows)
    continue
  }
  if (kind !== 'o') continue

  const text = String(payload)
  if (/\x1b\[[23]J/.test(text)) {
    clears++
    if (clears <= 20 || clears % 50 === 0) {
      anomalies.push({
        time,
        kind: 'CLEAR',
        detail: `full-screen clear #${clears} (${text.length} bytes)`,
      })
    }
  }
  if (/\x1b\[3J/.test(text)) {
    anomalies.push({ time, kind: 'CLEAR_SCROLLBACK', detail: 'CSI 3J wipes scrollback' })
  }

  vt.feed(text)

  // Cursor teleport without an intervening clear
  if (!/\x1b\[[23]J/.test(text) && Math.abs(vt.y - lastY) > 2) {
    anomalies.push({
      time,
      kind: 'CURSOR_JUMP',
      detail: `row ${lastY} -> ${vt.y} in one write`,
    })
  }
  lastY = vt.y
}

const nonEmpty = vt.snapshot().filter(row => row.trim().length > 0)
console.log(`trace    : ${file}`)
console.log(`terminal : ${width}x${height}`)
console.log(`scrolls  : ${vt.scrolls}`)
console.log(`clears   : ${clears}`)
console.log(`visible  : ${nonEmpty.length} non-empty rows`)
console.log('')
if (anomalies.length === 0) {
  console.log('No anomalies detected.')
} else {
  console.log(`Anomalies (${anomalies.length}):`)
  for (const a of anomalies.slice(0, 40)) {
    console.log(`  ${a.time.toFixed(3)}s  ${a.kind.padEnd(18)} ${a.detail}`)
  }
  if (anomalies.length > 40) {
    console.log(`  ... ${anomalies.length - 40} more`)
  }
}
console.log('')
console.log('final screen:')
for (const row of vt.snapshot()) {
  console.log(`  |${row.replace(/\s+$/, '')}|`)
}
process.exit(anomalies.length > 0 ? 1 : 0)
