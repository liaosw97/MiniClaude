/**
 * 非流式路径实测探针（计划文档 §10 A2 的遗留缺口）
 *
 * 为什么需要单独一个脚本：`scripts/probe-provider-errors.ts` 用裸 fetch 发请求，
 * 拿得到错误体，却**绕过了 adapter 与观测层**——A2 要验证的是「非流式路径也产出
 * E0 观测（cache-obs 摘要）并能与 E1（trace wire body）按 hash 对齐」，两样都只在
 * 走 `openai-adapter.ts#sendNonStreaming` + trace fetch 时才会发生。
 *
 * 安全与成本约定：
 * - 默认 dry-run，只打印计划；必须显式 `--yes` 才发请求。
 * - 请求固定是一条极短的 prompt（默认 `reply with the single word: ok`，max_tokens 16），
 *   成本量级 ~$1e-5；刻意不做长请求、不做梯度（同类数据重复采样没有新信息，见
 *   `tests/fixtures/provider-errors/README.md`）。
 * - 产物只写摘要：不含 prompt 正文、不含密钥；错误正文先过 `redactSecrets` 再截断。
 *
 * 用法：
 *   bun run probe:nonstreaming                       # dry-run，打印计划
 *   bun run probe:nonstreaming --provider deepseek --yes
 *   bun run probe:nonstreaming --provider deepseek --yes --out-dir tests/fixtures/nonstreaming
 */
import { readFile } from 'node:fs/promises'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import type { AdapterRequest, UnifiedResponse } from '../src/services/api/protocol/types.js'
import {
  OpenAICompatibleAdapter,
  type OpenAIAdapterConfig,
} from '../src/services/api/protocol/openai-adapter.js'
import {
  getCacheObservationReport,
  type UsageObservation,
} from '../src/services/api/cacheObservation.js'
import {
  createTraceFetch,
  enableTrace,
  flushPendingTraceWrites,
} from '../src/services/trace/traceRecorder.js'
import { getTraceFilePath } from '../src/services/trace/traceStore.js'
import { redactSecrets } from '../src/utils/logRedaction.js'
import { resolveProviderName } from './gateway-api.js'
import { selectProviderTarget } from './probe-provider-errors.js'

const DEFAULT_OUT_DIR = 'tests/fixtures/nonstreaming'
const DEFAULT_PROMPT = 'reply with the single word: ok'
const DEFAULT_MAX_TOKENS = 16
const ERROR_TEXT_MAX_CHARS = 512

export type NonstreamProbeArgs = {
  settingsPath: string
  provider?: string
  model?: string
  outDir: string
  prompt: string
  maxTokens: number
  yes: boolean
  trace: boolean
  configDir?: string
}

/**
 * OpenAI SDK 的 baseURL 必须指向 `/v1`。settings 里的 `ANTHROPIC_BASE_URL` 习惯写
 * 到根（部分中转站已带 `/v1`），两种写法都接受：已带就原样用，否则补一截。
 */
export function openaiBaseURL(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return /\/v1$/.test(trimmed) ? trimmed : `${trimmed}/v1`
}

export type NonstreamProbeRecord = {
  schemaVersion: 1
  capturedAt: string
  provider: string
  model: string
  endpointHost: string
  sessionId: string
  /** accepted = 网关接受了请求（拿到 choices）；error = 上游错误响应；network_error = 连不上 */
  status: 'accepted' | 'error' | 'network_error'
  httpStatus?: number
  stopReason?: string | null
  /** adapter 折算后的 usage（E2，可能含推算值） */
  usage?: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens?: number
    cacheCreationTokens?: number
  }
  /** E0：cache-obs 摘要（非流式路径必须出现，且 source === 'non-stream'） */
  cacheObservation: {
    requestHash?: string
    comparisonStatus?: string
    messagesAppendOnly?: boolean | null
    usages: UsageObservation[]
  }
  /** E1：trace 落盘情况与 wire body hash */
  trace: {
    enabled: boolean
    file?: string
    requestRecords: number
    responseRecords: number
    wireHash?: string
  }
  /** E0 ↔ E1 对齐：hash 前 8 位相等才算同一请求 */
  alignment: {
    obsRequestHash?: string
    wireHash?: string
    prefix8Match: boolean | null
  }
  error?: { name: string; message: string }
}

export type RunOnceOptions = {
  provider: string
  baseUrl: string
  apiKey: string
  model: string
  sessionId: string
  prompt?: string
  /** 覆盖消息列表（默认只有一条 user；需要验证前缀比较时传历史） */
  messages?: AdapterRequest['messages']
  maxTokens?: number
  trace?: boolean
  /** trace 落盘根目录（默认 ~/.claude，测试里指到临时目录） */
  configDir?: string
  /** 传输层注入点：测试可指到本地 server；默认 globalThis.fetch */
  fetchFn?: typeof fetch
}

function hostOf(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return 'invalid-url'
  }
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

function truncateErrorText(text: string): string {
  const redacted = redactSecrets(text)
  return redacted.length > ERROR_TEXT_MAX_CHARS
    ? `${redacted.slice(0, ERROR_TEXT_MAX_CHARS)}…`
    : redacted
}

/**
 * 发一条非流式请求，并把 E0 / E1 两边的证据收集到同一条记录里。
 *
 * 这是本脚本的核心，也是测试直接调用的入口：测试用一个本地 HTTP server 当上游，
 * 走的是与生产完全相同的 adapter + trace fetch 链路，只是端点不同。
 */
export async function runNonstreamingProbeOnce(
  options: RunOnceOptions,
): Promise<NonstreamProbeRecord> {
  const traceEnabled = options.trace !== false
  if (traceEnabled) enableTrace()

  const transport = options.fetchFn ?? globalThis.fetch
  // 与 query.ts 同一处理：trace wrapper 的签名比 `typeof fetch` 窄（不含 preconnect），
  // 需要一个边界 cast。
  const traceFetch = traceEnabled
    ? (createTraceFetch(
        options.sessionId,
        options.configDir,
        {},
        transport,
      ) as typeof fetch | undefined)
    : undefined

  const config: OpenAIAdapterConfig = {
    baseURL: openaiBaseURL(options.baseUrl),
    apiKey: options.apiKey,
    // trace wrapper 透传给 SDK 自建的 fetch，否则非流式路径完全不会被录制
    ...(traceFetch ? { fetch: traceFetch } : {}),
  }
  const adapter = new OpenAICompatibleAdapter(config)

  const request: AdapterRequest = {
    messages: options.messages ?? [
      {
        role: 'user',
        content: [{ type: 'text', text: options.prompt ?? DEFAULT_PROMPT }],
      },
    ],
    system: [],
    tools: [],
    model: options.model,
    maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
    stream: false,
  }

  const record: NonstreamProbeRecord = {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    provider: options.provider,
    model: options.model,
    endpointHost: hostOf(options.baseUrl),
    sessionId: options.sessionId,
    status: 'accepted',
    cacheObservation: { usages: [] },
    trace: { enabled: traceEnabled, requestRecords: 0, responseRecords: 0 },
    alignment: { prefix8Match: null },
  }

  let response: UnifiedResponse | undefined
  try {
    response = await adapter.sendNonStreaming(request)
    record.stopReason = response.stopReason
    record.usage = {
      inputTokens: response.usage.inputTokens,
      outputTokens: response.usage.outputTokens,
      ...(response.usage.cacheReadTokens !== undefined
        ? { cacheReadTokens: response.usage.cacheReadTokens }
        : {}),
      ...(response.usage.cacheCreationTokens !== undefined
        ? { cacheCreationTokens: response.usage.cacheCreationTokens }
        : {}),
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const name = error instanceof Error ? error.name : 'Error'
    const statusCode = (error as { status?: unknown } | undefined)?.status
    // OpenAI SDK 会把 fetch 层失败包成 APIConnectionError（message: 'Connection error.'），
    // 直接 throw 的 TypeError 也可能从别的 fetch 实现冒上来——两条都算网络失败。
    const networkLike =
      name === 'APIConnectionError' ||
      name === 'TypeError' ||
      /fetch failed|ECONNREFUSED|ENOTFOUND|Connection error|timeout/i.test(message)
    record.status = networkLike ? 'network_error' : 'error'
    if (typeof statusCode === 'number') record.httpStatus = statusCode
    record.error = {
      name,
      message: truncateErrorText(message),
    }
  }

  // 观测是同步写入的；trace 是异步落盘，必须等 flush 才能读回对齐。
  const report = getCacheObservationReport()
  const latestRequest = report.requests.at(-1)
  const latestUsages = report.usages.filter(
    usage => usage.requestId === latestRequest?.requestId,
  )
  record.cacheObservation = {
    ...(latestRequest && { requestHash: latestRequest.requestHash }),
    ...(latestRequest && { comparisonStatus: latestRequest.comparisonStatus }),
    ...(latestRequest && { messagesAppendOnly: latestRequest.messagesAppendOnly }),
    usages: latestUsages,
  }

  if (!traceEnabled) return record

  await flushPendingTraceWrites()
  const file = getTraceFilePath(options.sessionId, undefined, options.configDir)
  record.trace.file = file
  try {
    const content = await readFile(file, 'utf8')
    for (const line of content.split('\n')) {
      if (!line.trim()) continue
      let parsed: { type?: string; data?: { body?: unknown } }
      try {
        parsed = JSON.parse(line)
      } catch {
        continue
      }
      if (parsed.type === 'request') {
        record.trace.requestRecords += 1
        // 同一 session 可能有多条请求（同一会话连续探测）；对齐要跟最新一条比，
        // 与 obs 侧 `requests.at(-1)` 的口径一致。
        record.trace.wireHash = sha256(JSON.stringify(parsed.data?.body ?? null))
      } else if (parsed.type === 'response') {
        record.trace.responseRecords += 1
      }
    }
  } catch {
    // trace 文件不存在不致命——观测（E0）仍然有效
  }

  record.alignment = {
    ...(latestRequest && { obsRequestHash: latestRequest.requestHash }),
    ...(record.trace.wireHash && { wireHash: record.trace.wireHash }),
    prefix8Match:
      latestRequest && record.trace.wireHash
        ? latestRequest.requestHash.slice(0, 8) === record.trace.wireHash.slice(0, 8)
        : null,
  }

  return record
}

/** 把记录写成 fixture（脱敏：只有摘要，没有 prompt 正文与密钥） */
export async function writeNonstreamingFixture(
  outDir: string,
  record: NonstreamProbeRecord,
): Promise<string> {
  await mkdir(outDir, { recursive: true })
  const file = join(outDir, `${record.provider}__nonstream_smoke.json`)
  await writeFile(file, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  return file
}

export function parseNonstreamArgs(argv: string[]): NonstreamProbeArgs {
  const settingsPath = join(homedir(), '.claude', 'settings.json')
  const args: NonstreamProbeArgs = {
    settingsPath,
    outDir: DEFAULT_OUT_DIR,
    prompt: DEFAULT_PROMPT,
    maxTokens: DEFAULT_MAX_TOKENS,
    yes: false,
    trace: true,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    switch (arg) {
      case '--yes':
        args.yes = true
        break
      case '--no-trace':
        args.trace = false
        break
      case '--provider':
        args.provider = argv[++i]
        break
      case '--model':
        args.model = argv[++i]
        break
      case '--out-dir':
        args.outDir = argv[++i] ?? args.outDir
        break
      case '--prompt':
        args.prompt = argv[++i] ?? args.prompt
        break
      case '--max-tokens': {
        const parsed = Number.parseInt(argv[++i] ?? '', 10)
        if (Number.isFinite(parsed) && parsed > 0) args.maxTokens = parsed
        break
      }
      case '--settings':
        args.settingsPath = argv[++i] ?? args.settingsPath
        break
      default:
        break
    }
  }
  return args
}

export type NonstreamPlan = {
  provider: string
  protocol: string
  endpointHost: string
  model: string
  promptChars: number
  approxPromptTokens: number
  maxTokens: number
  outFile: string
  traceDir: string
}

export async function buildNonstreamPlan(
  args: NonstreamProbeArgs,
): Promise<NonstreamPlan> {
  const settings = JSON.parse(await readFile(args.settingsPath, 'utf8'))
  const provider = resolveProviderName(settings, args.provider)
  const target = selectProviderTarget(settings, provider, { model: args.model })
  if (target.protocol !== 'openai-compatible') {
    throw new Error(
      `provider "${provider}" 是 ${target.protocol} 协议；非流式 adapter 实测只覆盖 openai-compatible，` +
        'Anthropic 协议请用 probe:provider-errors。',
    )
  }
  return {
    provider,
    protocol: target.protocol,
    endpointHost: hostOf(target.baseUrl),
    model: target.model,
    promptChars: args.prompt.length,
    approxPromptTokens: Math.ceil(args.prompt.length / 4),
    maxTokens: args.maxTokens,
    outFile: join(resolve(args.outDir), `${provider}__nonstream_smoke.json`),
    traceDir: join(args.configDir ?? join(homedir(), '.claude'), 'traces'),
  }
}

export function formatNonstreamRecord(record: NonstreamProbeRecord): string {
  const lines: string[] = []
  lines.push(
    `[${record.status}] provider=${record.provider} model=${record.model}` +
      (record.httpStatus ? ` http=${record.httpStatus}` : ''),
  )
  if (record.usage) {
    lines.push(
      `usage: input=${record.usage.inputTokens} output=${record.usage.outputTokens}` +
        ` read=${record.usage.cacheReadTokens ?? 0} creation=${record.usage.cacheCreationTokens ?? 0}`,
    )
  }
  if (record.error) lines.push(`error: ${record.error.name}: ${record.error.message}`)
  const usageObs = record.cacheObservation.usages[0]
  lines.push(
    `E0: requestHash=${record.cacheObservation.requestHash?.slice(0, 8) ?? '-'}` +
      ` comparison=${record.cacheObservation.comparisonStatus ?? '-'}` +
      (usageObs
        ? ` source=${usageObs.source} hit=${usageObs.reportedHitTokens ?? '-'} miss=${usageObs.reportedMissTokens ?? '-'}`
        : ' usage=<none>'),
  )
  lines.push(
    `E1: trace=${record.trace.file ?? '<off>'} requests=${record.trace.requestRecords}` +
      ` responses=${record.trace.responseRecords}`,
  )
  lines.push(
    `alignment: prefix8Match=${record.alignment.prefix8Match === null ? 'n/a' : record.alignment.prefix8Match}`,
  )
  return lines.join('\n')
}

async function main(argv: string[]): Promise<void> {
  const args = parseNonstreamArgs(argv)
  const plan = await buildNonstreamPlan(args)
  console.log(
    `目标：${plan.endpointHost}  provider=${plan.provider} protocol=${plan.protocol} model=${plan.model}`,
  )
  console.log(
    `请求：1 条非流式 · prompt ${plan.promptChars} 字符 ≈ ${plan.approxPromptTokens} tokens · max_tokens=${plan.maxTokens}`,
  )
  console.log(`输出：${plan.outFile}`)
  console.log(`trace：${plan.traceDir}（--no-trace 可关闭）`)
  if (!args.yes) {
    console.log('')
    console.log('dry-run：未发送任何请求。确认后加 --yes 执行。（成本量级 ~$1e-5）')
    return
  }

  const settings = JSON.parse(await readFile(args.settingsPath, 'utf8'))
  const provider = resolveProviderName(settings, args.provider)
  const target = selectProviderTarget(settings, provider, { model: args.model })

  const record = await runNonstreamingProbeOnce({
    provider,
    baseUrl: target.baseUrl,
    apiKey: target.token,
    model: target.model,
    sessionId: `nsprobe-${Date.now().toString(36)}`,
    prompt: args.prompt,
    maxTokens: args.maxTokens,
    trace: args.trace,
    ...(args.configDir ? { configDir: args.configDir } : {}),
  })

  const file = await writeNonstreamingFixture(args.outDir, record)
  console.log('')
  console.log(formatNonstreamRecord(record))
  console.log(`fixture：${file}`)
  if (record.status !== 'accepted') process.exitCode = 1
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 2
  })
}
