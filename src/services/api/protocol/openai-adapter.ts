// MiniClaude/src/services/api/protocol/openai-adapter.ts
import OpenAI from 'openai'
import { logForDebugging } from '../../../utils/debug.js'
import { observeRequest, observeUsage, type CacheObservationFields } from '../cacheObservation.js'
import {
  clampMaxOutputTokens,
  getProviderMaxOutputTokens,
} from '../../../utils/model/modelOutputLimits.js'
import type { ProtocolAdapter, ProtocolFeature } from './adapter'
import type { AdapterPricing, AdapterRequest, ContentBlock, PricingSource, UnifiedResponse, UnifiedStreamEvent, Usage } from './types'

export interface OpenAIAdapterConfig {
  baseURL: string
  apiKey: string
  modelMapping?: Record<string, string>
  modelCapabilityOverrides?: Record<string, Partial<Record<ProtocolFeature, boolean>>>
  /** 流式 usage 上报开关（默认 true；旧版 vLLM / 部分网关 400 拒绝 stream_options 时设 false） */
  includeUsage?: boolean
  /** provider 级上下文窗口 / 最大输出（默认 128K / 4096；DeepSeek 64K / Qwen 32K 需显式配置） */
  contextWindow?: number
  maxOutputTokens?: number
  /** 透传 proxy/mTLS fetch 与自定义请求选项（H2） */
  fetch?: typeof fetch
  fetchOptions?: OpenAI.RequestOptions
  // ---------------------------------------------------------------------
  // A1-A4 新增（docs/openai-thinking-support-plan.md §五），全部默认关闭
  // ---------------------------------------------------------------------
  /** A1 思考模式：'reasoning_effort'（分级，推荐）/ 'auto'（兼容兜底，不发参数仅解析响应）/ 'none'（默认） */
  thinkingMode?: 'none' | 'reasoning_effort' | 'auto'
  /** A1 响应思考内容字段探测列表（默认 ['reasoning_content']，o 系/DeepSeek/Qwen 均此字段） */
  reasoningContentFields?: string[]
  /** A1 Claude effort → OpenAI reasoning_effort 映射；null = 该等级不支持（降级到最近较低已支持等级） */
  reasoningEffortMap?: Record<string, string | null>
  /** A1 兜底 reasoning_effort 等级（默认 'medium'，OpenAI 官方默认） */
  defaultReasoningEffort?: string
  /** A1 输出 token 字段名（o 系需 'max_completion_tokens'；默认 'max_tokens'） */
  maxTokensParam?: 'max_tokens' | 'max_completion_tokens'
  /** A2 图片输入（默认 false；true → supports('image_input')=true 且顶层 user 图片转 image_url） */
  imageInput?: boolean
  /** A2 tool_result 内嵌图片透传开关（默认随 imageInput；个别兼容端点不支持 role:"tool" 消息内 image_url，设 false 回退文本化） */
  toolResultImages?: boolean
  /** A3 结构化输出 wire 模式：'json_schema' 发 response_format / 'none'（默认）不发 */
  structuredOutputMode?: 'json_schema' | 'none'
  /** A4 usage 缓存字段探测表（点分嵌套路径；默认多字段依次探测 DeepSeek/OpenAI 常见字段） */
  usageCacheFields?: { read?: string[]; creation?: string[] }
  /** A1 assistant 历史 thinking 块是否回传该消息顶层 reasoning_content（DeepSeek V4 要求 true） */
  assistantReasoningPassthrough?: boolean
  /** per-model 覆盖（仅限纯 wire 字段，见方案 §五；registry 从 providers.<name>.models 收窄而来） */
  modelConfigs?: Record<string, Partial<OpenAIAdapterConfig>>
  /**
   * A6：provider 价格表（每百万 token）。配置后 cost-tracker 会为 OpenAI 兼容路线
   * 产出非零成本；未配置时保持零成本（既有行为）。
   */
  pricing?: AdapterPricing
  /**
   * P4：价目来源开关。默认 `'snapshot'`（网关快照优先、settings 兜底）；
   * `'config'` 时完全忽略快照，只用上面的 `pricing`。
   */
  pricingSource?: PricingSource
}

/**
 * A1 默认 effort → reasoning_effort 映射（Claude 等级 → OpenAI 等级）。
 *
 * 恒等映射，`max` 收敛到 `high`。此前是四档整体下移一级
 * （low→minimal / medium→low / high→medium / max→high），用户在 Claude 侧选
 * `high` 实际只发 `medium`，属静默降质（#7）。`minimal` 一并去掉：SDK 类型允许
 * 不等于端点支持，旧 vLLM / 部分兼容端点会因未知值 400。`max` 不直接发
 * `xhigh`/`max` 也是同一理由（OpenAI 官方 o 系上限为 high），需要时用
 * reasoningEffortMap 显式覆盖。
 */
const DEFAULT_REASONING_EFFORT_MAP: Record<string, string | null> = {
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'high',
}

/** A1 Claude effort 等级顺序（用于 null 降级：取最近的较低已支持等级） */
const EFFORT_LEVELS = ['low', 'medium', 'high', 'max'] as const

/** A1 兜底默认等级（OpenAI 官方默认） */
const DEFAULT_REASONING_EFFORT = 'medium'

/**
 * A4 usage 缓存字段默认探测表（DeepSeek / OpenAI / 其他网关依次探测）。
 *
 * creation 默认为空 —— DeepSeek 的 `prompt_cache_miss_tokens` 语义是「未命中缓存的
 * 普通输入」，不是 Anthropic 的「缓存写入（1.25x 计费）」。仓库的 token 统计按
 * input + cache_creation + cache_read 求和（utils/tokens.ts getTokenCountFromUsage、
 * analyzeContext.ts 状态栏口径），把 miss 映射到 creation 会让总数超过 prompt_tokens
 * （prompt=2000/hit=1500/miss=500 → 求和 2500）。确认网关真的上报「缓存写入」
 * 语义时，用 usageCacheFields.creation 显式开启。
 */
const DEFAULT_USAGE_CACHE_FIELDS = {
  read: ['prompt_cache_hit_tokens', 'prompt_tokens_details.cached_tokens', 'cached_tokens'],
  creation: [] as string[],
}

/**
 * A2 视觉模型名自动检测正则（改造②）：模型名含视觉关键词 → 默认开启 image_input。
 * 无 bare `|multimod`：既冗余（multimodal 已在上方捕获组带边界）又有误匹配风险
 * （无锚定会命中任意含 `multimod` 前缀的串，如 xmultimodalfoo → 不当开启）。
 */
const VISION_MODEL_RE = /(?:^|[-_. /])(vision|visual|vl|image|multimodal)(?:$|[-_. /0-9])/i

function blockContentToString(blocks: ContentBlock[]): string {
  return blocks.map(b => (b.type === 'text' ? b.text : '')).join('')
}

/** ANTHROPIC_CUSTOM_HEADERS（curl 风格 "Name: Value" 每行一个）→ OpenAI SDK defaultHeaders */
function parseCustomHeaders(): Record<string, string> | undefined {
  const raw = process.env.ANTHROPIC_CUSTOM_HEADERS
  if (!raw) return undefined
  const headers: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const colonIdx = line.indexOf(':')
    if (colonIdx === -1) continue
    const name = line.slice(0, colonIdx).trim()
    const value = line.slice(colonIdx + 1).trim()
    if (name) headers[name] = value
  }
  return Object.keys(headers).length > 0 ? headers : undefined
}

interface ToolCallAcc {
  id: string
  name: string
  arguments: string
}

export class OpenAICompatibleAdapter implements ProtocolAdapter {
  readonly protocolType = 'openai-compatible' as const
  readonly providerName = 'OpenAI Compatible'

  constructor(private config: OpenAIAdapterConfig) {}

  /**
   * 返回底层 fetch 被替换的独立实例（trace 录制 / 代理注入）。
   * 不修改共享实例 config——每个 provider 的 adapter 由 registry 持有并被并发请求复用。
   */
  withFetch(fetchFn: typeof fetch): OpenAICompatibleAdapter {
    return new OpenAICompatibleAdapter({ ...this.config, fetch: fetchFn })
  }

  /**
   * A6：价格表解析顺序 per-model → provider 级。
   * 未配置返回 undefined（cost-tracker 保持零成本）。
   */
  getPricing(model?: string): AdapterPricing | undefined {
    const fromModel = model ? this.getModelConfig(model).pricing : undefined
    return fromModel ?? this.config.pricing
  }

  /** P4：价目来源开关（默认快照优先；`config` = 忽略快照，只用 settings 价） */
  getPricingSource(): PricingSource {
    return this.config.pricingSource ?? 'snapshot'
  }

  /** F1：BetaToolChoice → OpenAI tool_choice 映射；'auto'/undefined 不传（默认行为） */
  private toOpenAIToolChoice(
    toolChoice: AdapterRequest['toolChoice'],
  ): OpenAI.Chat.ChatCompletionToolChoiceOption | undefined {
    if (!toolChoice || toolChoice.type === 'auto') return undefined
    if (toolChoice.type === 'any') return 'required'
    if (toolChoice.type === 'none') return 'none'
    if (toolChoice.type === 'tool') return { type: 'function', function: { name: toolChoice.name } }
    return undefined
  }

  supports(feature: ProtocolFeature, model?: string): boolean {
    // 能力声明字段（thinking/adaptive_thinking/image_input）：开启唯一入口为
    // thinkingMode / imageInput；modelCapabilityOverrides 对这三项仅支持强制关
    // （true 方向被忽略——防止声明与 wire 脱节，见方案 §六.1 / 新问题 1）。
    if (feature === 'thinking' || feature === 'adaptive_thinking' || feature === 'image_input') {
      // override 强制关（per-model 优先于 '*'；优先级最高，压过 thinkingMode/imageInput）
      if (model && this.config.modelCapabilityOverrides?.[model]?.[feature] === false) return false
      if (this.config.modelCapabilityOverrides?.['*']?.[feature] === false) return false
      if (feature === 'image_input') {
        // 改造②：显式 imageInput 优先级最高；未显式配置时按**wire 名**视觉关键词自动开启
        // （定位为「兜底启发式」：gpt-4o 等不含关键词的视觉模型不会自开，需显式 imageInput: true）。
        // 注意：请求 model 是 canonical Claude 名（claude-sonnet-4-6 等），从不命中视觉
        // 关键词正则——必须用 mapModel() 映射后的 wire 名（如 qwen-vl-max / *-vision-exp）
        // 做检测，否则名称自动检测在生产链路永远不触发（用户验证结论）。
        // 上方 override 强制关仍按 canonical model 匹配（测试 374 已确认能力判断基于 canonical 名），
        // 此处仅名称检测改用 wire 名。
        if (this.config.imageInput !== undefined) return this.config.imageInput === true
        if (model === undefined) return false
        const wireName = this.mapModel(model)
        return wireName !== '' && VISION_MODEL_RE.test(wireName)
      }
      return this.config.thinkingMode !== undefined && this.config.thinkingMode !== 'none'
    }
    // 其余 feature：维持 override 优先
    if (model && this.config.modelCapabilityOverrides?.[model]?.[feature] !== undefined) {
      return this.config.modelCapabilityOverrides[model][feature]!
    }
    if (this.config.modelCapabilityOverrides?.['*']?.[feature] !== undefined) {
      return this.config.modelCapabilityOverrides['*'][feature]!
    }
    const defaultTrue: ProtocolFeature[] = ['streaming', 'parallel_tool_use', 'structured_output']
    return defaultTrue.includes(feature)
  }

  // -------------------------------------------------------------------------
  // A1-A4 helpers（per-model 配置按 request.model 解析，见方案 §五接口决策 B）
  // -------------------------------------------------------------------------

  /** 当前请求模型的 per-model wire 配置（models.<id> 覆盖 provider 级；无则空对象） */
  private getModelConfig(model: string): Partial<OpenAIAdapterConfig> {
    return this.config.modelConfigs?.[model] ?? {}
  }

  /** A1：当前请求模型是否开启思考（thinkingMode + per-model/'*' override 强制关） */
  private thinkingEnabled(model: string): boolean {
    if (this.config.thinkingMode === undefined || this.config.thinkingMode === 'none') return false
    if (this.config.modelCapabilityOverrides?.[model]?.thinking === false) return false
    if (this.config.modelCapabilityOverrides?.['*']?.thinking === false) return false
    return true
  }

  /**
   * A1：Claude effort（low/medium/high/max）→ OpenAI reasoning_effort。
   * - effort 存在：经 reasoningEffortMap 映射；值 null（该等级不支持）→ 降级到
   *   最近的已支持等级（先较低后较高，如 DeepSeek V4 的 low→null 实际发 high）；
   * - effort 缺失：直接下发 defaultReasoningEffort（OpenAI 官方等级，默认 'medium'，
   *   杜绝“名义开启实际不思考”）。
   */
  private resolveReasoningEffort(model: string, effort?: string): string | undefined {
    const cfg = this.getModelConfig(model)
    if (effort !== undefined) {
      const map =
        cfg.reasoningEffortMap ?? this.config.reasoningEffortMap ?? DEFAULT_REASONING_EFFORT_MAP
      const direct = map[effort]
      if (typeof direct === 'string' && direct.length > 0) return direct
      // null（明确不支持）或未知等级 → 先向下找最近较低已支持等级，再向上找
      const idx = EFFORT_LEVELS.indexOf(effort as (typeof EFFORT_LEVELS)[number])
      if (idx >= 0) {
        for (let i = idx - 1; i >= 0; i--) {
          const v = map[EFFORT_LEVELS[i]]
          if (typeof v === 'string' && v.length > 0) return v
        }
        for (let i = idx + 1; i < EFFORT_LEVELS.length; i++) {
          const v = map[EFFORT_LEVELS[i]]
          if (typeof v === 'string' && v.length > 0) return v
        }
      }
      // effort 不在低→高顺序中：任意已支持等级兑底
      for (const level of EFFORT_LEVELS) {
        const v = map[level]
        if (typeof v === 'string' && v.length > 0) return v
      }
      return undefined
    }
    return (
      cfg.defaultReasoningEffort ?? this.config.defaultReasoningEffort ?? DEFAULT_REASONING_EFFORT
    )
  }

  /** A1：从响应对象（delta/message）提取思考内容（按 reasoningContentFields 依次探测） */
  private extractReasoning(obj: Record<string, unknown>, model: string): string | undefined {
    const cfg = this.getModelConfig(model)
    const fields =
      cfg.reasoningContentFields ??
      this.config.reasoningContentFields ??
      ['reasoning_content']
    for (const f of fields) {
      const v = obj[f]
      if (typeof v === 'string' && v.length > 0) return v
    }
    return undefined
  }

  /** A4：按点分嵌套路径取值（如 'prompt_tokens_details.cached_tokens'） */
  private getNested(obj: Record<string, unknown>, path: string): unknown {
    let cur: unknown = obj
    for (const key of path.split('.')) {
      if (cur === null || typeof cur !== 'object') return undefined
      cur = (cur as Record<string, unknown>)[key]
    }
    return cur
  }

  /** A4：从 OpenAI usage 提取缓存 token（DeepSeek prompt_cache_hit/miss_tokens 等） */
  private extractCacheTokens(
    usage: Record<string, unknown>,
    model: string,
  ): { cacheReadTokens?: number; cacheCreationTokens?: number } {
    const cfg = this.getModelConfig(model)
    const fields = cfg.usageCacheFields ?? this.config.usageCacheFields
    // 按 key 合并默认表：未声明的 key 沿用默认探测路径（此前整体替换，只写
    // creation 会静默关掉 read 探测）；显式传空数组则关闭该 key 的探测。
    const readPaths = fields?.read ?? DEFAULT_USAGE_CACHE_FIELDS.read
    const creationPaths = fields?.creation ?? DEFAULT_USAGE_CACHE_FIELDS.creation
    let cacheReadTokens: number | undefined
    let cacheCreationTokens: number | undefined
    for (const path of readPaths) {
      const v = this.getNested(usage, path)
      if (typeof v === 'number' && v > 0) {
        cacheReadTokens = v
        break
      }
    }
    for (const path of creationPaths) {
      const v = this.getNested(usage, path)
      if (typeof v === 'number' && v > 0) {
        cacheCreationTokens = v
        break
      }
    }
    return {
      ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
      ...(cacheCreationTokens !== undefined ? { cacheCreationTokens } : {}),
    }
  }

  private mergeUsage(previous: Usage | undefined, next: Usage): Usage {
    if (!previous) return next
    return {
      inputTokens: next.inputTokens || previous.inputTokens,
      outputTokens: next.outputTokens || previous.outputTokens,
      ...(next.cacheReadTokens !== undefined
        ? { cacheReadTokens: next.cacheReadTokens }
        : previous.cacheReadTokens !== undefined
          ? { cacheReadTokens: previous.cacheReadTokens }
          : {}),
      ...(next.cacheCreationTokens !== undefined
        ? { cacheCreationTokens: next.cacheCreationTokens }
        : previous.cacheCreationTokens !== undefined
          ? { cacheCreationTokens: previous.cacheCreationTokens }
          : {}),
    }
  }

  /** A4：OpenAI usage → Unified Usage（含缓存统计） */
  private toUsage(
    usage: OpenAI.Completions.CompletionUsage | undefined,
    model: string,
    source: 'stream' | 'non-stream',
    requestId: string,
  ): Usage {
    const cacheFields: CacheObservationFields | undefined =
      this.getModelConfig(model).usageCacheFields ?? this.config.usageCacheFields
    observeUsage(usage, source, cacheFields, requestId)
    if (!usage) return { inputTokens: 0, outputTokens: 0 }
    const raw = usage as unknown as Record<string, unknown>
    // A5：Anthropic input_tokens 语义不含缓存命中与缓存写入——OpenAI prompt_tokens
    // 包含 cached_tokens（全部命中时 prompt_tokens == cached_tokens，UI 显示
    // 「cache read == input」且输入统计虚高）。扣除缓存部分对齐 Anthropic 语义。
    const cache = this.extractCacheTokens(raw, model)
    return {
      // input 语义 = prompt_tokens 中既非缓存命中、也非缓存写入的部分。两者都减，
      // 保证 input + read + creation === prompt_tokens（仓库按三者求和，
      // 只减 read 会在 creation 显式开启时重复计数）。creation 默认为空
      // （见 DEFAULT_USAGE_CACHE_FIELDS），此时 input 即 DeepSeek 的 miss 数。
      inputTokens: Math.max(
        (usage.prompt_tokens ?? 0) -
          (cache.cacheReadTokens ?? 0) -
          (cache.cacheCreationTokens ?? 0),
        0,
      ),
      // 仅缺失才兑底（避免中途 usage-only chunk 缺 completion_tokens 时产出 0）
      outputTokens: usage.completion_tokens ?? 0,
      ...cache,
    }
  }

  /**
   * A1/A3：统一请求体构造（per-model wire 字段在此按 request.model 生效）。
   * - reasoning_effort 模式：request.thinking 存在（思考开启且 claude.ts 未关闭）时
   *   下发 reasoning_effort（effort 映射 → defaultReasoningEffort → 'medium'），
   *   思考开启时强制省略 temperature（双保险）；auto 模式不发任何 reasoning 参数
   *   （claude.ts 已在 hasThinking 时省略 temperature，正常路径无 temperature）。
   * - structuredOutputMode 'json_schema'：outputFormat → response_format（容错忽略非法 schema）
   */
  private buildRequestBody<T extends boolean>(
    request: AdapterRequest,
    stream: T,
  ): OpenAI.Chat.ChatCompletionCreateParams & { stream: T } {
    const model = request.model
    const wireModel = this.mapModel(model)
    const cfg = this.getModelConfig(model)
    const maxTokensParam = cfg.maxTokensParam ?? this.config.maxTokensParam ?? 'max_tokens'
    const body: OpenAI.Chat.ChatCompletionCreateParams = {
      model: wireModel,
      messages: this.toOpenAIMessages(request),
      ...(request.tools.length > 0
        ? { tools: request.tools.map(t => this.toOpenAITool(t)) }
        : {}),
      ...(request.toolChoice ? { tool_choice: this.toOpenAIToolChoice(request.toolChoice) } : {}),
      stream,
    }
    // A1：maxTokensParam（o 系用 max_completion_tokens；默认 max_tokens）
    // 兜底夹取：上游（context.ts / retry / compact / forkedAgent）的 override 路径
    // 不受供应商上限约束，超限会被网关以 400 "max_tokens parameter is illegal" 拒绝。
    // 夹取按模型识别供应商上限（deepseek 384000 / GLM 131072），不做全局硬编码。
    const providerLimit = getProviderMaxOutputTokens(wireModel)
    const maxTokens =
      providerLimit === undefined
        ? Math.max(1, Math.trunc(request.maxTokens || 0) || 1)
        : clampMaxOutputTokens(request.maxTokens, 1, wireModel)
    if (maxTokensParam === 'max_completion_tokens') {
      body.max_completion_tokens = maxTokens
    } else {
      body.max_tokens = maxTokens
    }

    const thinking = this.thinkingEnabled(model) && request.thinking !== undefined
    if (thinking && this.config.thinkingMode === 'reasoning_effort') {
      const reasoningEffort = this.resolveReasoningEffort(model, request.effort)
      if (reasoningEffort) {
        body.reasoning_effort = reasoningEffort as OpenAI.ReasoningEffort
      }
      // reasoning_effort 模式思考开启 → 省略 temperature（双保险；o 系拒绝）
    } else if (request.temperature !== undefined) {
      body.temperature = request.temperature
    }

    // A3：structuredOutputMode 是纯 wire 字段，支持 models.<id> 覆盖 provider 级（评审 B）
    const structuredOutputMode =
      cfg.structuredOutputMode ?? this.config.structuredOutputMode
    if (structuredOutputMode === 'json_schema' && request.outputFormat) {
      try {
        body.response_format = {
          type: 'json_schema',
          json_schema: {
            name: 'output',
            schema: JSON.parse(request.outputFormat),
            // strict:false 规避 OpenAI 严格子集约束（部分 schema 不满足会 400）
            strict: false,
          },
        }
      } catch {
        // 非法 JSON schema 容错忽略（不破坏主请求）
      }
    }
    return body as OpenAI.Chat.ChatCompletionCreateParams & { stream: T }
  }

  private mapModel(model: string): string {
    if (this.config.modelMapping?.[model]) {
      return this.config.modelMapping[model]
    }
    return model
  }

  /**
   * A2 tool_result 内容 → OpenAI tool 消息 content（改造①）。
   * imageInput 开启（且未显式关闭 toolResultImages）时输出 parts 数组
   * （text + image_url），tool_result 内嵌图片不再丢失；否则维持现状纯文本化。
   * 注意：这是类的私有方法（非自由函数），复用 this.supports / this.toolResultImages。
   */
  private toolResultToContent(
    blocks: ContentBlock[],
    model: string,
    isError?: boolean,
  ): string | OpenAI.Chat.ChatCompletionContentPart[] {
    const withImages =
      this.supports('image_input', model) && this.config.toolResultImages !== false
    if (!withImages) {
      // 维持现状（兼容回退）；未开启者同样保留 error 前缀，行为与现状一致
      return `${isError ? '[tool error] ' : ''}${blockContentToString(blocks)}`
    }
    const parts: OpenAI.Chat.ChatCompletionContentPart[] = []
    if (isError) parts.push({ type: 'text', text: '[tool error] ' }) // parts 分支同样标注失败
    for (const b of blocks) {
      if (b.type === 'text') {
        parts.push({ type: 'text', text: b.text })
      } else if (b.type === 'image' && b.source.type === 'base64' && b.source.data) {
        parts.push({
          type: 'image_url',
          image_url: {
            url: `data:${b.source.media_type ?? 'image/png'};base64,${b.source.data}`,
          },
        })
      } else if (b.type === 'image' && b.source.type === 'url' && b.source.data) {
        parts.push({ type: 'image_url', image_url: { url: b.source.data } })
      }
    }
    // 兑底：blocks 既无 text 也无 image 时返回空数组；部分严格端点会拒绝空 content，
    // 回退为空 text part（行为对齐原实现的空字符串 ''）
    if (parts.length === 0) parts.push({ type: 'text', text: '' })
    return parts
  }

  private toOpenAIMessages(req: AdapterRequest): OpenAI.Chat.ChatCompletionMessageParam[] {
    const messages: OpenAI.Chat.ChatCompletionMessageParam[] = []

    // system 消息：Anthropic 是顶层参数，OpenAI 是 messages 中的一条
    if (req.system.length > 0) {
      messages.push({
        role: 'system',
        content: req.system.join('\n'),
      })
    }

    for (const msg of req.messages) {
      switch (msg.role) {
        case 'user': {
          const content: OpenAI.Chat.ChatCompletionContentPart[] = []
          // text 与 tool_result 交替时，先 flush 已累积的 user content 为一条 user 消息，
          // 再为每个 tool_result 发独立 role:"tool" 消息 —— OpenAI 协议要求工具结果以
          // role:"tool" + tool_call_id 紧跟 assistant tool_calls 消息，否则严格端点 400
          // （"An assistant message with 'tool_calls' must be followed by tool messages"）。
          const flushUser = () => {
            if (content.length === 0) return
            // 单文本块降级为字符串：OpenAI 规范允许 content 为 string，而较老的 vLLM
            // 模板与个别网关只接受字符串形态（数组会被 400 拒绝）。含 image_url 或
            // 多块时仍用 parts 数组（多模态必须用数组）。
            const only = content.length === 1 ? content[0] : undefined
            if (only?.type === 'text') {
              messages.push({ role: 'user', content: only.text })
            } else {
              messages.push({ role: 'user', content: [...content] })
            }
            content.length = 0
          }
          for (const block of msg.content) {
            if (block.type === 'text') {
              content.push({ type: 'text', text: block.text })
            } else if (block.type === 'image') {
              // A2：仅该模型 imageInput 开启时转 image_url（per-model override 强制关生效，
              // 用例 13；仅顶层 user 消息；tool_result 内嵌图片由 toolResultToContent
              // 透传，见改造①）
              if (this.supports('image_input', req.model)) {
                const src = block.source
                if (src.type === 'url' && src.data) {
                  content.push({ type: 'image_url', image_url: { url: src.data } })
                } else if (src.type === 'base64' && src.data) {
                  content.push({
                    type: 'image_url',
                    image_url: {
                      url: `data:${src.media_type ?? 'image/png'};base64,${src.data}`,
                    },
                  })
                }
              }
              // 未开启 → 静默丢弃（回归现状）
            } else if (block.type === 'tool_result') {
              flushUser()
              // tool_result.content 是 ContentBlock[]，改造①后：imageInput 开启时输出
              // parts 数组（text + image_url）透传内嵌图片；否则维持纯文本（避免嵌套转义）。
              // OpenAI 无 is_error 字段，错误结果前缀标注便于模型理解（两种分支均保留）。
              messages.push({
                role: 'tool',
                tool_call_id: block.toolUseId,
                content: this.toolResultToContent(
                  block.content,
                  req.model,
                  block.isError,
                ) as unknown as OpenAI.Chat.ChatCompletionToolMessageParam['content'],
              })
            }
          }
          flushUser()
          break
        }
        case 'assistant': {
          const assistantMsg: OpenAI.Chat.ChatCompletionAssistantMessageParam = {
            role: 'assistant',
            content: '',
          }
          const toolCalls: OpenAI.Chat.ChatCompletionMessageToolCall[] = []
          // A1：assistantReasoningPassthrough=true 时聚合 thinking 块为该消息顶层
          // reasoning_content（DeepSeek V4 要求回传，不传则多轮对话异常）；
          // false（默认）丢弃（OpenAI Chat Completions 无 reasoning 会话字段，安全）。
          const passthrough =
            this.getModelConfig(req.model).assistantReasoningPassthrough ??
            this.config.assistantReasoningPassthrough
          let reasoningContent = ''
          for (const block of msg.content) {
            if (block.type === 'text') {
              assistantMsg.content = (assistantMsg.content || '') + block.text
            } else if (block.type === 'tool_use') {
              toolCalls.push({
                id: block.id,
                type: 'function',
                function: {
                  name: block.name,
                  arguments: JSON.stringify(block.input),
                },
              })
            } else if (block.type === 'thinking') {
              if (passthrough) reasoningContent += block.thinking
              // 否则丢弃（现状不变）
            }
          }
          if (toolCalls.length > 0) {
            assistantMsg.tool_calls = toolCalls
          }
          if (passthrough && reasoningContent.length > 0) {
            ;(assistantMsg as unknown as Record<string, unknown>).reasoning_content = reasoningContent
          }
          messages.push(assistantMsg)
          break
        }
        case 'system': {
          messages.push({ role: 'system', content: blockContentToString(msg.content) })
          break
        }
      }
    }

    return messages
  }

  private toOpenAITool(tool: import('./types').UnifiedTool): OpenAI.Chat.ChatCompletionTool {
    return {
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.inputSchema as Record<string, unknown>,
      },
    }
  }

  private toUnifiedEvents(
    chunk: OpenAI.Chat.Completions.ChatCompletionChunk,
    accumulators: Map<number, ToolCallAcc>,
    model = '',
    fallbackMessageId = '',
    closedToolCalls: Set<number> = new Set(),
    finishState: { emitted: boolean; stopReason?: string } = { emitted: false },
  ): UnifiedStreamEvent[] {
    const events: UnifiedStreamEvent[] = []
    const delta = chunk.choices?.[0]?.delta

    if (!delta) return events

    // message_start（每个 stream 仅发射一次：-1 键作为"已发射"标记，
    // 否则逐 chunk 重复发射会重置 ccrClient 流式累积器/usage）。
    // 缺 id/model 的非标准网关回退到请求级 id + 已知 model —— 否则永远发不出
    // message_start，claude.ts 的 partialMessage 为空，流结束时判定为
    // "Stream ended without receiving any events" 并整条请求转非流式重发。
    if (!accumulators.has(-1)) {
      const messageId = chunk.id || fallbackMessageId
      const messageModel = chunk.model || model
      accumulators.set(-1, { id: messageId, name: '', arguments: '' })
      events.push({ type: 'message_start', id: messageId, model: messageModel })
    }

    // A1：thinking delta（delta.reasoning_content，按 reasoningContentFields 探测；
    // 仅 thinkingMode 配置时解析，未配置不产出 thinking 事件）
    const reasoning = this.thinkingEnabled(model)
      ? this.extractReasoning(delta as unknown as Record<string, unknown>, model)
      : undefined
    if (reasoning) {
      events.push({ type: 'thinking', delta: reasoning, signature: '' })
    }

    // text delta
    if (delta.content) {
      events.push({ type: 'text', delta: delta.content })
    }

    // tool_use
    if (delta.tool_calls) {
      for (const tc of delta.tool_calls) {
        const index = tc.index
        if (!accumulators.has(index)) {
          accumulators.set(index, {
            id: tc.id || `call_${index}`,
            name: tc.function?.name || '',
            arguments: '',
          })
          events.push({
            type: 'tool_use_start',
            id: tc.id || `call_${index}`,
            name: tc.function?.name || '',
            input: {},
          })
        }
        const acc = accumulators.get(index)!
        if (tc.function?.arguments) {
          acc.arguments += tc.function.arguments
        }
        if (tc.function?.name) {
          acc.name = tc.function.name
        }
        // 注意：不在此处用 tc.id 覆盖 acc.id。首个 chunk 缺 id 时已用 `call_${index}`
        // 建立 content_block_start 与 unifiedToSdkStream 的 idToIndex 映射，若后续
        // chunk 再补真实 id，后续 delta/stop 会引用一个下游不认识的 id 而整条流报错
        // （'tool_use_delta 引用了未知 tool_use id'）。回传上游时 assistant 的
        // tool_calls[].id 与 tool_result 的 tool_call_id 均取自该稳定 id，语义自洽。
        // F2：空 arguments 不产出空 delta（unifiedToSdkStream 也会显式跳过空 arguments）
        if (tc.function?.arguments) {
          events.push({
            type: 'tool_use_delta',
            id: acc.id,
            delta: { arguments: tc.function.arguments },
          })
        }
      }
    }

    // message_delta + tool_use_stop
    // finish_reason 不可全信：部分兼容端点存在工具调用时仍返 'stop'。已有工具调用
    // 时统一归一化为 tool_use（同时作为发送 tool_use_stop 的判据），否则 agent 侧
    // 统计/展示拿到 end_turn；length 截断保持 max_tokens（参数 JSON 可能被截断）。
    const choice = chunk.choices?.[0]
    if (choice?.finish_reason) {
      const hasToolCalls = [...accumulators.keys()].some(k => k >= 0)
      const stopReason =
        choice.finish_reason === 'length'
          ? 'max_tokens'
          : hasToolCalls && (choice.finish_reason === 'stop' || choice.finish_reason === 'tool_calls')
            ? 'tool_use'
            : choice.finish_reason === 'stop'
              ? 'end_turn'
              : undefined
      // 兼容端点可能重复下发 finish chunk。工具块关闭与消息结束分别去重；
      // 这里只发一次 message_delta，避免下游重复统计同一轮 usage/成本。
      if (!finishState.emitted) {
        finishState.emitted = true
        finishState.stopReason = stopReason
        events.push({ type: 'message_delta', stopReason })
      }

      if (stopReason === 'tool_use') {
        for (const [index, acc] of accumulators) {
          // 跳过 -1 键（message_start 已发射标记，值不是 tool_use 累积器；
          // 不跳会产生 tool_use_stop(message_id) → unifiedToSdkStream 查不到 id 而抛错）
          if (index === -1) continue
          // finish_reason 重复下发（部分网关）时不得重复关闭同一块，
          // 否则下游会收到两个 content_block_stop → claude.ts 重复成消息
          if (closedToolCalls.has(index)) continue
          closedToolCalls.add(index)
          events.push({ type: 'tool_use_stop', id: acc.id })
        }
      }
    }

    return events
  }

  /**
   * 构造 OpenAI SDK 客户端。
   * maxRetries 显式 0：重试统一由项目 withRetry 负责（claude.ts 主循环传 maxRetries: 0），
   * 否则 SDK 默认 2 次内部重试会与项目层叠加，单次 withRetry 退避内可能包含多次上游请求。
   */
  private createClient(): OpenAI {
    const headers = parseCustomHeaders()
    return new OpenAI({
      baseURL: this.config.baseURL,
      apiKey: this.config.apiKey,
      maxRetries: 0,
      ...(this.config.fetch ? { fetch: this.config.fetch } : {}),
      ...(headers ? { defaultHeaders: headers } : {}),
    })
  }

  async *sendStream(request: AdapterRequest): AsyncIterable<UnifiedStreamEvent> {
    const openai = this.createClient()

    const body = this.buildRequestBody(request, true)
    const requestBody = {
      ...body,
      stream_options:
        this.config.includeUsage === false ? undefined : { include_usage: true }, // F7: usage 只在末尾 chunk 附带（旧 vLLM 等端点 400 时可关）
    }
    const requestId = observeRequest(requestBody)
    const stream = await openai.chat.completions.create(
      requestBody,
      // 透传 AbortSignal（signal 属于 RequestOptions，不是 body 字段）
      {
        ...(this.config.fetchOptions ?? {}),
        signal: request.signal,
      },
    )

    const accumulators = new Map<number, ToolCallAcc>()
    // 已关闭的工具块 index（finish_reason 重复下发时防重复 content_block_stop）
    const closedToolCalls = new Set<number>()
    const finishState: { emitted: boolean; stopReason?: string } = { emitted: false }
    // message_start 的回退 id：网关不下发 chunk.id 时保证事件仍可发出且稳定
    const fallbackMessageId = `chatcmpl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
    // OpenAI 流式 usage 只在最后一个 chunk 附带：部分端点与 finish_reason 同 chunk，
    // 严格 OpenAI 协议则是流末独立 chunk（choices: []，不产生任何事件）。
    // 独立暂存 usage 与最后 stopReason，流结束时若未随 message_delta 发出则补发。
    let lastUsage: Usage | undefined
    let lastStopReason: string | undefined

    for await (const chunk of stream) {
      if (chunk.usage) {
        // A4：usage 含缓存统计（prompt_cache_hit/miss_tokens → cacheRead/cacheCreation）
        lastUsage = this.mergeUsage(lastUsage, this.toUsage(chunk.usage, request.model, 'stream', requestId))
      }
      const events = this.toUnifiedEvents(
        chunk,
        accumulators,
        request.model,
        fallbackMessageId,
        closedToolCalls,
        finishState,
      )
      for (const event of events) {
        if (event.type === 'message_delta') {
          lastStopReason = event.stopReason
          // 结束 delta 延迟到流尾统一发出：后续 usage-only chunk 能合并进同一事件，
          // 且工具块会先收到 content_block_stop。
        } else {
          yield event
        }
      }
    }
    // 统一只发一个最终 message_delta：覆盖重复 finish chunk、finish 后 usage-only
    // chunk，以及无 finish_reason 但带 usage 的兼容端点。
    if (finishState.emitted || lastUsage) {
      yield {
        type: 'message_delta',
        stopReason: finishState.stopReason ?? lastStopReason,
        ...(lastUsage ? { usage: lastUsage } : {}),
      }
    }
  }

  async sendNonStreaming(request: AdapterRequest): Promise<UnifiedResponse> {
    const openai = this.createClient()

    const body = this.buildRequestBody(request, false)
    const requestId = observeRequest(body)
    const response = await openai.chat.completions.create(
      body,
      {
        ...(this.config.fetchOptions ?? {}),
        signal: request.signal,
      },
    )

    // choices 空数组是上游协议违约：显式抛带 status 的错误（shim 映射为 api_error），
    // 而不是留给 choice.message 解构抛 TypeError（无法分类、日志无上下文）。
    const choice = response.choices?.[0]
    if (!choice) {
      throw Object.assign(
        new Error(
          `OpenAI-compatible provider returned no choices (model=${request.model}, id=${response.id ?? 'unknown'})`,
        ),
        { status: 502 },
      )
    }
    const toolCalls = choice.message.tool_calls ?? []
    const content: ContentBlock[] = []
    // A1：非流式 thinking 块置于 text 之前（reasoning_content，按字段探测；
    // 仅 thinkingMode 配置时解析，空串不产块）
    const reasoning = this.thinkingEnabled(request.model)
      ? this.extractReasoning(
          choice.message as unknown as Record<string, unknown>,
          request.model,
        )
      : undefined
    if (reasoning) {
      content.push({ type: 'thinking', thinking: reasoning, signature: '' })
    }
    if (choice.message.content) {
      content.push({ type: 'text', text: choice.message.content })
    }
    // 非流式 tool_calls → tool_use content block（此前被静默丢弃，
    // 会导致非流式兑底请求的纯工具响应内容为空）
    for (const tc of toolCalls) {
      // ChatCompletionMessageToolCall 是联合类型（function/custom 变体），窄化到 function 变体
      if (tc.type !== 'function') continue
      const fn = tc.function
      let input: Record<string, unknown> = {}
      try {
        input = fn.arguments
          ? (JSON.parse(fn.arguments) as Record<string, unknown>)
          : {}
      } catch {
        // 与流式路径对齐：流式的 partial_json 解析失败由 normalizeContentFromAPI
        // 回退为 {}（并打 tengu_tool_input_json_parse_fail）。此前非流式回退为
        // { raw: ... } 会让模型拿到形状错误的参数（校验能通过，字段全不对）。
        logForDebugging(
          `openai-adapter: tool_use 参数 JSON 解析失败（model=${request.model}, tool=${fn.name}, len=${fn.arguments?.length ?? 0}）: ${(fn.arguments ?? '').slice(0, 200)}`,
          { level: 'warn' },
        )
        input = {}
      }
      content.push({ type: 'tool_use', id: tc.id, name: fn.name, input })
    }
    return {
      id: response.id,
      model: response.model,
      stopReason:
        toolCalls.length > 0
          ? 'tool_use'
          : choice.finish_reason === 'stop'
            ? 'end_turn'
            : choice.finish_reason === 'length'
              ? 'max_tokens'
              : null,
      usage: this.toUsage(response.usage ?? undefined, request.model, 'non-stream', requestId),
      message: {
        role: 'assistant',
        content,
      },
    }
  }

  getDefaultCapabilities(model?: string): { contextWindow: number; maxOutputTokens: number } {
    // A1-A4 per-model：models.<id>.contextWindow/maxOutputTokens 覆盖 provider 级
    // （getContextWindowForModel / getModelMaxOutputTokens 调用时携带请求模型）
    const cfg = model ? this.getModelConfig(model) : {}
    return {
      contextWindow: cfg.contextWindow ?? this.config.contextWindow ?? 128000,
      maxOutputTokens: cfg.maxOutputTokens ?? this.config.maxOutputTokens ?? 4096,
    }
  }

  /**
   * 显式配置的 maxOutputTokens（provider 级 adapterConfig / per-model models.<id>）。
   * 未配置返回 undefined —— context.ts 用它区分"用户显式配置"与"默认值"：
   * 显式配置优先覆盖（含 DeepSeek/Mimo/GLM 的 provider 硬编码分支），未配置保留硬编码默认。
   */
  getConfiguredMaxOutputTokens(model?: string): number | undefined {
    const cfg = model ? this.getModelConfig(model) : {}
    return cfg.maxOutputTokens ?? this.config.maxOutputTokens
  }
}
