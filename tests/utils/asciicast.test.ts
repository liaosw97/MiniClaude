import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Asciicast recording used to be gated behind USER_TYPE === 'ant'. It is now
 * an ordinary opt-in (CLAUDE_CODE_TERMINAL_RECORDING=1) so external users can
 * capture evidence for terminal-rendering bugs. These tests pin:
 *
 *   1. the gate is the env var alone (no USER_TYPE requirement)
 *   2. recording stays opt-in (silent when the var is unset)
 *   3. the on-disk file is capped so a diagnostic can't fill the disk
 */

type Sink = {
  appended: Array<{ path: string; content: string }>
  writeFns: Array<(content: string) => void>
}
// vi.resetModules() re-creates mock factories, so the collectors must live on
// globalThis to survive the module registry reset.
const sink: Sink = ((globalThis as any).__asciicastTestSink ??= {
  appended: [],
  writeFns: [],
})
const appended = sink.appended
const capturedWriteFns = sink.writeFns

// Body chunks go through fs/promises appendFile (the header uses
// fsOperations.appendFileSync), so both must be intercepted.
vi.mock('fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('fs/promises')>()
  return {
    ...actual,
    appendFile: vi.fn(async (path: string, content: string) => {
      sink.appended.push({ path, content })
    }),
    rename: vi.fn(async () => {}),
  }
})

vi.mock('../../src/utils/fsOperations.js', () => ({
  getFsImplementation: () => ({
    mkdirSync: vi.fn(),
    appendFileSync: (path: string, content: string) => {
      appended.push({ path, content })
    },
    readdirSync: () => [],
  }),
}))

vi.mock('../../src/utils/cleanupRegistry.js', () => ({
  registerCleanup: vi.fn(),
}))

// Route the buffered writer straight to the recorder's own writeFn so the
// size-cap logic runs synchronously inside the test.
vi.mock('../../src/utils/bufferedWriter.js', () => ({
  createBufferedWriter: (opts: { writeFn: (content: string) => void }) => {
    capturedWriteFns.push(opts.writeFn)
    return {
      write: (content: string) => opts.writeFn(content),
      flush: vi.fn(),
      dispose: vi.fn(),
    }
  },
}))

vi.mock('../../src/utils/debug.js', () => ({
  logForDebugging: vi.fn(),
}))

import {
  _resetRecordingStateForTesting,
  getRecordFilePath,
  installAsciicastRecorder,
} from '../../src/utils/asciicast.js'

const ENV_KEYS = [
  'USER_TYPE',
  'CLAUDE_CODE_TERMINAL_RECORDING',
  'CLAUDE_CODE_TERMINAL_RECORDING_MAX_MB',
] as const

const originalStdoutWrite = process.stdout.write

/** appendFile is chained through a promise; let it settle before asserting. */
function flushPromises(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}

function resetEnv(): void {
  for (const key of ENV_KEYS) delete process.env[key]
  _resetRecordingStateForTesting()
}

describe('asciicast recording gate', () => {
  const saved: Record<string, string | undefined> = {}

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      saved[key] = process.env[key]
      delete process.env[key]
    }
    _resetRecordingStateForTesting()
  })

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
    _resetRecordingStateForTesting()
  })

  it('stays disabled when the opt-in env var is absent', () => {
    expect(getRecordFilePath()).toBeNull()
  })

  it('records for non-ant users when explicitly opted in', () => {
    // No USER_TYPE at all — the old gate would have returned null here.
    process.env.CLAUDE_CODE_TERMINAL_RECORDING = '1'
    const path = getRecordFilePath()
    expect(path).not.toBeNull()
    expect(path!.endsWith('.cast')).toBe(true)
  })

  it('treats falsy values as opt-out', () => {
    process.env.CLAUDE_CODE_TERMINAL_RECORDING = '0'
    expect(getRecordFilePath()).toBeNull()
  })
})

describe('asciicast size cap', () => {
  beforeEach(() => {
    appended.length = 0
    resetEnv()
    process.stdout.write = originalStdoutWrite
  })

  afterEach(() => {
    process.stdout.write = originalStdoutWrite
    resetEnv()
  })

  async function installWithLimitMb(limitMb: string): Promise<void> {
    process.env.CLAUDE_CODE_TERMINAL_RECORDING = '1'
    process.env.CLAUDE_CODE_TERMINAL_RECORDING_MAX_MB = limitMb
    _resetRecordingStateForTesting()
    installAsciicastRecorder()
  }

  it('stops appending once the file limit is exceeded', async () => {
    await installWithLimitMb('0.001') // 1 KiB

    appended.length = 0

    // Go through the wrapped stream so the recorder's own accounting runs.
    process.stdout.write('a'.repeat(400))
    process.stdout.write('b'.repeat(400))
    // Trips the cap: this chunk must NOT reach disk, nor must anything after.
    process.stdout.write('c'.repeat(400))
    process.stdout.write('d'.repeat(400))
    await flushPromises()

    const bodies = appended.map(e => JSON.parse(e.content.trim())[2] as string)
    expect(bodies.map(b => b.length)).toEqual([400, 400])
    expect(bodies.every(b => /^a+$|^b+$/.test(b))).toBe(true)
  })

  it('keeps recording below the limit', async () => {
    await installWithLimitMb('64')
    appended.length = 0

    process.stdout.write('payload-1\n')
    process.stdout.write('payload-2\n')
    await flushPromises()

    // Each chunk is an asciicast event: [elapsed, "o", text]
    const bodies = appended.map(e => JSON.parse(e.content.trim())[2] as string)
    expect(bodies).toEqual(['payload-1\n', 'payload-2\n'])
  })
})
