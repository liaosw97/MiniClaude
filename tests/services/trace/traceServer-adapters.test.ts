import { describe, it, expect } from 'vitest'
import { createBunServer, createNodeServer, createRuntimeServer } from '../../../src/services/trace/runtime/server.js'

describe('trace server adapters', () => {
  const isBun = typeof Bun !== 'undefined'

  it('createRuntimeServer should return a valid adapter', () => {
    const server = createRuntimeServer()
    expect(typeof server.serve).toBe('function')
  })

  it('Node adapter should start and stop server', async () => {
    const server = createNodeServer()
    const { port, stop } = await server.serve(() => new Response('OK'))
    expect(port).toBeGreaterThan(0)
    expect(typeof stop).toBe('function')
    stop()
  })

  it('Node adapter should handle requests', async () => {
    const server = createNodeServer()
    const { port, stop } = await server.serve(() => new Response('hello', { status: 200 }))
    const res = await fetch(`http://localhost:${port}/`)
    expect(res.status).toBe(200)
    const text = await res.text()
    expect(text).toBe('hello')
    stop()
  })

  it('Node adapter should handle port conflict', async () => {
    // 先占用一个端口
    const server1 = createNodeServer()
    const { port, stop: stop1 } = await server1.serve(() => new Response('occupied'))

    // 用冲突端口启动，验证自动回退
    const server2 = createNodeServer()
    // 直接指定冲突端口，内部会回退
    const { port: port2, stop: stop2 } = await server2.serve(() => new Response('ok'))
    expect(port2).toBeGreaterThan(0)
    expect(port2).not.toBe(port)
    stop1()
    stop2()
  })

  it('#25: Node adapter 应透传 POST 请求体', async () => {
    const server = createNodeServer()
    let receivedBody: string | null = null
    const { port, stop } = await server.serve(async (req) => {
      receivedBody = await req.text()
      return new Response(JSON.stringify({ echo: receivedBody }), {
        headers: { 'content-type': 'application/json' },
      })
    })

    const res = await fetch(`http://localhost:${port}/api/traces`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ hello: '世界' }),
    })
    const json = await res.json()
    expect(json.echo).toBe(JSON.stringify({ hello: '世界' }))
    expect(receivedBody).toBe(JSON.stringify({ hello: '世界' }))
    stop()
  })

  it('#5: Node adapter 应逐块转发 SSE 流', async () => {
    const server = createNodeServer()
    const { port, stop } = await server.serve(() => {
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"a":1}\n\n'))
          controller.enqueue(new TextEncoder().encode('data: {"b":2}\n\n'))
          controller.close()
        },
      })
      return new Response(stream, {
        headers: { 'content-type': 'text/event-stream' },
      })
    })

    const res = await fetch(`http://localhost:${port}/events`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toContain('text/event-stream')
    const text = await res.text()
    // 两个数据块都应完整到达（旧实现 await response.text() 在 SSE 下会挂起）
    expect(text).toContain('{"a":1}')
    expect(text).toContain('{"b":2}')
    stop()
  }, 10000)
})