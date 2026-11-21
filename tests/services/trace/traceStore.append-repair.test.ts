// tests/services/trace/traceStore.append-repair.test.ts
//
// 覆盖 trace JSONL 写入的两类真实故障：
// 1) 进程被 kill 时在行中留下半条记录 → 下一次 append 不得与残行合并（补换行）
// 2) 并发/交错写入造成一行里嵌着完整记录 → `trace repair` 打捞 + 丢弃残行
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

import {
  appendTraceRecord,
  repairTraceFile,
  salvageTraceRecords,
} from '../../../src/services/trace/traceStore'

let testDir: string
let configDir: string

beforeEach(() => {
  testDir = join(tmpdir(), `trace-repair-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)
  configDir = testDir
  mkdirSync(testDir, { recursive: true })
})

afterEach(() => {
  if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true })
})

function traceFilePath(sessionId: string, date = '2026-11-21'): string {
  return join(testDir, 'traces', date, `${sessionId}.jsonl`)
}

function readLines(path: string): string[] {
  return readFileSync(path, 'utf8').split('\n').filter(line => line.trim() !== '')
}

const record = (turn: number, body: unknown = { turn }) => ({
  type: 'request' as const,
  timestamp: '2026-11-21T00:00:00.000Z',
  data: { turn, body, method: 'POST', path: '/v1/messages' },
})

describe('appendTraceRecord 抗截断写入', () => {
  it('从半条记录之后追加时先补换行，避免把下一条记录吞进残行', async () => {
    const path = traceFilePath('session-truncated')
    mkdirSync(join(testDir, 'traces', '2026-11-21'), { recursive: true })
    // 模拟被 kill 时留下的半条记录（没有结尾换行）
    writeFileSync(path, '{"type":"response","timestamp":"2026-11-21T00:00:00.000Z","data":{"turn":1,"bo')

    await appendTraceRecord('session-truncated', record(2), '2026-11-21', configDir)

    const lines = readLines(path)
    expect(lines).toHaveLength(2)
    // 残行保持独立（仍不可解析），新记录必须是完整可解析的一行
    expect(() => JSON.parse(lines[0]!)).toThrow()
    expect(JSON.parse(lines[1]!).data.turn).toBe(2)
  })

  it('并发写入多条大记录后，每一行都能独立解析', async () => {
    const session = 'session-concurrent'
    const big = 'x'.repeat(200_000)
    await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        appendTraceRecord(session, record(i + 1, { big }), '2026-11-21', configDir),
      ),
    )

    const lines = readLines(traceFilePath(session))
    expect(lines).toHaveLength(6)
    const turns = lines.map(line => JSON.parse(line).data.turn).sort((a, b) => a - b)
    expect(turns).toEqual([1, 2, 3, 4, 5, 6])
  })
})

describe('salvageTraceRecords', () => {
  it('从交错行里打捞嵌入的完整记录', () => {
    const embedded = JSON.stringify(record(39))
    const corrupt = `{"type":"response","data":{"turn":38,"bo` + embedded + `dy":"tail"}`

    const found = salvageTraceRecords(corrupt)

    expect(found).toHaveLength(1)
    expect(found[0]!.type).toBe('request')
    expect(found[0]!.data.turn).toBe(39)
  })

  it('不把字符串里被转义的 {"type":"request"} 当成记录起点', () => {
    const payload = JSON.stringify({
      type: 'response',
      data: { turn: 5, body: { rawText: 'prefix {\\"type\\":\\"request\\"} suffix' } },
    })
    // 完整有效行不需要打捞，且不应误把内部转义文本当记录
    expect(() => JSON.parse(payload)).not.toThrow()
    expect(salvageTraceRecords(`garbage"${payload}"`).every(r => r.data.turn === 5)).toBe(true)
  })
})

describe('repairTraceFile', () => {
  it('丢弃损坏行、打捞嵌入记录、保留备份', async () => {
    const session = 'session-repair'
    const path = traceFilePath(session)
    mkdirSync(join(testDir, 'traces', '2026-11-21'), { recursive: true })

    const good1 = JSON.stringify(record(1))
    const good2 = JSON.stringify({
      type: 'response',
      timestamp: '2026-11-21T00:00:01.000Z',
      data: { turn: 2, body: { choices: [] }, status: 200 },
    })
    const embedded = JSON.stringify(record(3))
    // 形态：残行 + 完整记录 + 残行（2026-11-10 真实文件的 turn=38/39 就是这种）
    const corrupt = `{"type":"response","data":{"turn":2,"bo${embedded}dy":"tail"`

    writeFileSync(path, [good1, good2, corrupt, 'not json at all', ''].join('\n'))

    const report = await repairTraceFile(path)

    expect(report.dropped).toBe(2)
    expect(report.salvaged).toBe(1)
    expect(report.kept).toBe(3)
    expect(report.backupPath && existsSync(report.backupPath)).toBe(true)

    const lines = readLines(path)
    expect(lines).toHaveLength(3)
    expect(lines.map(line => JSON.parse(line).data.turn)).toEqual([1, 2, 3])
  })
})
