// tests/scripts/probe-nonstreaming.test.ts
//
// 非流式路径实测（计划文档 §10 A2 遗留缺口）的离线回归。
//
// 测的是**生产同款链路**：真实 `OpenAICompatibleAdapter.sendNonStreaming` → 真实
// cache-obs 观测 → 真实 trace 录制 → 真实 hash 对齐，只把上游换成本地 HTTP server。
// 因此这里绿了，就说明“非流式路径也产 E0 观测、能与 E1 对齐”这条断言成立，而不只是
// 脚本自己的逻辑自洽。
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resetCacheObservationForTestingOnly } from '../../src/services/api/cacheObservation.js'
import {
  buildNonstreamPlan,
  formatNonstreamRecord,
  openaiBaseURL,
  parseNonstreamArgs,
  runNonstreamingProbeOnce,
  writeNonstreamingFixture,
} from '../../scripts/probe-nonstreaming.js'

type ServerReply = { status: number; json: unknown }

type TestServer = {
  baseUrl: string
  bodies: string[]
  close: () => Promise<void>
}

/** 本地假上游：记录收到的 body（测试要断言“真的非流式、只发一次”） */
async function startServer(
  reply: (body: string, index: number) => ServerReply,
): Promise<TestServer> {
  const bodies: string[] = []
  const server: Server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(chunk as Buffer))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      bodies.push(body)
      const result = reply(body, bodies.length - 1)
      res.writeHead(result.status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(result.json))
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    bodies,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close(error => (error ? reject(error) : resolve())),
      ),
  }
}

const ACCEPTED_BODY = {
  id: 'chatcmpl-test-1',
  object: 'chat.completion',
  created: 1,
  model: 'test-model',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: 'ok' },
      finish_reason: 'stop',
    },
  ],
  // DeepSeek 系网关的缓存字段：hit + miss === prompt
  usage: {
    prompt_tokens: 29,
    completion_tokens: 2,
    total_tokens: 31,
    prompt_cache_hit_tokens: 20,
    prompt_cache_miss_tokens: 9,
  },
}

const tempDirs: string[] = []
const previousTraceEnabled = process.env.TRACE_ENABLED

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nsprobe-'))
  tempDirs.push(dir)
  return dir
}

beforeEach(() => {
  resetCacheObservationForTestingOnly()
})

afterAll(async () => {
  if (previousTraceEnabled === undefined) delete process.env.TRACE_ENABLED
  else process.env.TRACE_ENABLED = previousTraceEnabled
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
})

describe('openaiBaseURL', () => {
  it('补齐 /v1，且不重复补', () => {
    expect(openaiBaseURL('https://gw.example')).toBe('https://gw.example/v1')
    expect(openaiBaseURL('https://gw.example/')).toBe('https://gw.example/v1')
    expect(openaiBaseURL('https://gw.example/v1/')).toBe('https://gw.example/v1')
    expect(openaiBaseURL('https://gw.example/api/v1')).toBe('https://gw.example/api/v1')
  })
})

describe('runNonstreamingProbeOnce：非流式路径', () => {
  it('接受响应：usage 拆分 + E0/E1 对齐 + 真非流式', async () => {
    const server = await startServer(() => ({ status: 200, json: ACCEPTED_BODY }))
    const configDir = await makeTempDir()
    try {
      const record = await runNonstreamingProbeOnce({
        provider: 'test-provider',
        baseUrl: server.baseUrl,
        apiKey: 'sk-test-key-should-not-leak',
        model: 'test-model',
        sessionId: 'sess-accepted',
        configDir,
        prompt: 'reply with the single word: ok',
      })

      expect(record.status).toBe('accepted')
      expect(record.stopReason).toBe('end_turn')
      // inputTokens = prompt − hit − creation；cacheReadTokens = hit
      expect(record.usage).toEqual({
        inputTokens: 9,
        outputTokens: 2,
        cacheReadTokens: 20,
      })

      // E0：非流式也必须产出观测，且 source 正确
      const usageObs = record.cacheObservation.usages[0]
      expect(usageObs?.source).toBe('non-stream')
      expect(usageObs?.reportedHitTokens).toBe(20)
      expect(usageObs?.reportedMissTokens).toBe(9)
      // 网关没上报缓存写入字段 → creation 是 null（"未上报" ≠ 0）
      expect(usageObs?.reportedCreationTokens).toBeNull()
      expect(record.cacheObservation.requestHash).toMatch(/^[0-9a-f]{64}$/)

      // E1：trace 落盘 1 请求 + 1 响应；E0↔E1 hash 前 8 位相等
      expect(record.trace.requestRecords).toBe(1)
      expect(record.trace.responseRecords).toBe(1)
      expect(record.trace.file).toContain('sess-accepted')
      expect(record.alignment.prefix8Match).toBe(true)

      // 线上真实形态：一次请求、body 里 stream 为 false
      expect(server.bodies).toHaveLength(1)
      const sent = JSON.parse(server.bodies[0]!) as { stream?: unknown; model?: string }
      expect(sent.stream).toBe(false)
      expect(sent.model).toBe('test-model')

      // fixture 脱敏：不含 prompt 正文与密钥
      const fixtureFile = await writeNonstreamingFixture(join(configDir, 'out'), record)
      const raw = await readFile(fixtureFile, 'utf8')
      expect(raw).not.toContain('sk-test-key-should-not-leak')
      expect(raw).not.toContain('reply with the single word')
      expect((JSON.parse(raw) as { provider: string }).provider).toBe('test-provider')
      expect(fixtureFile.endsWith('test-provider__nonstream_smoke.json')).toBe(true)
    } finally {
      await server.close()
    }
  })

  it('同一血缘的第二次非流式请求参与前缀比较（append-only）', async () => {
    const server = await startServer(() => ({ status: 200, json: ACCEPTED_BODY }))
    const configDir = await makeTempDir()
    try {
      const first = await runNonstreamingProbeOnce({
        provider: 'test-provider',
        baseUrl: server.baseUrl,
        apiKey: 'sk-test',
        model: 'test-model',
        sessionId: 'sess-lineage',
        configDir,
        prompt: 'first question',
      })
      expect(first.cacheObservation.comparisonStatus).toBe('unavailable')

      const second = await runNonstreamingProbeOnce({
        provider: 'test-provider',
        baseUrl: server.baseUrl,
        apiKey: 'sk-test',
        model: 'test-model',
        sessionId: 'sess-lineage',
        configDir,
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'first question' }] },
          { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          { role: 'user', content: [{ type: 'text', text: 'second question' }] },
        ],
      })
      expect(second.cacheObservation.comparisonStatus).toBe('compared')
      expect(second.cacheObservation.messagesAppendOnly).toBe(true)
      expect(second.cacheObservation.requestHash).not.toBe(
        first.cacheObservation.requestHash,
      )
      // 同一 session 的两条请求都落在同一个 trace 文件里（真实形态：会话累积）
      expect(second.trace.requestRecords).toBe(2)
      // 对齐必须跟最新一条 wire body 比，而不是文件里第一条
      expect(second.alignment.prefix8Match).toBe(true)
      expect(server.bodies).toHaveLength(2)
    } finally {
      await server.close()
    }
  })

  it('上游 400：归类为 error、仍留 E1 请求记录、错误文本脱敏', async () => {
    const server = await startServer(() => ({
      status: 400,
      json: {
        error: {
          code: 'model_not_allowed',
          message: '令牌无权访问模型 with sk-abcdefghijklmnopqrstuvwxyz',
        },
      },
    }))
    const configDir = await makeTempDir()
    try {
      const record = await runNonstreamingProbeOnce({
        provider: 'test-provider',
        baseUrl: server.baseUrl,
        apiKey: 'sk-test',
        model: 'test-model',
        sessionId: 'sess-error',
        configDir,
        prompt: 'reply ok',
      })

      expect(record.status).toBe('error')
      expect(record.httpStatus).toBe(400)
      expect(record.error?.message).not.toContain('sk-abcdefghijklmnopqrstuvwxyz')
      expect(record.usage).toBeUndefined()
      expect(record.cacheObservation.usages).toEqual([])
      // 失败也要有 wire 证据：E1 的请求记录不能因为抛错而丢
      expect(record.trace.requestRecords).toBe(1)
      expect(record.alignment.prefix8Match).toBe(true)
    } finally {
      await server.close()
    }
  })

  it('网络失败：归类为 network_error，不抛异常', async () => {
    const record = await runNonstreamingProbeOnce({
      provider: 'test-provider',
      baseUrl: 'http://127.0.0.1:1',
      apiKey: 'sk-test',
      model: 'test-model',
      sessionId: 'sess-network',
      trace: false,
      prompt: 'reply ok',
      fetchFn: (async () => {
        throw new TypeError('fetch failed')
      }) as typeof fetch,
    })

    expect(record.status).toBe('network_error')
    // SDK 会把 name 归一成 'Error'，只有 message 可信
    expect(record.error?.message).toMatch(/fetch failed|Connection error/i)
    expect(record.trace.enabled).toBe(false)
    expect(record.alignment.prefix8Match).toBeNull()
  })
})

describe('dry-run 与计划', () => {
  it('parseNonstreamArgs 解析开关', () => {
    const args = parseNonstreamArgs([
      '--provider',
      'deepseek',
      '--yes',
      '--no-trace',
      '--max-tokens',
      '8',
      '--out-dir',
      'tmp/out',
    ])
    expect(args.provider).toBe('deepseek')
    expect(args.yes).toBe(true)
    expect(args.trace).toBe(false)
    expect(args.maxTokens).toBe(8)
    expect(args.outDir).toBe('tmp/out')
  })

  it('buildNonstreamPlan 去 [1m] 后缀、拒绝 anthropic 协议', async () => {
    const dir = await makeTempDir()
    const settingsPath = join(dir, 'settings.json')
    await writeFile(
      settingsPath,
      JSON.stringify({
        activeProvider: 'gw',
        providers: {
          gw: {
            type: 'openai-compatible',
            model: 'deepseek-v4.1-flash[1m]',
            env: { ANTHROPIC_BASE_URL: 'https://gw.example/', ANTHROPIC_AUTH_TOKEN: 'sk-x' },
            adapterConfig: { contextWindow: 1000000 },
          },
          ant: {
            type: 'anthropic',
            model: 'claude-sonnet-5-5',
            env: { ANTHROPIC_BASE_URL: 'https://ant.example', ANTHROPIC_AUTH_TOKEN: 'sk-y' },
          },
        },
      }),
      'utf8',
    )

    const plan = await buildNonstreamPlan({
      settingsPath,
      outDir: join(dir, 'out'),
      prompt: 'reply ok',
      maxTokens: 16,
      yes: false,
      trace: true,
    })
    expect(plan.provider).toBe('gw')
    expect(plan.model).toBe('deepseek-v4.1-flash')
    expect(plan.endpointHost).toBe('gw.example')
    expect(plan.outFile.endsWith('gw__nonstream_smoke.json')).toBe(true)
    expect(plan.traceDir).toContain('traces')

    await expect(
      buildNonstreamPlan({
        settingsPath,
        provider: 'ant',
        outDir: join(dir, 'out'),
        prompt: 'reply ok',
        maxTokens: 16,
        yes: false,
        trace: true,
      }),
    ).rejects.toThrow(/openai-compatible/)
  })
})

describe('formatNonstreamRecord', () => {
  it('报告含 E0 / E1 / 对齐三行', () => {
    const text = formatNonstreamRecord({
      schemaVersion: 1,
      capturedAt: '2026-11-28T00:00:00.000Z',
      provider: 'gw',
      model: 'm',
      endpointHost: 'gw.example',
      sessionId: 's',
      status: 'accepted',
      stopReason: 'end_turn',
      usage: { inputTokens: 9, outputTokens: 2, cacheReadTokens: 20 },
      cacheObservation: {
        requestHash: 'a'.repeat(64),
        comparisonStatus: 'compared',
        messagesAppendOnly: true,
        usages: [
          {
            requestId: 'r',
            turn: 1,
            source: 'non-stream',
            reportedHitTokens: 20,
            reportedHitFields: ['prompt_cache_hit_tokens'],
            reportedMissTokens: 9,
            reportedMissFields: ['prompt_cache_miss_tokens'],
            reportedCreationTokens: 0,
            reportedCreationFields: [],
            promptTokens: 29,
            completionTokens: 2,
          },
        ],
      },
      trace: {
        enabled: true,
        file: 'traces/x.jsonl',
        requestRecords: 1,
        responseRecords: 1,
      },
      alignment: {
        obsRequestHash: 'a'.repeat(64),
        wireHash: 'a'.repeat(64),
        prefix8Match: true,
      },
    })
    expect(text).toContain('E0:')
    expect(text).toContain('E1:')
    expect(text).toContain('alignment: prefix8Match=true')
    expect(text).toContain('source=non-stream')
  })
})
