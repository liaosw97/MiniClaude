/**
 * Measure how many terminal cells a glyph actually occupies.
 *
 *   bun run ./tools/measure-glyph-width.ts
 *
 * Background: Ink computes widths with `ambiguousIsNarrow: true`
 * (src/ink/stringWidth.ts:218), i.e. East-Asian "Ambiguous" characters
 * (─ → — ● █ │ … ①) count as 1 cell. Many CJK console fonts in Chinese
 * Windows (MS Gothic, NSimSun, Sarasa...) render them 2 cells wide. When the
 * two disagree, every line containing such a glyph desyncs by one column and
 * text appears to drift or split.
 *
 * Method: write the glyph, ask the terminal for the cursor column (DECXCPR,
 * CSI ? 6 n), subtract the column before writing. Needs a TTY on stdin/stdout.
 *
 * Must run in the SAME terminal + font profile where the corruption appears.
 * Run with the app closed: raw mode and stdin are taken over briefly.
 */

import { stringWidth } from '../src/ink/stringWidth.js'

/**
 * Glyphs are grouped by why they matter:
 *  - ambiguous: EAW=Ambiguous. Ink says 1; CJK fonts often render 2.
 *  - spinner:   the actual spinner cycle characters (src/components/Spinner/utils.ts:8).
 *  - emoji:     both simple and VS16/ZWJ/regional-indicator sequences.
 *  - control:   known-width anchors to validate the measurement itself.
 */
const GLYPHS = [
  { ch: '─', cp: 0x2500, name: 'BOX DRAWINGS LIGHT HORIZONTAL' },
  { ch: '│', cp: 0x2502, name: 'BOX DRAWINGS LIGHT VERTICAL' },
  { ch: '→', cp: 0x2192, name: 'RIGHTWARDS ARROW' },
  { ch: '—', cp: 0x2014, name: 'EM DASH' },
  { ch: '●', cp: 0x25cf, name: 'BLACK CIRCLE' },
  { ch: '█', cp: 0x2588, name: 'FULL BLOCK' },
  { ch: '…', cp: 0x2026, name: 'HORIZONTAL ELLIPSIS' },
  { ch: '①', cp: 0x2460, name: 'CIRCLED DIGIT ONE' },
  { ch: '╱', cp: 0x2571, name: 'BOX DRAWINGS LIGHT DIAGONAL' },
  // Spinner cycle — '·' and '✽' are Ambiguous, the rest are Neutral.
  { ch: '·', cp: 0x00b7, name: 'MIDDLE DOT (spinner frame 0)' },
  { ch: '✢', cp: 0x2722, name: 'spinner frame' },
  { ch: '✳', cp: 0x2733, name: 'spinner frame' },
  { ch: '✶', cp: 0x2736, name: 'spinner frame' },
  { ch: '✻', cp: 0x273b, name: 'spinner frame' },
  { ch: '✽', cp: 0x273d, name: 'spinner frame (Ambiguous)' },
  // Emoji: simple, VS16-emoji-presentation, keycap, regional indicator, ZWJ.
  { ch: '👋', cp: 0x1f44b, name: 'emoji (simple)' },
  { ch: '✅', cp: 0x2705, name: 'emoji (BMP, no VS16)' },
  { ch: '❤️', cp: 0x2764, name: 'emoji + VS16' },
  { ch: '1️⃣', cp: 0x0031, name: 'keycap sequence' },
  { ch: '🇨🇳', cp: 0x1f1e8, name: 'regional indicator pair' },
  { ch: '👨‍👩‍👧', cp: 0x1f468, name: 'ZWJ family sequence' },
  { ch: '你', cp: 0x4f60, name: 'CJK (control: known wide)' },
  { ch: 'a', cp: 0x0061, name: 'ASCII (control: known narrow)' },
]

/**
 * What Ink assumes for a glyph — asked of Ink itself.
 *
 * This used to be a hand-maintained copy of the width ranges in
 * src/ink/stringWidth.ts. That copy drifted: it claimed ✅ (U+2705) was 1 cell
 * while Ink reports 2, so the probe called a correct terminal a mismatch.
 * Delegating removes the whole class of "the probe's model is wrong" bugs,
 * which is the failure mode this tool already got burned by once.
 *
 * Note this also respects the runtime: under Bun it is Bun.stringWidth, under
 * Node the JS fallback — exactly what the app itself would compute.
 */
export function inkAssumedWidth(cp: number, ch?: string): number {
  return stringWidth(ch ?? String.fromCodePoint(cp))
}

/** `ch` carries the full cluster (emoji sequences span several codepoints). */
export type Measurement = { cp: number; ch: string; measured: number | undefined }
export type Verdict =
  | { kind: 'no-data'; timeouts: number }
  | { kind: 'incomplete'; measured: number; timeouts: number }
  | { kind: 'consistent' }
  | { kind: 'mismatch'; count: number; examples: string[] }

/**
 * Decide what a batch of measurements actually proves.
 *
 * The critical rule: zero usable measurements proves NOTHING. An earlier
 * version of this tool reported "consistent, defect B excluded" when every
 * query had timed out, because "no mismatches" and "no data" were conflated.
 * Exit codes: 0 consistent, 1 mismatch, 2 no usable data.
 */
export function evaluate(measurements: Measurement[]): Verdict {
  let mismatches = 0
  let measured = 0
  let timeouts = 0
  const examples: string[] = []
  for (const { cp, ch, measured: value } of measurements) {
    const usable = value !== undefined && !Number.isNaN(value as number)
    if (!usable) {
      if (value === undefined) timeouts++
      continue
    }
    measured++
    const assumed = inkAssumedWidth(cp, ch)
    if (value !== assumed) {
      mismatches++
      examples.push(`${ch} 实测${value} 假设${assumed}`)
    }
  }
  if (measured === 0) return { kind: 'no-data', timeouts }
  if (mismatches > 0) return { kind: 'mismatch', count: mismatches, examples }
  if (timeouts > 0) return { kind: 'incomplete', measured, timeouts }
  return { kind: 'consistent' }
}

export function verdictExitCode(verdict: Verdict): 0 | 1 | 2 {
  switch (verdict.kind) {
    case 'no-data':
      return 2
    case 'mismatch':
      return 1
    default:
      return 0
  }
}

// Only run the interactive probe when executed directly. Tests import
// evaluate() / inkAssumedWidth() from this file without a TTY.
const isDirectRun =
  typeof process.argv[1] === 'string' &&
  /measure-glyph-width\.[cm]?[jt]s$/.test(process.argv[1])

if (isDirectRun && (!process.stdin.isTTY || !process.stdout.isTTY)) {
  console.error('需要 TTY：请在真实终端里运行（不要在管道/Cron 中运行）')
  process.exit(2)
}

const stdin = process.stdin
const stdout = process.stdout
const timeoutMs = Number(process.env.WIDTH_PROBE_TIMEOUT_MS) || 800

type Pos = { row: number; col: number }

/**
 * Ask the terminal for the cursor position. Resolves undefined on timeout.
 *
 * Sends BOTH forms: DECXCPR (`CSI ? 6 n` → `CSI ? row;col R`) and plain DSR
 * (`CSI 6 n` → `CSI row;col R`). Terminals differ in which they answer; asking
 * both costs nothing because responses are distinguishable.
 */
function queryCursorPosition(): Promise<Pos | undefined> {
  return new Promise(resolve => {
    let collected = ''
    const onData = (chunk: Buffer | string): void => {
      collected += chunk.toString('utf8')
      const m = collected.match(/\x1b\[\??(\d+);(\d+)R/)
      if (m) {
        cleanup()
        resolve({ row: Number(m[1]), col: Number(m[2]) })
      }
    }
    const timer = setTimeout(() => {
      cleanup()
      if (process.env.WIDTH_PROBE_DEBUG && collected.length > 0) {
        process.stderr.write(
          `[probe] no CPR match; received: ${JSON.stringify(collected.slice(0, 120))}\n`,
        )
      } else if (process.env.WIDTH_PROBE_DEBUG) {
        process.stderr.write('[probe] no data at all (terminal ignored DSR)\n')
      }
      resolve(undefined)
    }, timeoutMs)
    const cleanup = (): void => {
      clearTimeout(timer)
      stdin.off('data', onData)
    }
    stdin.on('data', onData)
    stdout.write('\x1b[?6n')
    stdout.write('\x1b[6n')
  })
}

async function measure(glyph: string): Promise<number | undefined> {
  // Park at column 1 of the current line, measure, then measure again after
  // writing the glyph. Two probes per glyph cancel out any auto-wrap surprise.
  stdout.write('\r\x1b[K')
  const before = await queryCursorPosition()
  if (!before) return undefined
  stdout.write(glyph)
  const after = await queryCursorPosition()
  if (!after) return undefined
  stdout.write('\r\x1b[K')
  if (after.row !== before.row) {
    // Glyph wrapped the line: width is at least (columns - before.col + 1) + ...
    // Treat as "too wide for the remaining space" and retry on a fresh line
    // starting at column 1 — that only helps when the glyph itself fits.
    return Number.NaN
  }
  return after.col - before.col
}

async function main(): Promise<void> {
  const wasRaw = stdin.isRaw
  stdin.setRawMode?.(true)
  stdin.resume()

  stdout.write('\n字体宽度实测（与 Ink 的假设对照）\n')
  stdout.write(`终端: ${stdout.columns ?? '?'}x${stdout.rows ?? '?'}  TERM=${process.env.TERM ?? ''}  WT=${process.env.WT_SESSION ? 'yes' : 'no'}\n\n`)
  stdout.write('字符  码位     实测   Ink 假设  一致?\n')
  stdout.write('----  -------  ----   --------  -----\n')

  const measurements: Measurement[] = []
  for (const { ch, cp } of GLYPHS) {
    const measured = await measure(ch)
    measurements.push({ cp, ch, measured })
    const inkAssumed = inkAssumedWidth(cp, ch)
    const hasValue = measured !== undefined && !Number.isNaN(measured)
    const shown = measured === undefined ? 'timeout' : Number.isNaN(measured) ? 'wrap' : String(measured)
    const cell = !hasValue
      ? 'NO-DATA'
      : measured === inkAssumed
        ? 'OK'
        : 'MISMATCH'
    // Pad by display width so emoji/ZWJ clusters don't skew the table.
    const label = ch.padEnd(Math.max(10, ch.length + 4))
    stdout.write(
      `${label} U+${cp.toString(16).toUpperCase().padStart(4, '0')}   ${shown.padEnd(6)} ${String(inkAssumed).padEnd(9)} ${cell}\n`,
    )
  }

  const verdict = evaluate(measurements)
  stdout.write('\n')
  switch (verdict.kind) {
    case 'no-data':
      stdout.write(
        `结论：无有效数据（${verdict.timeouts} 项全部超时）—— **本次实测无效，不能据此排除缺陷 B**。\n` +
          '终端没有响应光标位置查询（DSR / DECXCPR）。可能原因：\n' +
          '  · 在 tmux / screen / IDE 内嵌终端中运行，查询被中间层吞掉\n' +
          '  · 该终端实现不支持 CSI 6 n\n' +
          '建议：直接在 Windows Terminal 原生窗口运行；或设置 WIDTH_PROBE_DEBUG=1 查看收到的原始字节。\n',
      )
      break
    case 'mismatch':
      stdout.write(
        `结论：发现 ${verdict.count} 处不一致 —— 缺陷 B 成立。\n` +
          `  不一致项：${verdict.examples.join('；')}\n` +
          '建议：把终端字体换成 Cascadia Mono / JetBrains Mono，或按文档 §6.2 做宽度自适应。\n',
      )
      break
    case 'incomplete':
      stdout.write(
        `结论：已测得的 ${verdict.measured} 项与 Ink 一致，但 ${verdict.timeouts} 项无数据——结论不完整，建议重跑。\n`,
      )
      break
    case 'consistent':
      stdout.write('结论：字体宽度与 Ink 的假设一致，缺陷 B（EAW 宽度不一致）可以排除。\n')
      break
  }

  stdin.setRawMode?.(wasRaw ?? false)
  stdin.pause()
  process.exit(verdictExitCode(verdict))
}

if (isDirectRun) {
  void main()
}
