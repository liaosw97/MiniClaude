// tests/shims/computer-use-mcp.test.ts
import { describe, it, expect } from 'vitest'
import {
  targetImageSize,
  buildComputerUseTools,
  createComputerUseMcpServer,
  API_RESIZE_PARAMS,
} from '../../shims/ant-computer-use-mcp/index.js'

describe('@ant/computer-use-mcp shim', () => {
  it('targetImageSize 返回可变 [width, height] tuple', () => {
    const dims = targetImageSize(1920, 1080)
    expect(dims).toEqual([1920, 1080])
    // 可变 tuple —— 消费者 computeTargetDims 声明返回 [number, number]
    dims[0] = 1280
    expect(dims[0]).toBe(1280)
  })

  it('targetImageSize 兼容第 3 参（executor.ts 以 3 参调用）', () => {
    expect(targetImageSize(800, 600, API_RESIZE_PARAMS)).toEqual([800, 600])
  })

  it('buildComputerUseTools 返回空工具数组', () => {
    expect(buildComputerUseTools({}, 'pixels')).toEqual([])
    expect(buildComputerUseTools({ hostBundleId: 'x' }, 'pixels', ['Safari'])).toEqual([])
  })

  it('createComputerUseMcpServer 返回可连接的 server 对象', async () => {
    const server = createComputerUseMcpServer({}, 'pixels')
    await server.connect()
    await server.close()
    expect(typeof server.setRequestHandler).toBe('function')
  })
})
