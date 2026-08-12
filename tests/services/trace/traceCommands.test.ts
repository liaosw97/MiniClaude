import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'

const mockStartTraceServer = vi.fn()
const mockOpenBrowser = vi.fn()
const mockListSessions = vi.fn()
const mockExistsSync = vi.fn()
const mockReadFileSync = vi.fn()
const mockGetSessionTrace = vi.fn()

vi.mock('../../../src/services/trace/traceServer.js', () => ({
  startTraceServer: mockStartTraceServer,
  openBrowser: mockOpenBrowser,
}))

vi.mock('../../../src/services/trace/traceStore.js', () => ({
  listSessions: mockListSessions,
  getSessionTrace: mockGetSessionTrace,
  getTraceFilePath: vi.fn(),
  readIndex: vi.fn(),
  writeIndex: vi.fn(),
}))

vi.mock('../../../src/services/trace/traceLogger.js', () => ({
  traceLogger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    exportStarted: vi.fn(),
    exportCompleted: vi.fn(),
    sseClientConnected: vi.fn(),
    sseClientDisconnected: vi.fn(),
    serverStarted: vi.fn(),
    serverStopped: vi.fn(),
    portFallback: vi.fn(),
    recordCreated: vi.fn(),
    recordWritten: vi.fn(),
    sseBroadcast: vi.fn(),
    fileOperation: vi.fn(),
    indexOperation: vi.fn(),
    headerRedacted: vi.fn(),
    apiRequest: vi.fn(),
    apiResponse: vi.fn(),
    apiError: vi.fn(),
    cleanStarted: vi.fn(),
    cleanCompleted: vi.fn(),
  },
}))

vi.mock('fs', () => ({
  existsSync: mockExistsSync,
  readFileSync: mockReadFileSync,
  createReadStream: vi.fn(),
  writeFileSync: vi.fn(),
}))

// mock readline
vi.mock('readline', () => ({
  createInterface: vi.fn(() => ({
    [Symbol.asyncIterator]: vi.fn(),
  })),
}))

/**
 * 清理本文件 mock 对 require.cache 的污染
 */
afterAll(() => {
  const polluted = Object.keys(require.cache).filter(p =>
    p.includes('traceCommands') ||
    p.includes('traceServer') ||
    p.includes('traceStore') ||
    p.includes('traceLogger') ||
    p.includes('/node_modules/fs') ||
    p.includes('/node_modules/readline')
  )
  for (const p of polluted) delete require.cache[p]
})

describe('traceCommand', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // mock process.exit to prevent test from exiting
    vi.spyOn(process, 'exit').mockImplementation(() => undefined as never)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  it('dashboard 子命令应调用 startTraceServer 并打开浏览器', async () => {
    const server = { port: 3845, stop: vi.fn() }
    mockStartTraceServer.mockResolvedValue(server)

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['dashboard'])

    expect(mockStartTraceServer).toHaveBeenCalled()
    expect(mockOpenBrowser).toHaveBeenCalledWith(expect.stringContaining('dashboard'))
  })

  it('dashboard 启动失败时应打印错误信息', async () => {
    mockStartTraceServer.mockRejectedValue(new Error('Port in use'))

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['dashboard'])

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Failed to start dashboard'))
  })

  it('view 子命令缺少文件路径时应提示错误', async () => {
    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['view'])

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Missing file path'))
  })

  it('view 子命令文件不存在时应提示错误', async () => {
    mockExistsSync.mockReturnValue(false)

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['view', '/nonexistent/file.jsonl'])

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('File not found'))
  })

  it('view 子命令文件存在时应启动 server 并传入 viewFile', async () => {
    mockExistsSync.mockReturnValue(true)
    mockReadFileSync.mockReturnValue('{"key": "value"}\n')
    const server = { port: 3845, stop: vi.fn() }
    mockStartTraceServer.mockResolvedValue(server)

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['view', '/valid/file.jsonl'])

    expect(mockStartTraceServer).toHaveBeenCalledWith(expect.objectContaining({ viewFile: '/valid/file.jsonl' }))
    expect(mockOpenBrowser).toHaveBeenCalled()
  })

  it('export 子命令缺少会话 ID 时应提示错误', async () => {
    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['export'])

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Missing session ID'))
  })

  it('export 子命令默认 jsonl 格式；会话不存在时提示未找到', async () => {
    mockGetSessionTrace.mockResolvedValue([])

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['export', 'some-session-id'])

    // #19: 默认格式 jsonl，不再因默认 html 报错
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('未找到指定会话'))
  })

  it('export 子命令 html 格式会话不存在时提示未找到', async () => {
    mockGetSessionTrace.mockResolvedValue([])

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['export', 'missing-session', '--format', 'html', '-o', '/tmp/out.html'])

    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('未找到会话'))
  })

  it('export 子命令成功路径（jsonl）应输出内容', async () => {
    mockGetSessionTrace.mockResolvedValue([{ type: 'request', timestamp: 't', data: { turn: 1 } }])

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['export', 'sess-1'])

    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('{"type":"request"'))
  })

  it('list 子命令应查询 sessions', async () => {
    mockListSessions.mockResolvedValue([])

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['list'])

    expect(mockListSessions).toHaveBeenCalled()
  })

  it('clean 子命令应列出过期 trace', async () => {
    mockListSessions.mockResolvedValue([])

    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['clean', '--older-than', '30'])

    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('No traces older than'))
  })

  it('未知子命令应输出帮助信息', async () => {
    const { traceCommand } = await import('../../../src/services/trace/traceCommands')
    await traceCommand(['unknown'])

    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Usage'))
  })
})