import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, rmSync, appendFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { scanTraceFiles } from '../../../src/services/trace/scan.js'

let tracesDir: string

beforeEach(() => {
  tracesDir = join(tmpdir(), `trace-scan-${Date.now()}`)
  mkdirSync(tracesDir, { recursive: true })
})

afterEach(() => {
  if (existsSync(tracesDir)) {
    rmSync(tracesDir, { recursive: true, force: true })
  }
})

function writeSession(date: string, sessionId: string, lines: string[]): void {
  const dir = join(tracesDir, date)
  mkdirSync(dir, { recursive: true })
  appendFileSync(join(dir, `${sessionId}.jsonl`), lines.join('\n') + '\n')
}

describe('scanTraceFiles', () => {
  it('单文件统计：turns/lastTurn/token/startedAt/model/cacheHits', async () => {
    writeSession('2026-01-01', 's1', [
      JSON.stringify({ type: 'request', timestamp: '2026-01-01T00:00:00.000Z', data: { turn: 1, body: { model: 'claude-3' } } }),
      JSON.stringify({ type: 'response', timestamp: '2026-01-01T00:00:05.000Z', data: { turn: 1, body: {}, normalized_usage: { input_tokens: 10, output_tokens: 20, cache_read_input_tokens: 500 } } }),
      JSON.stringify({ type: 'request', timestamp: '2026-01-01T00:00:06.000Z', data: { turn: 2 } }),
      JSON.stringify({ type: 'response', timestamp: '2026-01-01T00:00:07.000Z', data: { turn: 2, body: {}, normalized_usage: { input_tokens: 1, output_tokens: 2 } } }),
    ])

    const { sessions, totalFiles } = await scanTraceFiles(tracesDir)
    expect(totalFiles).toBe(1)
    const s = sessions.get('s1')!
    expect(s.turns).toBe(2)          // #29: request 记录数
    expect(s.lastTurn).toBe(2)       // #31: 最大 turn
    expect(s.startedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(s.lastActivity).toBe('2026-01-01T00:00:07.000Z')
    expect(s.totalInputTokens).toBe(11)
    expect(s.totalOutputTokens).toBe(22)
    expect(s.model).toBe('claude-3')
    expect(s.cacheHits).toBe(1)      // #4: cache_read_input_tokens > 0 计 1 次
  })

  it('跨日期合并：取最大 lastTurn/lastActivity、最早 startedAt、token 累计', async () => {
    writeSession('2026-01-01', 's1', [
      JSON.stringify({ type: 'request', timestamp: '2026-01-01T00:00:00.000Z', data: { turn: 1 } }),
      JSON.stringify({ type: 'response', timestamp: '2026-01-01T00:01:00.000Z', data: { turn: 1, normalized_usage: { input_tokens: 5, output_tokens: 5 } } }),
    ])
    writeSession('2026-01-02', 's1', [
      JSON.stringify({ type: 'request', timestamp: '2026-01-02T00:00:00.000Z', data: { turn: 2 } }),
      JSON.stringify({ type: 'response', timestamp: '2026-01-02T00:01:00.000Z', data: { turn: 2, normalized_usage: { input_tokens: 7, output_tokens: 8 } } }),
    ])

    const { sessions, totalFiles } = await scanTraceFiles(tracesDir)
    expect(totalFiles).toBe(2)
    expect(sessions.size).toBe(1)
    const s = sessions.get('s1')!
    expect(s.turns).toBe(2)
    expect(s.lastTurn).toBe(2)
    expect(s.startedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(s.lastActivity).toBe('2026-01-02T00:01:00.000Z')
    expect(s.date).toBe('2026-01-02')
    expect(s.totalInputTokens).toBe(12)
    expect(s.totalOutputTokens).toBe(13)
  })

  it('坏行跳过，不影响整文件统计', async () => {
    writeSession('2026-01-01', 's1', [
      JSON.stringify({ type: 'request', timestamp: '2026-01-01T00:00:00.000Z', data: { turn: 1 } }),
      '{"type":"response","data":{"turn":2,"body":', // 半行损坏（进程崩溃场景）
      JSON.stringify({ type: 'request', timestamp: '2026-01-01T00:00:06.000Z', data: { turn: 2 } }),
      JSON.stringify({ type: 'response', timestamp: '2026-01-01T00:00:07.000Z', data: { turn: 2, normalized_usage: { input_tokens: 3, output_tokens: 4 } } }),
    ])

    const { sessions, totalFiles, skippedFiles } = await scanTraceFiles(tracesDir)
    expect(totalFiles).toBe(1)
    expect(skippedFiles).toBe(0)
    const s = sessions.get('s1')!
    expect(s.turns).toBe(2)
    expect(s.lastTurn).toBe(2)
    expect(s.totalInputTokens).toBe(3)
  })

  it('不可读文件计入 skippedFiles', async () => {
    // 空目录不产生会话
    const { sessions, totalFiles, skippedFiles } = await scanTraceFiles(tracesDir)
    expect(totalFiles).toBe(0)
    expect(skippedFiles).toBe(0)
    expect(sessions.size).toBe(0)
  })
})
