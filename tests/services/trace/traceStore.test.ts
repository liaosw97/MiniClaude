import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { existsSync, rmSync, mkdirSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

let testDir: string

beforeEach(() => {
  testDir = join(tmpdir(), `trace-test-${Date.now()}`)
  mkdirSync(testDir, { recursive: true })
})

afterEach(() => {
  if (existsSync(testDir)) {
    rmSync(testDir, { recursive: true, force: true })
  }
})

describe('getTracesDir', () => {
  it('should return traces directory path', async () => {
    const { getTracesDir } = await import('../../../src/services/trace/traceStore')
    const result = getTracesDir(testDir)
    expect(result).toBe(join(testDir, 'traces'))
  })
})

describe('getTraceFilePath', () => {
  it('should return trace file path with date', async () => {
    const { getTraceFilePath } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'test-session-123'
    const date = '2026-05-29'
    const result = getTraceFilePath(sessionId, date, testDir)
    expect(result).toBe(join(testDir, 'traces', date, `${sessionId}.jsonl`))
  })

  it('should use today date when date not provided', async () => {
    const { getTraceFilePath } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'test-session-123'
    const result = getTraceFilePath(sessionId, undefined, testDir)
    const today = new Date().toISOString().split('T')[0]
    expect(result).toBe(join(testDir, 'traces', today, `${sessionId}.jsonl`))
  })
})

describe('getIndexPath', () => {
  it('should return index.json path', async () => {
    const { getIndexPath } = await import('../../../src/services/trace/traceStore')
    const result = getIndexPath(testDir)
    expect(result).toBe(join(testDir, 'traces', 'index.json'))
  })
})

describe('appendTraceRecord', () => {
  it('should create JSONL file and append record', async () => {
    const { appendTraceRecord, getTraceFilePath } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'test-session-123'
    const date = '2026-05-29'
    const record = { type: 'request', timestamp: '2026-05-29T10:00:00Z', data: { body: { test: true } } }

    await appendTraceRecord(sessionId, record, date, testDir)
    await new Promise(r => setTimeout(r, 100))

    const filePath = getTraceFilePath(sessionId, date, testDir)
    expect(existsSync(filePath)).toBe(true)

    const content = require('fs').readFileSync(filePath, 'utf-8')
    const lines = content.trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])).toEqual(record)
  })

  it('should append multiple records as separate lines', async () => {
    const { appendTraceRecord, getTraceFilePath } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'test-session-456'
    const date = '2026-05-29'
    const record1 = { type: 'request', timestamp: '2026-05-29T10:00:00Z', data: {} }
    const record2 = { type: 'response', timestamp: '2026-05-29T10:00:01Z', data: {} }

    await appendTraceRecord(sessionId, record1, date, testDir)
    await appendTraceRecord(sessionId, record2, date, testDir)
    await new Promise(r => setTimeout(r, 100))

    const filePath = getTraceFilePath(sessionId, date, testDir)
    const content = require('fs').readFileSync(filePath, 'utf-8')
    const lines = content.trim().split('\n')
    expect(lines).toHaveLength(2)
  })

  it('serializes concurrent large appends into complete JSONL records', async () => {
    const { appendTraceRecord, getTraceFilePath } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'test-session-concurrent-large'
    const date = '2026-05-29'
    const records = Array.from({ length: 8 }, (_, i) => ({
      type: 'response' as const,
      timestamp: `2026-05-29T10:00:0${i}Z`,
      data: { body: { marker: `record-${i}`, content: 'x'.repeat(512 * 1024) } },
    }))

    await Promise.all(records.map(record => appendTraceRecord(sessionId, record, date, testDir)))

    const content = require('fs').readFileSync(getTraceFilePath(sessionId, date, testDir), 'utf-8')
    const lines = content.trim().split('\n')
    expect(lines).toHaveLength(records.length)
    const parsed = lines.map(line => JSON.parse(line))
    expect(new Set(parsed.map(record => record.data.body.marker))).toEqual(
      new Set(records.map(record => record.data.body.marker)),
    )
  })
  it('should not throw on write failure and log warning', async () => {
    const { appendTraceRecord } = await import('../../../src/services/trace/traceStore')
    const readonlyDir = '/nonexistent/path'
    const sessionId = 'test-session'
    const record = { type: 'request', timestamp: '2026-05-29T10:00:00Z', data: {} }

    await expect(appendTraceRecord(sessionId, record, '2026-05-29', readonlyDir)).resolves.toBeUndefined()
  })
})

describe('createSessionEntry', () => {
  it('should create index.json with session entry', async () => {
    const { createSessionEntry, getIndexPath } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'test-session-123'
    const model = 'claude-3-opus'

    await createSessionEntry(sessionId, model, testDir)
    await new Promise(r => setTimeout(r, 100))

    const indexPath = getIndexPath(testDir)
    expect(existsSync(indexPath)).toBe(true)

    const content = require('fs').readFileSync(indexPath, 'utf-8')
    const index = JSON.parse(content)
    expect(index.sessions).toHaveLength(1)
    expect(index.sessions[0].id).toBe(sessionId)
    expect(index.sessions[0].model).toBe(model)
    expect(index.sessions[0].startedAt).toBeDefined()
  })

  it('should prepend new session to existing sessions', async () => {
    const { createSessionEntry, readIndex } = await import('../../../src/services/trace/traceStore')

    await createSessionEntry('session-1', 'claude-3-opus', testDir)
    await createSessionEntry('session-2', 'claude-3-sonnet', testDir)
    await new Promise(r => setTimeout(r, 100))

    const index = await readIndex(testDir)
    expect(index.sessions).toHaveLength(2)
    expect(index.sessions[0].id).toBe('session-2')
    expect(index.sessions[1].id).toBe('session-1')
  })
})

describe('updateSessionEntry', () => {
  it('should update session entry with new data', async () => {
    const { createSessionEntry, updateSessionEntry, readIndex } = await import('../../../src/services/trace/traceStore')

    await createSessionEntry('session-1', 'claude-3-opus', testDir)
    await updateSessionEntry('session-1', {
      turns: 3,
      totalInputTokens: 500,
      totalOutputTokens: 200
    }, testDir)
    await new Promise(r => setTimeout(r, 100))

    const index = await readIndex(testDir)
    const session = index.sessions.find((s: any) => s.id === 'session-1')
    expect(session).toBeDefined()
    expect(session!.turns).toBe(3)
    expect(session!.totalInputTokens).toBe(500)
    expect(session!.totalOutputTokens).toBe(200)
    expect(session!.lastActivity).toBeDefined()
  })

  it('should silently ignore non-existent session', async () => {
    const { updateSessionEntry } = await import('../../../src/services/trace/traceStore')
    await expect(updateSessionEntry('non-existent', { turns: 1 }, testDir)).resolves.toBeUndefined()
  })

  it('#2: token 字段应累加而非覆盖（多次响应累计）', async () => {
    const { createSessionEntry, updateSessionEntry, readIndex } = await import('../../../src/services/trace/traceStore')

    await createSessionEntry('session-acc', 'claude-3-opus', testDir)
    await updateSessionEntry('session-acc', { turns: 1, totalInputTokens: 100, totalOutputTokens: 50 }, testDir)
    await updateSessionEntry('session-acc', { turns: 2, totalInputTokens: 200, totalOutputTokens: 75 }, testDir)
    await new Promise(r => setTimeout(r, 100))

    const index = await readIndex(testDir)
    const session = index.sessions.find((s: any) => s.id === 'session-acc')
    expect(session!.totalInputTokens).toBe(300)
    expect(session!.totalOutputTokens).toBe(125)
    // turns / lastTurn 为覆盖语义（turnCounter 绝对值）
    expect(session!.turns).toBe(2)
  })

  it('#3: ensureSessionEntry 不重复创建已存在的会话', async () => {
    const { createSessionEntry, ensureSessionEntry, readIndex } = await import('../../../src/services/trace/traceStore')

    await createSessionEntry('session-exist', 'claude-3-opus', testDir)
    await ensureSessionEntry('session-exist', 'claude-3-opus', testDir)
    await ensureSessionEntry('session-exist', 'claude-3-opus', testDir)
    await new Promise(r => setTimeout(r, 100))

    const index = await readIndex(testDir)
    const matches = index.sessions.filter((s: any) => s.id === 'session-exist')
    expect(matches).toHaveLength(1)
  })

  it('#3: ensureSessionEntry 创建新会话并回填模型', async () => {
    const { ensureSessionEntry, readIndex } = await import('../../../src/services/trace/traceStore')

    await ensureSessionEntry('session-new', 'claude-3-sonnet', testDir)
    await new Promise(r => setTimeout(r, 100))

    const index = await readIndex(testDir)
    const session = index.sessions.find((s: any) => s.id === 'session-new')
    expect(session).toBeDefined()
    expect(session!.model).toBe('claude-3-sonnet')

    // 模型从 unknown 回填
    await ensureSessionEntry('session-unknown', 'unknown', testDir)
    await ensureSessionEntry('session-unknown', 'claude-3-haiku', testDir)
    const index2 = await readIndex(testDir)
    const s2 = index2.sessions.find((s: any) => s.id === 'session-unknown')
    expect(s2!.model).toBe('claude-3-haiku')
  })

  it('#4: cacheHits 应累加而非覆盖', async () => {
    const { createSessionEntry, updateSessionEntry, readIndex } = await import('../../../src/services/trace/traceStore')

    await createSessionEntry('session-cache', 'claude-3-opus', testDir)
    await updateSessionEntry('session-cache', { turns: 1, cacheHits: 1 }, testDir)
    await updateSessionEntry('session-cache', { turns: 2, cacheHits: 0 }, testDir)
    await updateSessionEntry('session-cache', { turns: 3, cacheHits: 1 }, testDir)
    await new Promise(r => setTimeout(r, 100))

    const index = await readIndex(testDir)
    const session = index.sessions.find((s: any) => s.id === 'session-cache')
    expect(session!.cacheHits).toBe(2)
  })
})

describe('readIndex', () => {
  it('should return empty index when file does not exist', async () => {
    const { readIndex } = await import('../../../src/services/trace/traceStore')
    const index = await readIndex(testDir)
    expect(index).toEqual({ sessions: [] })
  })

  it('should read existing index file', async () => {
    const { createSessionEntry, readIndex } = await import('../../../src/services/trace/traceStore')

    await createSessionEntry('session-1', 'claude-3-opus', testDir)
    await new Promise(r => setTimeout(r, 100))

    const index = await readIndex(testDir)
    expect(index.sessions).toHaveLength(1)
    expect(index.sessions[0].id).toBe('session-1')
  })

  it('should return empty index when file is corrupted', async () => {
    const { readIndex, getIndexPath } = await import('../../../src/services/trace/traceStore')
    const { writeFileSync, mkdirSync } = require('fs')

    const indexPath = getIndexPath(testDir)
    const dir = indexPath.substring(0, indexPath.lastIndexOf(require('path').sep))
    mkdirSync(dir, { recursive: true })
    writeFileSync(indexPath, 'invalid json content')

    const index = await readIndex(testDir)
    expect(index).toEqual({ sessions: [] })
  })

  it('should handle index.json write failure gracefully', async () => {
    const { writeIndex } = await import('../../../src/services/trace/traceStore')
    const index = { sessions: [] }

    // 使用不存在的目录模拟写入失败
    const readonlyDir = '/nonexistent/path'

    // 不应抛出异常
    await expect(writeIndex(index, readonlyDir)).resolves.toBeUndefined()
  })
})

describe('reindex', () => {
  it('#3/#29: 新发现会话应计算 lastTurn/startedAt（供断点续传）', async () => {
    const { reindex, getTraceFilePath, readIndex } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'session-new'
    const today = '2026-05-29'
    const filePath = getTraceFilePath(sessionId, today, testDir)
    const fs = require('fs')
    fs.mkdirSync(filePath.substring(0, filePath.lastIndexOf(require('path').sep)), { recursive: true })
    fs.appendFileSync(filePath, JSON.stringify({ type: 'request', timestamp: '2026-05-29T10:00:00Z', data: { turn: 1, body: { model: 'claude-3' } } }) + '\n')
    fs.appendFileSync(filePath, JSON.stringify({ type: 'response', timestamp: '2026-05-29T10:00:05Z', data: { turn: 1, body: { model: 'claude-3' } } }) + '\n')
    fs.appendFileSync(filePath, JSON.stringify({ type: 'request', timestamp: '2026-05-29T10:01:00Z', data: { turn: 2 } }) + '\n')
    fs.appendFileSync(filePath, JSON.stringify({ type: 'response', timestamp: '2026-05-29T10:01:05Z', data: { turn: 2, body: {} } }) + '\n')

    const result = await reindex(testDir)
    expect(result.total).toBe(1)

    const index = await readIndex(testDir)
    const s = index.sessions.find((x: any) => x.id === sessionId)
    expect(s).toBeDefined()
    expect(s!.lastTurn).toBe(2)
    expect(s!.startedAt).toBe('2026-05-29T10:00:00Z')
    expect(s!.lastActivity).toBe('2026-05-29T10:01:05Z')
    expect(s!.model).toBe('claude-3')
  })

  it('启动 reindex 应跨日期合并（与 CLI traceReindex 语义一致）', async () => {
    const { reindex, getTraceFilePath, readIndex } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'session-cross'

    // 两个日期目录下同名会话文件
    const fs = require('fs')
    for (const [date, turn] of [['2026-05-29', 1], ['2026-05-30', 2]] as const) {
      const filePath = getTraceFilePath(sessionId, date, testDir)
      fs.mkdirSync(filePath.substring(0, filePath.lastIndexOf(require('path').sep)), { recursive: true })
      fs.appendFileSync(filePath, JSON.stringify({ type: 'request', timestamp: `${date}T10:00:00Z`, data: { turn } }) + '\n')
      fs.appendFileSync(filePath, JSON.stringify({ type: 'response', timestamp: `${date}T10:01:05Z`, data: { turn, normalized_usage: { input_tokens: 5, output_tokens: 3 } } }) + '\n')
    }

    const result = await reindex(testDir)
    expect(result.total).toBe(1)

    const index = await readIndex(testDir)
    const s = index.sessions.find((x: any) => x.id === sessionId)
    expect(s).toBeDefined()
    // 跨日期合并：lastTurn 取最大、lastActivity 取最新、token 累计
    expect(s!.lastTurn).toBe(2)
    expect(s!.lastActivity).toBe('2026-05-30T10:01:05Z')
    expect(s!.date).toBe('2026-05-30')
    expect(s!.turns).toBe(2)
    expect(s!.totalInputTokens).toBe(10)
    expect(s!.totalOutputTokens).toBe(6)
  })
})

describe('listSessions', () => {
  it('should return empty array when no sessions', async () => {
    const { listSessions } = await import('../../../src/services/trace/traceStore')
    const sessions = await listSessions(testDir)
    expect(sessions).toEqual([])
  })

  it('should return sessions sorted by lastActivity descending', async () => {
    const { createSessionEntry, updateSessionEntry, listSessions } = await import('../../../src/services/trace/traceStore')

    await createSessionEntry('session-1', 'claude-3-opus', testDir)
    await new Promise(r => setTimeout(r, 50)) // 确保时间戳不同
    await createSessionEntry('session-2', 'claude-3-sonnet', testDir)
    await new Promise(r => setTimeout(r, 50))
    await updateSessionEntry('session-1', { turns: 1 }, testDir)
    await new Promise(r => setTimeout(r, 100))

    const sessions = await listSessions(testDir)
    expect(sessions).toHaveLength(2)
    expect(sessions[0].id).toBe('session-1')
    expect(sessions[1].id).toBe('session-2')
  })
})

describe('getSessionTrace', () => {
  it('should return empty array for non-existent session', async () => {
    const { getSessionTrace } = await import('../../../src/services/trace/traceStore')
    const records = await getSessionTrace('non-existent', testDir)
    expect(records).toEqual([])
  })

  it('should return all trace records for a session', async () => {
    const { createSessionEntry, appendTraceRecord, getSessionTrace } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'test-session'
    const today = new Date().toISOString().split('T')[0]

    await createSessionEntry(sessionId, 'claude-3-opus', testDir)
    await appendTraceRecord(sessionId, { type: 'request', timestamp: '2026-05-29T10:00:00Z', data: {} }, today, testDir)
    await appendTraceRecord(sessionId, { type: 'response', timestamp: '2026-05-29T10:00:01Z', data: {} }, today, testDir)
    await new Promise(r => setTimeout(r, 100))

    const records = await getSessionTrace(sessionId, testDir)
    expect(records).toHaveLength(2)
    expect(records[0].type).toBe('request')
    expect(records[1].type).toBe('response')
  })

  it('#7: 损坏行应被跳过，不影响其余记录', async () => {
    const { createSessionEntry, getSessionTrace, getTraceFilePath } = await import('../../../src/services/trace/traceStore')
    const sessionId = 'test-corrupt-line'
    const today = new Date().toISOString().split('T')[0]

    await createSessionEntry(sessionId, 'claude-3-opus', testDir)
    // 写一个合法行 + 一个损坏行（模拟进程崩溃写半行）
    const filePath = getTraceFilePath(sessionId, today, testDir)
    const fs = require('fs')
    fs.mkdirSync(filePath.substring(0, filePath.lastIndexOf(require('path').sep)), { recursive: true })
    fs.appendFileSync(filePath, JSON.stringify({ type: 'request', timestamp: 't', data: { turn: 1 } }) + '\n')
    fs.appendFileSync(filePath, '{"type":"response","data":{"turn":2,"body":') // 半行损坏
    fs.appendFileSync(filePath, '\n')
    fs.appendFileSync(filePath, JSON.stringify({ type: 'response', timestamp: 't2', data: { turn: 3 } }) + '\n')

    const records = await getSessionTrace(sessionId, testDir)
    expect(records).toHaveLength(2)
    expect(records[0].data.turn).toBe(1)
    expect(records[1].data.turn).toBe(3)
  })
})
