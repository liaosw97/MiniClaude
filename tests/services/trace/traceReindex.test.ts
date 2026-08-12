import { describe, it, expect, vi, beforeEach } from 'vitest'
import { traceReindex } from '../../../src/services/trace/traceReindex.js'

// vi.hoisted 确保变量在 vi.mock 之前被提升
const mockReaddir = vi.hoisted(() => vi.fn())
const mockReadFile = vi.hoisted(() => vi.fn())
const mockWriteFile = vi.hoisted(() => vi.fn())
const mockRename = vi.hoisted(() => vi.fn())
const mockFsMkdir = vi.hoisted(() => vi.fn())
const mockCopyFile = vi.hoisted(() => vi.fn())
const mockAccess = vi.hoisted(() => vi.fn())
const mockWriteIndex = vi.hoisted(() => vi.fn())

vi.mock('fs/promises', () => ({
  readdir: mockReaddir,
  readFile: mockReadFile,
  writeFile: mockWriteFile,
  rename: mockRename,
  mkdir: mockFsMkdir,
  copyFile: mockCopyFile,
  access: mockAccess,
}))

vi.mock('../../../src/services/trace/traceStore.js', () => ({
  getTracesDir: () => '/tmp/traces',
  getIndexPath: () => '/tmp/traces/index.json',
  readIndex: vi.fn(),
  writeIndex: mockWriteIndex,
}))

describe('traceReindex', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockWriteFile.mockResolvedValue(undefined)
    mockRename.mockResolvedValue(undefined)
    mockFsMkdir.mockResolvedValue(undefined)
    mockWriteIndex.mockResolvedValue(undefined)
  })

  it('should create empty index when no trace files', async () => {
    mockReaddir.mockResolvedValue([])
    mockAccess.mockRejectedValue(new Error('not found'))

    const output = await traceReindex('/tmp/traces-empty')
    expect(output).toContain('未找到 trace 文件')
  })

  it('should backup existing index before rebuilding', async () => {
    mockReaddir
      .mockResolvedValueOnce([{ name: '2026-01-01', isDirectory: () => true }] as any)
      .mockResolvedValueOnce(['session1.jsonl'] as any)
    mockReadFile.mockResolvedValue('{"data":"test"}\n')
    mockAccess.mockResolvedValue(undefined)
    mockCopyFile.mockResolvedValue(undefined)

    const output = await traceReindex('/tmp/traces-with-index')
    expect(output).toContain('重建索引完成')
    expect(mockCopyFile).toHaveBeenCalled()
  })

  it('should skip corrupt JSONL files with warning', async () => {
    mockReaddir
      .mockResolvedValueOnce([{ name: '2026-01-01', isDirectory: () => true }] as any)
      .mockResolvedValueOnce(['session1.jsonl', 'session2.jsonl'] as any)
    mockAccess.mockRejectedValue(new Error('not found'))
    mockReadFile
      .mockRejectedValueOnce(new Error('corrupt file'))
      .mockResolvedValueOnce('{"data":"valid"}\n')

    const output = await traceReindex('/tmp/traces-partial-corrupt')
    expect(output).toContain('跳过')
  })

  it('#3/#29: 重建条目应写 lastTurn/startedAt，供 initTurnCounter 断点续传', async () => {
    mockReaddir
      .mockResolvedValueOnce([{ name: '2026-01-01', isDirectory: () => true }] as any)
      .mockResolvedValueOnce(['session1.jsonl'] as any)
    mockAccess.mockRejectedValue(new Error('not found'))
    mockReadFile.mockResolvedValue(
      [
        JSON.stringify({ type: 'request', timestamp: '2026-01-01T00:00:00.000Z', data: { turn: 1, body: { model: 'claude-3-opus' } } }),
        JSON.stringify({ type: 'response', timestamp: '2026-01-01T00:00:05.000Z', data: { turn: 1, body: { model: 'claude-3-opus' }, normalized_usage: { input_tokens: 10, output_tokens: 20 } } }),
        JSON.stringify({ type: 'request', timestamp: '2026-01-01T00:00:06.000Z', data: { turn: 2 } }),
        JSON.stringify({ type: 'response', timestamp: '2026-01-01T00:00:07.000Z', data: { turn: 2, body: {}, normalized_usage: { input_tokens: 1, output_tokens: 2 } } }),
      ].join('\n') + '\n'
    )

    const output = await traceReindex('/tmp/traces-lastturn')
    expect(output).toContain('重建索引完成')

    expect(mockWriteIndex).toHaveBeenCalled()
    const newIndex = mockWriteIndex.mock.calls[0][0]
    expect(newIndex.sessions).toHaveLength(1)
    const s = newIndex.sessions[0]
    // lastTurn = 最大 turn；startedAt = 首个记录时间戳
    expect(s.lastTurn).toBe(2)
    expect(s.startedAt).toBe('2026-01-01T00:00:00.000Z')
    // #29: turns 按 request 记录数统计；token 累计
    expect(s.turns).toBe(2)
    expect(s.totalInputTokens).toBe(11)
    expect(s.totalOutputTokens).toBe(22)
    expect(s.model).toBe('claude-3-opus')
  })

  it('#3/#29: 跨日期合并时应取最大 lastTurn 与最早 startedAt', async () => {
    mockReaddir
      .mockResolvedValueOnce([
        { name: '2026-01-01', isDirectory: () => true },
        { name: '2026-01-02', isDirectory: () => true },
      ] as any)
      .mockResolvedValueOnce(['session1.jsonl'] as any)
      .mockResolvedValueOnce(['session1.jsonl'] as any)
    mockAccess.mockRejectedValue(new Error('not found'))
    mockReadFile
      .mockResolvedValueOnce(
        [
          JSON.stringify({ type: 'request', timestamp: '2026-01-01T00:00:00.000Z', data: { turn: 1 } }),
          JSON.stringify({ type: 'response', timestamp: '2026-01-01T00:01:00.000Z', data: { turn: 1 } }),
        ].join('\n') + '\n'
      )
      .mockResolvedValueOnce(
        [
          JSON.stringify({ type: 'request', timestamp: '2026-01-02T00:00:00.000Z', data: { turn: 2 } }),
          JSON.stringify({ type: 'response', timestamp: '2026-01-02T00:01:00.000Z', data: { turn: 2 } }),
        ].join('\n') + '\n'
      )

    const output = await traceReindex('/tmp/traces-merge')
    expect(output).toContain('重建索引完成')

    const newIndex = mockWriteIndex.mock.calls[0][0]
    expect(newIndex.sessions).toHaveLength(1)
    const s = newIndex.sessions[0]
    expect(s.lastTurn).toBe(2)
    expect(s.startedAt).toBe('2026-01-01T00:00:00.000Z')
    expect(s.lastActivity).toBe('2026-01-02T00:01:00.000Z')
    expect(s.date).toBe('2026-01-02')
    expect(s.turns).toBe(2)
  })
})