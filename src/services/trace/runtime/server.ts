// src/services/trace/runtime/server.ts
import { createServer as _createNodeServer, type Server as NodeServer, type IncomingMessage } from 'http'
import { detectRuntime } from '../../../compat/runtime.js'

export interface HttpServerOptions {
  idleTimeout?: number
}

export interface HttpServer {
  serve(handler: (req: Request) => Response | Promise<Response>, options?: HttpServerOptions): Promise<{ port: number; stop: () => void }>
}

/**
 * 读取 Node IncomingMessage 请求体
 */
function readRequestBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', () => resolve(Buffer.alloc(0)))
  })
}

/**
 * Bun 运行时适配：使用 Bun.serve
 */
export function createBunServer(): HttpServer {
  return {
    async serve(handler, options) {
      let actualPort = 3845
      let server: ReturnType<typeof Bun.serve> | undefined

      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          server = Bun.serve({
            port: actualPort,
            idleTimeout: options?.idleTimeout,
            fetch: handler
          })
          break
        } catch (error: any) {
          if (error.message?.includes('address already in use') || error.code === 'EADDRINUSE') {
            actualPort++
            continue
          }
          throw error
        }
      }

      if (!server) throw new Error('Failed to start Bun server: all ports exhausted')

      return { port: actualPort, stop: () => server!.stop() }
    }
  }
}

/**
 * Node.js 运行时适配：使用 http.createServer
 */
export function createNodeServer(): HttpServer {
  return {
    async serve(handler) {
      let actualPort = 3845

      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          const { server, port } = await tryNodeListen(actualPort, handler)
          return { port, stop: () => server.close() }
        } catch (error: any) {
          if (error.code === 'EADDRINUSE') {
            actualPort++
            continue
          }
          throw error
        }
      }

      throw new Error('Failed to start Node server: all ports exhausted')
    }
  }
}

/**
 * 尝试在指定端口启动 Node.js HTTP 服务器
 * 每次创建新的 server 实例，避免复用失败的 server 导致竞态
 */
function tryNodeListen(
  port: number,
  handler: (req: Request) => Response | Promise<Response>,
): Promise<{ server: NodeServer; port: number }> {
  return new Promise((resolve, reject) => {
    const server = _createNodeServer(async (req, res) => {
      const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
      const headers: Record<string, string> = {}
      for (const [k, v] of Object.entries(req.headers)) {
        if (v) headers[k] = Array.isArray(v) ? v.join(', ') : v
      }

      const method = req.method || 'GET'
      // #25: 透传请求体（GET/HEAD 无 body）
      let body: Buffer | undefined
      if (method !== 'GET' && method !== 'HEAD') {
        body = await readRequestBody(req)
      }

      // #5: 客户端断开时 abort（用 res.on('close')——只有连接真正关闭才触发；
      // req.on('close') 在 keep-alive 下请求体消费完即触发，会过早 abort 破坏 SSE）
      const ac = new AbortController()
      res.on('close', () => {
        if (!ac.signal.aborted) ac.abort()
      })

      const init: RequestInit = { method, headers, signal: ac.signal }
      if (body && body.length > 0) {
        // #25: 透传请求体（duplex 为 undici 流式 body 要求；Bun RequestInit 类型不含该字段，故经 Object.assign 注入）
        Object.assign(init, { body, duplex: 'half' })
      }
      const nodeReq = new Request(url.toString(), init)

      let response: Response
      try {
        response = await handler(nodeReq)
      } catch (err) {
        res.writeHead(500, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: String(err) }))
        return
      }

      res.writeHead(response.status, Object.fromEntries(response.headers.entries()))

      const contentType = response.headers.get('content-type') || ''
      const isSSE = contentType.includes('text/event-stream')

      if (response.body && isSSE) {
        // #5: SSE 的 ReadableStream 永不结束，必须逐块转发而不是 await response.text()
        const reader = response.body.getReader()
        try {
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            res.write(Buffer.from(value))
          }
        } catch {
          // 客户端断开导致流被取消
        } finally {
          reader.releaseLock()
          if (!res.writableEnded && !res.destroyed) res.end()
        }
      } else {
        // 普通响应：text() 快路径（性能基准用）
        const text = await response.text()
        if (!res.destroyed) res.end(text)
      }
    })

    server.on('error', (err: NodeJS.ErrnoException) => {
      server.close(() => reject(err)) // 关闭失败的 server 再 reject
    })

    server.listen(port, () => resolve({ server, port }))
  })
}

/**
 * Deno 运行时适配：使用 Deno.serve
 */
export function createDenoServer(): HttpServer {
  return {
    async serve(handler, options) {
      if (typeof (globalThis as any).Deno?.serve !== 'function') {
        return createNodeServer().serve(handler, options)
      }

      const deno = globalThis as any
      let actualPort = 3845
      const ac = new AbortController()

      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          deno.Deno.serve({ port: actualPort, signal: ac.signal, idleTimeout: options?.idleTimeout }, handler)
          return { port: actualPort, stop: () => ac.abort() }
        } catch (error: any) {
          if (error.message?.includes('address already in use') || error.code === 'EADDRINUSE') {
            actualPort++
            continue
          }
          throw error
        }
      }

      throw new Error('Failed to start Deno server: all ports exhausted')
    }
  }
}

/**
 * 根据运行时创建对应的 HTTP 服务器
 */
export function createRuntimeServer(): HttpServer {
  const runtime = detectRuntime()
  switch (runtime) {
    case 'bun':  return createBunServer()
    case 'node': return createNodeServer()
    case 'deno': return createDenoServer()
    default:     return createNodeServer()
  }
}