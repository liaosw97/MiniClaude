import { describe, it, expect, vi, beforeEach } from 'vitest'
import { handleTraceRequest } from '../../../src/services/trace/traceServer.js'

// mock traceStore：路由层不触碰真实 traces 目录
const mockGetSessionTrace = vi.hoisted(() => vi.fn())
const mockListSessions = vi.hoisted(() => vi.fn())

vi.mock('../../../src/services/trace/traceStore.js', () => ({
  listSessions: mockListSessions,
  getSessionTrace: mockGetSessionTrace,
  getAdjacentRecords: vi.fn(),
  reindex: vi.fn(),
}))

const viewerHtml = '<html><head></head><body></body></html>'
const dashboardHtml = '<html><head></head><body>dashboard</body></html>'

const sampleRecords = [
  { type: 'request', timestamp: '2026-01-01T00:00:00Z', data: { turn: 1, body: { model: 'claude-3' }, method: 'POST', path: '/v1/messages' } },
  { type: 'response', timestamp: '2026-01-01T00:00:05Z', data: { turn: 1, body: { model: 'claude-3' }, status: 200, normalized_usage: { input_tokens: 10, output_tokens: 5 } } },
]

describe('handleTraceRequest /html 端点', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSessionTrace.mockResolvedValue(sampleRecords)
    mockListSessions.mockResolvedValue([])
  })

  it('导出模式（无 embed）：带 Content-Disposition: attachment 与 X-Frame-Options: DENY', async () => {
    const res = await handleTraceRequest(
      new URL('http://localhost/api/sessions/sess-1/html'),
      new Request('http://localhost/api/sessions/sess-1/html'),
      viewerHtml,
      dashboardHtml,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toContain('attachment')
    expect(res.headers.get('x-frame-options')).toBe('DENY')
    expect(res.headers.get('content-type')).toContain('text/html')
  })

  it('嵌入模式（?embed=1）：无 Content-Disposition 且无 X-Frame-Options（iframe 可渲染）', async () => {
    const res = await handleTraceRequest(
      new URL('http://localhost/api/sessions/sess-1/html?embed=1'),
      new Request('http://localhost/api/sessions/sess-1/html?embed=1'),
      viewerHtml,
      dashboardHtml,
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('content-disposition')).toBeNull()
    expect(res.headers.get('x-frame-options')).toBeNull()
    // 内容仍为内嵌 JSON（UTF-8 安全）
    const html = await res.text()
    expect(html).toContain('window._traceData = ')
  })

  it('嵌入模式数据含中文时 JSON 完整往返', async () => {
    mockGetSessionTrace.mockResolvedValue([
      { type: 'request', timestamp: '2026-01-01T00:00:00Z', data: { turn: 1, body: { messages: [{ role: 'user', content: '你好世界 🌍' }] } } },
    ])
    const res = await handleTraceRequest(
      new URL('http://localhost/api/sessions/sess-1/html?embed=1'),
      new Request('http://localhost/api/sessions/sess-1/html?embed=1'),
      viewerHtml,
      dashboardHtml,
    )
    const html = await res.text()
    const m = html.match(/window\._traceData = (\[.*?\]);<\/script>/s)
    expect(m).toBeTruthy()
    const data = JSON.parse(m![1])
    expect(data[0].data.body.messages[0].content).toBe('你好世界 🌍')
  })
})
