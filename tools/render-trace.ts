/**
 * Read-only instrumentation for diagnosing terminal rendering corruption.
 *
 * Load with:
 *   bun --preload ./tools/render-trace.ts ./src/entrypoints/cli.tsx
 *
 * Wraps process.stdout.write and records every chunk as an asciicast v2 file,
 * so a corrupted frame can be replayed offline (`asciinema play <file>` or
 * `bun run ./tools/render-trace-analyze.ts <file>`).
 *
 * Purely observational: each write is forwarded unchanged. No product code is
 * modified, and disabling via MINICLAUDE_RENDER_TRACE=0 leaves stdout untouched.
 *
 * Env:
 *   MINICLAUDE_RENDER_TRACE   output path (default ~/.claude/render-trace-<ts>.cast)
 *   MINICLAUDE_RENDER_TRACE_MAX_MB  stop recording past this size (default 32)
 */
import { appendFileSync, mkdirSync, statSync } from 'fs'
import { homedir } from 'os'
import { dirname, join } from 'path'

if (process.env.MINICLAUDE_RENDER_TRACE !== '0') {
  const outPath =
    process.env.MINICLAUDE_RENDER_TRACE ||
    join(homedir(), '.claude', `render-trace-${Date.now()}.cast`)
  const maxBytes =
    (Number(process.env.MINICLAUDE_RENDER_TRACE_MAX_MB) || 32) * 1024 * 1024

  try {
    mkdirSync(dirname(outPath), { recursive: true })
  } catch {
    /* directory already exists */
  }

  appendFileSync(
    outPath,
    JSON.stringify({
      version: 2,
      width: process.stdout.columns || 80,
      height: process.stdout.rows || 24,
      timestamp: Math.floor(Date.now() / 1000),
      env: { TERM: process.env.TERM || '', WT: process.env.WT_SESSION || '' },
    }) + '\n',
  )

  const start = performance.now()
  const originalWrite = process.stdout.write.bind(process.stdout)
  let buffer: string[] = []
  let droppedAfterLimit = false

  function flush(): void {
    if (buffer.length === 0) return
    const chunk = buffer.join('')
    buffer = []
    try {
      if (statSync(outPath).size + chunk.length > maxBytes) {
        if (!droppedAfterLimit) {
          droppedAfterLimit = true
          appendFileSync(
            outPath,
            JSON.stringify([
              (performance.now() - start) / 1000,
              'o',
              `\n[render-trace] size limit ${maxBytes} bytes reached; stopping\n`,
            ]) + '\n',
          )
        }
        return
      }
      appendFileSync(outPath, chunk)
    } catch {
      /* never break the session for a diagnostic */
    }
  }

  // Batch writes to avoid one syscall per frame; 250ms is short enough that a
  // crash still leaves usable evidence on disk.
  const flushTimer = setInterval(flush, 250)
  flushTimer.unref?.()

  process.stdout.write = function (
    chunk: string | Uint8Array,
    encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
    cb?: (err?: Error | null) => void,
  ): boolean {
    if (!droppedAfterLimit) {
      const text =
        typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf-8')
      buffer.push(JSON.stringify([(performance.now() - start) / 1000, 'o', text]) + '\n')
    }
    if (typeof encodingOrCb === 'function') {
      return originalWrite(chunk, encodingOrCb)
    }
    return originalWrite(chunk, encodingOrCb, cb)
  } as typeof process.stdout.write

  process.stdout.on('resize', () => {
    buffer.push(
      JSON.stringify([
        (performance.now() - start) / 1000,
        'r',
        `${process.stdout.columns || 80}x${process.stdout.rows || 24}`,
      ]) + '\n',
    )
  })

  process.on('exit', flush)

  process.stderr.write(
    `[render-trace] recording to ${outPath}\n` +
      `[render-trace] replay: asciinema play "${outPath}"\n` +
      `[render-trace] analyze: bun run ./tools/render-trace-analyze.ts "${outPath}"\n`,
  )
}
