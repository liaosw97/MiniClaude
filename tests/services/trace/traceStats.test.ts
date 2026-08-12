import { describe, it, expect, vi, beforeEach } from 'vitest'
import { traceStats, collectGlobalStats, collectSessionStats } from '../../../src/services/trace/traceStats.js'

// vi.hoisted 确保变量在 vi.mock 之前被提升
const mockReadIndex = vi.hoisted(() => vi.fn())
const mockGetSessionTrace = vi.hoisted(() => vi.fn())
const mockFsReaddir = vi.hoisted(() => vi.fn())
const mockFsReadFile = vi.hoisted(() => vi.fn())

vi.mock('../../../src/services/trace/traceStore.js', () => {
  return {
    readIndex: mockReadIndex,
    getSessionTrace: mockGetSessionTrace,
    listSessions: vi.fn(),
    getTracesDir: () => '/tmp/traces',
  }
})

vi.mock('fs/promises', () => {
  return {
    readdir: mockFsReaddir,
    readFile: mockFsReadFile,
  }
})

describe('collectGlobalStats', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should return zeros for empty sessions', async () => {
    mockReadIndex.mockResolvedValue({ sessions: [] })

    const result = await collectGlobalStats('/tmp/traces-empty')
    expect(result).toEqual({
      totalSessions: 0,
      totalRequests: 0,
      totalTokens: 0,
      cacheHitRate: 0,
      avgResponseTime: 0,
    })
  })

  it('should calculate stats from session metadata', async () => {
    mockReadIndex.mockResolvedValue({
      sessions: [
        { turns: 5, totalInputTokens: 100, totalOutputTokens: 200, errors: 1 },
        { turns: 3, totalInputTokens: 50, totalOutputTokens: 100, errors: 0 },
      ] as any,
    })

    const result = await collectGlobalStats('/tmp/traces')
    expect(result.totalSessions).toBe(2)
    expect(result.totalTokens).toBe(450)
  })
})

describe('traceStats', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should output "暂无 trace 数据" for empty traces dir', async () => {
    mockReadIndex.mockResolvedValue({ sessions: [] })

    const output = await traceStats(undefined, '/tmp/traces-empty')
    expect(output).toContain('暂无 trace 数据')
  })

  it('should handle index.json corruption with fallback message', async () => {
    mockReadIndex.mockRejectedValue(new Error('corrupt'))
    mockFsReaddir.mockRejectedValue(new Error('no traces dir'))

    const output = await traceStats(undefined, '/tmp/traces-corrupt')
    expect(output).toBeTruthy()
    expect(output).toContain('警告')
  })
})

describe('collectSessionStats', () => {
  it('should calculate per-session token distribution', async () => {
    const records = [
      { data: { normalized_usage: { input_tokens: 10, output_tokens: 20 } } },
      { data: { normalized_usage: { input_tokens: 30, output_tokens: 40 } } },
    ]
    const result = await collectSessionStats('test', records)
    expect(result.totalTokens).toBe(100)
    expect(result.requestCount).toBe(2)
  })

  it('should handle records with no normalized_usage', async () => {
    const records = [
      { data: { usage: { input_tokens: 5, output_tokens: 5 } } },
      { data: { body: {} } },
    ]
    const result = await collectSessionStats('test', records)
    expect(result.totalTokens).toBe(10)
    expect(result.requestCount).toBe(2)
  })

  it('should count model distribution from data.body.model', async () => {
    const records = [
      { data: { body: { model: 'claude-3-opus' } } },
      { data: { body: { model: 'claude-3-opus' } } },
      { data: { body: {} } },
    ]
    const result = await collectSessionStats('test', records)
    expect(result.modelDistribution['claude-3-opus']).toBe(2)
    expect(result.modelDistribution['unknown']).toBe(1)
  })

  it('should count errors from data.error.statusCode', async () => {
    const records = [
      { data: { error: { type: 'api_error', message: 'x', statusCode: 429 } } },
      { data: { error: { type: 'api_error', message: 'x', statusCode: 400 } } },
      { data: { body: {} } },
    ]
    const result = await collectSessionStats('test', records)
    expect(result.errorCount).toBe(2)
  })
})