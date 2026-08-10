import { describe, it, expect, vi, beforeEach } from 'vitest'

// 只 mock 最必要的依赖
vi.mock('bun:bundle', () => ({
  feature: vi.fn(() => false),
}))

const performHeapDumpMock = vi.fn()
vi.mock('../../../src/utils/heapDumpService.js', () => ({
  performHeapDump: () => performHeapDumpMock(),
}))

import heapDump from '../../../src/commands/heapdump/index'
import { call } from '../../../src/commands/heapdump/heapdump'

describe('heapdump 命令元数据', () => {
  it('类型为 local', () => {
    expect(heapDump.type).toBe('local')
  })

  it('名称为 heapdump', () => {
    expect(heapDump.name).toBe('heapdump')
  })

  it('是隐藏命令（不进 typeahead/help）', () => {
    expect(heapDump.isHidden).toBe(true)
  })

  it('支持非交互模式', () => {
    expect(heapDump.supportsNonInteractive).toBe(true)
  })

  it('有描述', () => {
    expect(heapDump.description).toBeTruthy()
  })

  it('load 函数存在且为函数', () => {
    expect(heapDump.load).toBeDefined()
    expect(typeof heapDump.load).toBe('function')
  })
})

describe('heapdump call 实现', () => {
  beforeEach(() => {
    performHeapDumpMock.mockReset()
  })

  it('成功时返回 heap 与 diag 两个文件路径', async () => {
    performHeapDumpMock.mockResolvedValue({
      success: true,
      heapPath: '/tmp/session.heapsnapshot',
      diagPath: '/tmp/session-diagnostics.json',
    })

    const result = await call()

    expect(result).toEqual({
      type: 'text',
      value: '/tmp/session.heapsnapshot\n/tmp/session-diagnostics.json',
    })
  })

  it('失败时返回错误信息', async () => {
    performHeapDumpMock.mockResolvedValue({
      success: false,
      error: 'heap is too large',
    })

    const result = await call()

    expect(result).toEqual({
      type: 'text',
      value: 'Failed to create heap dump: heap is too large',
    })
  })

  it('以 manual 触发调用 performHeapDump（无参数）', async () => {
    performHeapDumpMock.mockResolvedValue({
      success: true,
      heapPath: '/tmp/a.heapsnapshot',
      diagPath: '/tmp/a-diagnostics.json',
    })

    await call()

    expect(performHeapDumpMock).toHaveBeenCalledTimes(1)
    expect(performHeapDumpMock).toHaveBeenCalledWith()
  })
})
