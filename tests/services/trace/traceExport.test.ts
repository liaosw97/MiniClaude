import { describe, it, expect, vi, beforeEach } from 'vitest'
import { traceExport, formatAsJsonl, formatAsLog, buildEmbeddedHtml } from '../../../src/services/trace/traceExport.js'

// vi.hoisted 确保变量在 vi.mock 之前被提升
const mockGetSessionTrace = vi.hoisted(() => vi.fn())

vi.mock('../../../src/services/trace/traceStore.js', () => ({
  getSessionTrace: mockGetSessionTrace,
}))

describe('formatAsJsonl', () => {
  it('should output records as JSONL', () => {
    const records = [
      { turn: 1, request: { body: 'test' } },
      { turn: 2, request: { body: 'test2' } },
    ]
    const output = formatAsJsonl(records)
    const lines = output.trim().split('\n')
    expect(lines.length).toBe(2)
    expect(() => JSON.parse(lines[0])).not.toThrow()
  })
})

describe('formatAsLog', () => {
  it('should output human-readable log format', () => {
    const records = [
      { timestamp: 1000, turn: 1, request: { body: { messages: [{ role: 'user', content: 'hello' }] } } },
    ]
    const output = formatAsLog(records)
    expect(output).toContain('[user]')
    expect(output).toContain('hello')
  })

  it('#1: 持久化 TraceRecord 格式（data.* 路径）', () => {
    const records = [
      { type: 'request', timestamp: '2026-01-01T00:00:00Z', data: { turn: 1, body: { messages: [{ role: 'user', content: 'hi' }] } } },
      { type: 'response', timestamp: '2026-01-01T00:00:01Z', data: { turn: 1, body: { model: 'claude-3', usage: { input_tokens: 5 } } } },
    ]
    const output = formatAsLog(records)
    expect(output).toContain('[user] hi')
    expect(output).toContain('[response] model=claude-3')
  })
})

describe('traceExport', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('should return error for non-existent session', async () => {
    mockGetSessionTrace.mockResolvedValue([])
    const result = await traceExport('non-existent', undefined, 'jsonl', '/tmp/traces-empty')
    expect(result).toContain('未找到指定会话')
  })
})

describe('buildEmbeddedHtml（#6 UTF-8 安全内嵌）', () => {
  const template = '<!DOCTYPE html><html><head></head><body>viewer</body></html>'

  it('应直接内嵌 JSON，不经过 atob（中文/emoji 不乱码）', () => {
    const records = [{ type: 'response', data: { body: { text: '你好世界 🌍' } } }]
    const html = buildEmbeddedHtml(records, template)

    // 不包含 atob（旧实现产生 mojibake 的根源）
    expect(html).not.toContain('atob')
    // 中文直接以 JSON 内嵌，浏览器解析为合法字符串
    expect(html).toContain('你好世界 🌍')
    // 脚本被注入到 </head> 之前
    expect(html).toContain('window._traceData = ')
  })

  it('应转义 < > 防止 </script> 提前闭合', () => {
    const records = [{ data: { body: { evil: '</script><script>alert(1)</script>' } } }]
    const html = buildEmbeddedHtml(records, template)
    expect(html).not.toContain('</script><script>alert')
    expect(html).toContain('\\u003c/script\\u003e')
  })
})