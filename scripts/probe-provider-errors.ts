/**
 * provider 错误样本探针（计划文档 §6.2）
 *
 * 目的：拿到目标网关对「上下文超长 / 媒体超限」的**真实**响应体，写成
 * `tests/fixtures/provider-errors/*.json`，作为 `error-classify.ts` 的输入。
 * 没有真实样本时不允许照抄 Anthropic/OpenAI 的措辞去猜分类规则。
 *
 * 安全约定：
 * - 默认 dry-run，只打印计划；必须显式 `--yes` 才会发请求。
 * - 从不写出提示词正文，只写摘要（消息数、字节数、sha256 前 8 位、内容类型）。
 * - 响应原文先过 `redactSecrets`，再按 8192 字符截断
 *   （与 `src/services/trace/traceRecorder.ts#RAW_BODY_MAX_CHARS` 同口径）。
 * - 不打印 API key。
 *
 * 用法：
 *   bun run probe:provider-errors                                  # dry-run，打印计划
 *   bun run probe:provider-errors --provider keketoken --yes        # 真正发送
 *   bun run probe:provider-errors --provider keketoken-claude --yes # Anthropic 协议路由
 *   bun run probe:provider-errors --scenario context_length --yes
 */
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { redactSecrets } from '../src/utils/logRedaction'

const RAW_TEXT_MAX_CHARS = 8192
const DEFAULT_OUT_DIR = 'tests/fixtures/provider-errors'
const CHARS_PER_TOKEN = 4

export type ProbeProtocol = 'openai-compatible' | 'anthropic'

export type ProviderTarget = {
  provider: string
  protocol: ProbeProtocol
  baseUrl: string
  token: string
  model: string
  contextWindow: number | undefined
  tokenSource: string
}

export type ProbeScenario = {
  name: string
  kind: 'control' | 'context_length' | 'many_images' | 'single_image' | 'oversized_image'
  body: Record<string, unknown>
  /** 粗略估算（4 字符/token），仅用于发送前提示量级。 */
  approxPromptTokens: number
  approxBytes: number
  contentTypes: string[]
  exploratory: boolean
  note: string
}

export type ProbeConfig = {
  settingsPath: string
  provider: string
  protocol?: ProbeProtocol
  model?: string
  outDir: string
  exceedTokens: number
  manyImageCount: number
  dryRun: boolean
  force: boolean
  all: boolean
  scenarios?: string[]
}

// ---------------------------------------------------------------- 配置解析

export function parseProbeArgs(argv: string[]): ProbeConfig {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag)
    return index >= 0 ? argv[index + 1] : undefined
  }
  const has = (flag: string) => argv.includes(flag)
  const protocol = value('--protocol')
  const scenarioNames: string[] = []
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--scenario' && argv[index + 1]) {
      scenarioNames.push(argv[index + 1] as string)
    }
  }

  return {
    settingsPath: value('--settings') ?? join(homedir(), '.claude', 'settings.json'),
    provider: value('--provider') ?? 'keketoken',
    protocol:
      protocol === 'openai-compatible' || protocol === 'anthropic'
        ? protocol
        : undefined,
    model: value('--model'),
    outDir: value('--out') ?? DEFAULT_OUT_DIR,
    exceedTokens: Number.parseInt(value('--exceed-tokens') ?? '8000', 10),
    manyImageCount: Number.parseInt(value('--images') ?? '150', 10),
    // 默认 dry-run：误触不会花钱。
    dryRun: !has('--yes'),
    force: has('--force'),
    all: has('--all'),
    scenarios: scenarioNames.length > 0 ? scenarioNames : undefined,
  }
}

/** 从 `~/.claude/settings.json` 里取出某个 provider 的端点、模型与鉴权。 */
export function selectProviderTarget(
  settings: unknown,
  providerName: string,
  overrides: { protocol?: ProbeProtocol; model?: string } = {},
): ProviderTarget {
  const providers = (settings as { providers?: Record<string, unknown> })
    ?.providers
  if (!providers || typeof providers !== 'object') {
    throw new Error('settings.json 里没有 providers 段')
  }
  const provider = providers[providerName] as
    | {
        type?: unknown
        model?: unknown
        env?: Record<string, unknown>
        adapterConfig?: { contextWindow?: unknown }
      }
    | undefined
  if (!provider) {
    throw new Error(
      `settings.json 里没有 provider "${providerName}"（可用：${Object.keys(providers).join(', ')}）`,
    )
  }

  const env = provider.env ?? {}
  const baseUrl = firstString(
    env.ANTHROPIC_BASE_URL,
    env.OPENAI_BASE_URL,
    env.OPENAI_COMPAT_BASE_URL,
  )
  if (!baseUrl) {
    throw new Error(`provider "${providerName}" 的 env 里没有 ANTHROPIC_BASE_URL`)
  }
  const token = firstString(env.ANTHROPIC_AUTH_TOKEN, env.ANTHROPIC_API_KEY)
  if (!token) {
    throw new Error(
      `provider "${providerName}" 的 env 里没有 ANTHROPIC_AUTH_TOKEN / ANTHROPIC_API_KEY`,
    )
  }

  const model = overrides.model ?? firstString(provider.model)
  if (!model) {
    throw new Error(`provider "${providerName}" 没有 model，请用 --model 指定`)
  }

  const declaredType = firstString(provider.type)
  const protocol =
    overrides.protocol ??
    (declaredType === 'anthropic' ? 'anthropic' : 'openai-compatible')
  const contextWindow =
    typeof provider.adapterConfig?.contextWindow === 'number'
      ? provider.adapterConfig.contextWindow
      : undefined

  return {
    provider: providerName,
    protocol,
    baseUrl: baseUrl.replace(/\/+$/, ''),
    token,
    model: normalizeModelName(model),
    contextWindow,
    tokenSource: env.ANTHROPIC_AUTH_TOKEN
      ? 'env.ANTHROPIC_AUTH_TOKEN'
      : 'env.ANTHROPIC_API_KEY',
  }
}

/** MiniClaude 的模型别名带 `[1m]` 这类窗口后缀，wire 上要去掉。 */
export function normalizeModelName(model: string): string {
  return model.replace(/\[[^\]]*\]\s*$/, '')
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.length > 0) return value
  }
  return undefined
}

// ---------------------------------------------------------------- 场景构造

/** 1x1 透明 PNG，用来制造「多图」压力而不是「单图超大」。 */
export const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg=='

/** 图片数量梯度：用来区分「模型不支持图片」与「图片数量超限」。 */
const IMAGE_LADDER = [2, 10, 50] as const

export type ScenarioOptions = {
  exceedTokens: number
  manyImageCount: number
  /** 只保留这些场景名（未命中就返回空数组，由调用方报错）。 */
  nameFilter?: string[]
}

export function buildProbeScenarios(
  target: Pick<ProviderTarget, 'protocol' | 'model' | 'contextWindow'>,
  options: ScenarioOptions,
): ProbeScenario[] {
  const contextWindow = target.contextWindow ?? 200_000
  const overflowTokens = contextWindow + options.exceedTokens

  const scenarios: ProbeScenario[] = [
    buildScenario({
      name: 'control_invalid_model',
      kind: 'control',
      target: { ...target, model: `${target.model}__probe_nonexistent` },
      messages: [{ role: 'user', content: 'ping' }],
      contentTypes: ['text'],
      exploratory: false,
      note: '不存在的模型：验证端点/鉴权可用，并给出网关错误信封形状（不消耗 token）',
    }),
    buildScenario({
      name: 'context_length',
      kind: 'context_length',
      target,
      messages: [{ role: 'user', content: longText(overflowTokens) }],
      contentTypes: ['text'],
      exploratory: false,
      note:
        `约 ${overflowTokens.toLocaleString()} token 的纯文本输入` +
        `（窗口 ${contextWindow.toLocaleString()} + ${options.exceedTokens.toLocaleString()}）`,
    }),
    buildScenario({
      name: 'many_images',
      kind: 'many_images',
      target,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'describe these images' },
            ...Array.from({ length: options.manyImageCount }, () =>
              buildImageBlock(target.protocol, TINY_PNG_BASE64),
            ),
          ],
        },
      ],
      contentTypes: ['text', 'image'],
      exploratory: false,
      note: `${options.manyImageCount} 张 1x1 PNG：探测「图片数量」上限`,
    }),
    buildScenario({
      name: 'single_image',
      kind: 'single_image',
      target,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'describe this image' },
            buildImageBlock(target.protocol, TINY_PNG_BASE64),
          ],
        },
      ],
      contentTypes: ['text', 'image'],
      exploratory: false,
      note: '单张 1x1 PNG：区分「模型不支持图片」与「图片数量超限」的基线',
    }),
    ...IMAGE_LADDER.map(count =>
      buildScenario({
        name: `images_${count}`,
        kind: 'many_images',
        target,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'describe these images' },
              ...Array.from({ length: count }, () =>
                buildImageBlock(target.protocol, TINY_PNG_BASE64),
              ),
            ],
          },
        ],
        contentTypes: ['text', 'image'],
        exploratory: true,
        note: `图片数梯度 ${count}：若 >=2 就失败且文案相同，说明是能力拒绝而不是数量上限`,
      }),
    ),
    buildScenario({
      name: 'context_length_x2',
      kind: 'context_length',
      target,
      messages: [{ role: 'user', content: longText(contextWindow * 2) }],
      contentTypes: ['text'],
      exploratory: true,
      note: `窗口两倍（约 ${(contextWindow * 2).toLocaleString()} token）：逼网关报“超长”本身；若也被接受，说明窗口配置不是限制项`,
    }),
    buildScenario({
      name: 'oversized_image',
      kind: 'oversized_image',
      target,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'describe this image' },
            buildImageBlock(target.protocol, oversizedPngBase64(20000, 20000)),
          ],
        },
      ],
      contentTypes: ['text', 'image'],
      exploratory: true,
      note: '声明 20000x20000 的 PNG 头（无像素数据）：探测「单图尺寸」上限；也可能被判为损坏图片，属探索性',
    }),
  ]

  const filter = options.nameFilter
  if (!filter || filter.length === 0) return scenarios
  return scenarios.filter(scenario => filter.includes(scenario.name))
}

/** 默认跑三个非探索性场景；`--all` 才带探索性场景。 */
export function selectScenarios(
  scenarios: ProbeScenario[],
  config: Pick<ProbeConfig, 'scenarios' | 'all'>,
): ProbeScenario[] {
  if (config.scenarios && config.scenarios.length > 0) return scenarios
  return config.all ? scenarios : scenarios.filter(scenario => !scenario.exploratory)
}

function buildScenario(input: {
  name: string
  kind: ProbeScenario['kind']
  target: Pick<ProviderTarget, 'protocol' | 'model'>
  messages: Array<Record<string, unknown>>
  contentTypes: string[]
  exploratory: boolean
  note: string
}): ProbeScenario {
  const body = buildBody(input.target, input.messages, 1)
  const json = JSON.stringify(body)
  return {
    name: input.name,
    kind: input.kind,
    body,
    approxPromptTokens: Math.ceil(json.length / CHARS_PER_TOKEN),
    approxBytes: new TextEncoder().encode(json).byteLength,
    contentTypes: input.contentTypes,
    exploratory: input.exploratory,
    note: input.note,
  }
}

function buildBody(
  target: Pick<ProviderTarget, 'protocol' | 'model'>,
  messages: Array<Record<string, unknown>>,
  maxTokens: number,
): Record<string, unknown> {
  // 非流式：错误体是干净 JSON，同时顺带补齐计划文档 A2 缺的非流式样本。
  if (target.protocol === 'anthropic') {
    return { model: target.model, max_tokens: maxTokens, messages, stream: false }
  }
  return { model: target.model, messages, max_tokens: maxTokens, stream: false }
}

function buildImageBlock(
  protocol: ProbeProtocol,
  base64: string,
): Record<string, unknown> {
  if (protocol === 'anthropic') {
    return {
      type: 'image',
      source: { type: 'base64', media_type: 'image/png', data: base64 },
    }
  }
  return {
    type: 'image_url',
    image_url: { url: `data:image/png;base64,${base64}` },
  }
}

function countScenarioImages(scenario: ProbeScenario): number {
  let total = 0
  for (const message of scenario.body.messages as Array<{
    content?: unknown
  }>) {
    const content = message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (!block || typeof block !== 'object') continue
      const type = (block as { type?: unknown }).type
      if (type === 'image' || type === 'image_url') total += 1
    }
  }
  return total
}

export function longText(approxTokens: number): string {
  const sentence = 'The quick brown fox jumps over the lazy dog. '
  const targetChars = Math.max(0, approxTokens) * CHARS_PER_TOKEN
  const repeats = Math.ceil(targetChars / sentence.length)
  return sentence.repeat(repeats).slice(0, targetChars)
}

/**
 * 生成一个只有 PNG 签名 + IHDR 的文件（声明宽高但无像素数据）。
 * 目的是让服务的尺寸校验先于解码触发；若网关先解像素，它会以
 * 「损坏图片」报错——样本同样有价值，脚本不假设结论。
 */
export function oversizedPngBase64(width: number, height: number): string {
  const ihdr = new Uint8Array(13)
  const ihdrView = new DataView(ihdr.buffer)
  ihdrView.setUint32(0, width)
  ihdrView.setUint32(4, height)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type: RGBA
  ihdr[10] = 0 // compression
  ihdr[11] = 0 // filter
  ihdr[12] = 0 // interlace

  const chunk = new Uint8Array(8 + ihdr.length + 4)
  const chunkView = new DataView(chunk.buffer)
  chunkView.setUint32(0, ihdr.length)
  chunk.set([0x49, 0x48, 0x44, 0x52], 4) // "IHDR"
  chunk.set(ihdr, 8)
  chunkView.setUint32(8 + ihdr.length, crc32(chunk.subarray(4, 8 + ihdr.length)))

  const png = new Uint8Array(8 + chunk.length)
  png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  png.set(chunk, 8)
  return bytesToBase64(png)
}

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

// ---------------------------------------------------------------- 响应归档

export type ProbeRecord = {
  schemaVersion: 1
  capturedAt: string
  provider: string
  protocol: ProbeProtocol
  endpointHost: string
  requestPath: string
  model: string
  scenario: string
  scenarioKind: ProbeScenario['kind']
  exploratory: boolean
  note: string
  requestShape: {
    messages: number
    contentTypes: string[]
    approxPromptTokens: number
    approxBytes: number
    bodySha256_8: string
  }
  status: number | null
  outcome: 'rejected' | 'accepted' | 'network_error'
  /** 仅控制场景：端点/鉴权是否可用。与 HTTP outcome 不同——403 model_not_allowed 也算 ok。 */
  preflightVerdict?: PreflightVerdict
  elapsedMs: number
  responseHeaders: Record<string, string>
  parsedError: { type?: string; code?: string; message?: string } | null
  /** 已脱敏、已截断；请求正文从不出现在这里。 */
  rawText: string
  rawTextTruncated: boolean
}

export function summarizeProbeResponse(params: {
  status: number
  rawText: string
  headers: Record<string, string>
}): Pick<
  ProbeRecord,
  'outcome' | 'parsedError' | 'rawText' | 'rawTextTruncated' | 'responseHeaders'
> {
  const redacted = redactSecrets(params.rawText)
  const truncated = redacted.length > RAW_TEXT_MAX_CHARS
  return {
    outcome: params.status >= 400 ? 'rejected' : 'accepted',
    parsedError: extractErrorEnvelope(params.rawText),
    rawText: truncated ? redacted.slice(0, RAW_TEXT_MAX_CHARS) : redacted,
    rawTextTruncated: truncated,
    responseHeaders: params.headers,
  }
}

/** 从任意形状的错误体里抠出 type/code/message，抠不到就返回 null。 */
export function extractErrorEnvelope(
  rawText: string,
): { type?: string; code?: string; message?: string } | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object') return null
  const root = parsed as Record<string, unknown>
  const inner =
    root.error && typeof root.error === 'object'
      ? (root.error as Record<string, unknown>)
      : root
  const pick = (key: string) =>
    typeof inner[key] === 'string' ? (inner[key] as string) : undefined
  const envelope = {
    type: pick('type'),
    code: pick('code'),
    message: pick('message'),
  }
  return envelope.type || envelope.code || envelope.message ? envelope : null
}

export type PreflightVerdict = 'ok' | 'auth_failed'

/**
 * preflight 只回答一个问题：端点可达、令牌可用吗？
 *
 * 不能按状态码判：目标网关（keketoken）对「不存在的模型」返回
 * `403 access_denied / model_not_allowed`，而令牌其实是有效的——把这当鉴权失败
 * 会误停整个采集。真正的凭据问题表现为 401 或 code/文案里的 key/token 字样。
 */
export function judgePreflight(params: {
  status: number | null
  parsedError: { type?: string; code?: string; message?: string } | null
  rawText: string
}): PreflightVerdict {
  const { status, parsedError, rawText } = params
  if (status === null) return 'ok'

  const code = `${parsedError?.code ?? ''} ${parsedError?.type ?? ''}`.toLowerCase()
  const message = (parsedError?.message ?? rawText).toLowerCase()

  // 模型级权限：preflight 目的已达成（端点可达、令牌被接受并回了业务错误）。
  if (/model_not_allowed|model.*not.*(found|exist)/.test(code)) return 'ok'

  if (status === 401) return 'auth_failed'
  if (
    /invalid[_ ]?api[_ ]?key|invalid[_ ]?token|token[_ ]?expired|unauthorized|authentication|unauthenticated/.test(
      code,
    )
  ) {
    return 'auth_failed'
  }
  if (
    /incorrect api key|invalid.*(api.?key|token)|请提供.*(令牌|密钥)|(令牌|密钥)(无效|已过期|不能为空|不存在)/.test(
      message,
    )
  ) {
    return 'auth_failed'
  }
  return 'ok'
}

/** 响应头只保留排障需要的几个；`set-cookie` 之类一律丢弃。 */
export function pickResponseHeaders(headers: Headers): Record<string, string> {
  const keep = [
    'content-type',
    'content-length',
    'request-id',
    'x-request-id',
    'x-oneapi-request-id',
    'cf-ray',
    'server',
  ]
  const picked: Record<string, string> = {}
  for (const key of keep) {
    const value = headers.get(key)
    if (value !== null) picked[key] = value
  }
  return picked
}

export function formatProbeReport(
  records: ProbeRecord[],
  target: ProviderTarget,
  outDir: string,
): string {
  const lines: string[] = []
  lines.push(
    `provider=${target.provider} protocol=${target.protocol} model=${target.model}`,
  )
  lines.push(
    `host=${safeHost(target.baseUrl)} 密钥来源=${target.tokenSource}（不显示）`,
  )
  lines.push('')
  for (const record of records) {
    const error = record.parsedError
    lines.push(
      `[${record.scenario}] status=${record.status ?? 'network_error'} outcome=${record.outcome}` +
        (record.rawTextTruncated ? ' (rawText 已截断)' : ''),
    )
    if (error) {
      lines.push(
        `  type=${error.type ?? '-'} code=${error.code ?? '-'} message=${truncate(error.message ?? '-', 200)}`,
      )
    } else if (record.rawText) {
      lines.push(`  raw=${truncate(record.rawText.replace(/\s+/g, ' '), 200)}`)
    }
    lines.push(
      `  文件：${join(outDir, `${record.provider}__${record.scenario}.json`)}`,
    )
  }
  lines.push('')
  lines.push(
    '下一步：据 rawText 里网关的真实措辞扩 isMediaSizeError / 新建 error-classify.ts，' +
      '禁止照抄 Anthropic 措辞。',
  )
  return lines.join('\n')
}

function truncate(value: string, limit: number): string {
  return value.length > limit ? `${value.slice(0, limit)}…` : value
}

function safeHost(baseUrl: string): string {
  try {
    return new URL(baseUrl).host
  } catch {
    return 'invalid-url'
  }
}

export function requestPathFor(protocol: ProbeProtocol): string {
  return protocol === 'anthropic' ? '/messages' : '/chat/completions'
}

export async function sha256_8(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(value),
  )
  return Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0'),
  )
    .join('')
    .slice(0, 8)
}

// ---------------------------------------------------------------- 主流程

const USAGE = `provider 错误样本探针（默认 dry-run）

  --provider <name>      settings.json 里的 provider 名（默认 keketoken）
  --settings <path>      默认 ~/.claude/settings.json
  --protocol <p>         openai-compatible | anthropic（默认取 provider.type）
  --model <id>           覆盖 provider 的 model
  --scenario <name>      只跑指定场景（可重复）；可用：control_invalid_model /
                         context_length / many_images / single_image / images_2 /
                         images_10 / images_50 / context_length_x2 / oversized_image
  --all                  连探索性场景一起跑
  --exceed-tokens <n>    超窗场景的超出量（默认 8000）
  --images <n>           多图场景的图片数（默认 150）
  --out <dir>            默认 ${DEFAULT_OUT_DIR}
  --yes                  真正发送请求（不加就是 dry-run）
  --force                preflight 失败也继续跑其余场景
`

if (import.meta.main) {
  const config = parseProbeArgs(process.argv.slice(2))
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log(USAGE)
    process.exit(0)
  }

  if (!existsSync(config.settingsPath)) {
    console.error(`找不到 settings 文件：${config.settingsPath}`)
    process.exit(2)
  }

  let target: ProviderTarget
  try {
    const settings = await Bun.file(config.settingsPath).json()
    target = selectProviderTarget(settings, config.provider, {
      protocol: config.protocol,
      model: config.model,
    })
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(2)
  }

  const built = buildProbeScenarios(target, {
    exceedTokens: config.exceedTokens,
    manyImageCount: config.manyImageCount,
    nameFilter: config.scenarios,
  })
  if (built.length === 0) {
    console.error(`没有匹配的场景：${config.scenarios?.join(', ')}`)
    process.exit(2)
  }
  const selected = selectScenarios(built, config)

  const path = requestPathFor(target.protocol)
  console.log(
    `目标：${safeHost(target.baseUrl)}${path}  provider=${target.provider} ` +
      `protocol=${target.protocol} model=${target.model}`,
  )
  console.log(`场景数=${selected.length} 输出目录=${resolve(config.outDir)}`)
  for (const scenario of selected) {
    const images = countScenarioImages(scenario)
    console.log(
      `  - ${scenario.name}: body ${(scenario.approxBytes / 1024).toFixed(1)} KiB` +
        (images > 0
          ? `（含 ${images} 张图片，图片 token 由服务端另计）`
          : ` ≈ ${scenario.approxPromptTokens.toLocaleString()} prompt tokens`) +
        `${scenario.exploratory ? '（探索性）' : ''}`,
    )
  }

  // 大请求是唯一可能真花钱的一项：被拒绝的请求通常不计费，但这未经证实。
  const bigOnes = selected.filter(
    scenario => scenario.kind === 'context_length' && scenario.exploratory === false,
  )
  const overflow = bigOnes[0]
  if (overflow) {
    console.log(
      `\n提示：context_length 场景约 ${overflow.approxPromptTokens.toLocaleString()} 输入 token；` +
        '若网关计费该请求，按文档 §4.10 谷时费率（miss ¥0.25/M）量级约 ¥' +
        ((overflow.approxPromptTokens / 1_000_000) * 0.25).toFixed(2) +
        '（被拒绝是否计费未验证）。',
    )
  }
  if (selected.some(scenario => scenario.name === 'context_length_x2')) {
    const x2 = selected.find(scenario => scenario.name === 'context_length_x2')!
    console.log(
      `注意：context_length_x2 约 ${x2.approxPromptTokens.toLocaleString()} 输入 token，` +
        `若被接受且计费，量级约 ¥${((x2.approxPromptTokens / 1_000_000) * 0.25).toFixed(2)}。`,
    )
  }

  if (config.dryRun) {
    console.log('')
    console.log('dry-run：未发送任何请求。确认后加 --yes 执行。')
    console.log(USAGE)
    process.exit(0)
  }

  await mkdir(config.outDir, { recursive: true })
  const records: ProbeRecord[] = []

  for (const scenario of selected) {
    const started = performance.now()
    const bodySha = await sha256_8(JSON.stringify(scenario.body))
    let status: number | null = null
    let rawText = ''
    let headers: Record<string, string> = {}

    try {
      const response = await fetch(`${target.baseUrl}${path}`, {
        method: 'POST',
        headers: requestHeaders(target),
        body: JSON.stringify(scenario.body),
      })
      status = response.status
      headers = pickResponseHeaders(response.headers)
      rawText = await response.text()
    } catch (error) {
      const record: ProbeRecord = {
        ...baseRecord(scenario, target, bodySha),
        elapsedMs: Math.round(performance.now() - started),
        outcome: 'network_error',
        rawText: error instanceof Error ? error.name : 'unknown',
      }
      records.push(record)
      await writeRecord(config.outDir, record)
      continue
    }

    const summary = summarizeProbeResponse({ status, rawText, headers })
    const preflightVerdict =
      scenario.kind === 'control'
        ? judgePreflight({ status, parsedError: summary.parsedError, rawText })
        : undefined
    const record: ProbeRecord = {
      ...baseRecord(scenario, target, bodySha),
      status,
      elapsedMs: Math.round(performance.now() - started),
      ...summary,
      ...(preflightVerdict ? { preflightVerdict } : {}),
    }
    records.push(record)
    await writeRecord(config.outDir, record)
    console.log(
      `[${scenario.name}] status=${status} ${summary.outcome}` +
        (summary.parsedError?.message
          ? ` · ${truncate(summary.parsedError.message, 120)}`
          : ''),
    )

    // preflight 若连鉴权/端点都不通，继续跑只会浪费钱。状态码不可单独作依据：
    // 403 既可能是凭据问题，也可能是 model_not_allowed（令牌有效）。
    if (scenario.kind === 'control' && !config.force && selected.length > 1) {
      if (preflightVerdict === 'auth_failed') {
        console.error(
          'preflight 未通过（鉴权/端点问题），已停止。修好配置后重跑，或加 --force 继续。',
        )
        break
      }
      if (status !== null && status >= 400) {
        console.log(
          `preflight 通过：网关回了业务错误（${summary.parsedError?.code ?? status}），` +
            '说明端点可达、令牌被接受，继续采集。',
        )
      }
    }
  }

  console.log('')
  console.log(formatProbeReport(records, target, config.outDir))
  process.exit(records.some(record => record.outcome === 'network_error') ? 1 : 0)
}

function requestHeaders(target: ProviderTarget): Record<string, string> {
  if (target.protocol === 'anthropic') {
    return {
      'x-api-key': target.token,
      'anthropic-version': '2023-06-01',
      'content-type': 'application/json',
    }
  }
  return {
    authorization: `Bearer ${target.token}`,
    'content-type': 'application/json',
  }
}

function baseRecord(
  scenario: ProbeScenario,
  target: ProviderTarget,
  bodySha: string,
): ProbeRecord {
  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    provider: target.provider,
    protocol: target.protocol,
    endpointHost: safeHost(target.baseUrl),
    requestPath: requestPathFor(target.protocol),
    model: target.model,
    scenario: scenario.name,
    scenarioKind: scenario.kind,
    exploratory: scenario.exploratory,
    note: scenario.note,
    requestShape: {
      messages: (scenario.body.messages as unknown[]).length,
      contentTypes: scenario.contentTypes,
      approxPromptTokens: scenario.approxPromptTokens,
      approxBytes: scenario.approxBytes,
      bodySha256_8: bodySha,
    },
    status: null,
    outcome: 'network_error',
    elapsedMs: 0,
    responseHeaders: {},
    parsedError: null,
    rawText: '',
    rawTextTruncated: false,
  }
}

async function writeRecord(outDir: string, record: ProbeRecord): Promise<void> {
  // 文件名带 provider：同一目录下可能存多个网关的同名场景，不能互相覆盖。
  const fileName = `${record.provider}__${record.scenario}.json`
  await Bun.write(
    join(outDir, fileName),
    `${JSON.stringify(record, null, 2)}\n`,
  )
}
