import { describe, it, expect, vi } from 'vitest'
import { OpenAICompatibleAdapter } from 'src/services/api/protocol/openai-adapter'
import type { AdapterRequest } from 'src/services/api/protocol/types'
import { unifiedToSdkStream } from 'src/services/api/protocol/openai-to-sdk'

function createAdapter(overrides: Record<string, unknown> = {}) {
  return new OpenAICompatibleAdapter({
    baseURL: 'https://api.deepseek.com',
    apiKey: 'test-key',
    modelMapping: { 'claude-sonnet-4-20250514': 'deepseek-chat' },
    ...overrides,
  })
}

function baseRequest(overrides: Partial<AdapterRequest> = {}): AdapterRequest {
  return {
    model: 'claude-sonnet-4-20250514',
    messages: [],
    system: [],
    tools: [],
    maxTokens: 1000,
    stream: true,
    ...overrides,
  }
}

describe('wire model 上限夹取（#14）', () => {
  it('modelMapping 后按最终 wire model 的供应商上限夹取 max_tokens', () => {
    const adapter = createAdapter({
      modelMapping: { 'claude-sonnet-4-20250514': 'glm-5.3-flash' },
    })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ maxTokens: 500000 }),
      true,
    )
    expect(body.model).toBe('glm-5.3-flash')
    expect(body.max_tokens).toBe(131072)
  })
})


describe('A1 supports 门控（用例 1）', () => {
  it('默认：thinking/adaptive_thinking/image_input 均 false', () => {
    const adapter = createAdapter()
    expect(adapter.supports('thinking')).toBe(false)
    expect(adapter.supports('adaptive_thinking')).toBe(false)
    expect(adapter.supports('image_input')).toBe(false)
    // 既有默认能力不受影响
    expect(adapter.supports('streaming')).toBe(true)
    expect(adapter.supports('structured_output')).toBe(true)
  })

  it("thinkingMode:'reasoning_effort'/'auto' → thinking/adaptive_thinking true", () => {
    for (const mode of ['reasoning_effort', 'auto'] as const) {
      const adapter = createAdapter({ thinkingMode: mode })
      expect(adapter.supports('thinking')).toBe(true)
      expect(adapter.supports('adaptive_thinking')).toBe(true)
    }
  })

  it('modelCapabilityOverrides 强制关（false）仍生效，且优先级最高', () => {
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      modelCapabilityOverrides: { '*': { thinking: false } },
    })
    expect(adapter.supports('thinking')).toBe(false)
    const perModel = createAdapter({
      thinkingMode: 'reasoning_effort',
      modelCapabilityOverrides: { 'claude-sonnet-4-20250514': { thinking: false } },
    })
    expect(perModel.supports('thinking', 'claude-sonnet-4-20250514')).toBe(false)
    expect(perModel.supports('thinking', 'other-model')).toBe(true)
  })

  it('override 配 true 但不配 thinkingMode → 仍 false（开启唯一入口为 thinkingMode）', () => {
    const adapter = createAdapter({
      modelCapabilityOverrides: { '*': { thinking: true } },
    })
    expect(adapter.supports('thinking')).toBe(false)
    const image = createAdapter({
      modelCapabilityOverrides: { '*': { image_input: true } },
    })
    expect(image.supports('image_input')).toBe(false)
  })

  it('image_input 开启唯一入口为 imageInput', () => {
    const adapter = createAdapter({ imageInput: true })
    expect(adapter.supports('image_input')).toBe(true)
  })
})

describe('A1 请求体（用例 2）', () => {
  it("effort='high' → reasoning_effort:'high'（#7：默认恒等映射，不再四档下移）", () => {
    const adapter = createAdapter({ thinkingMode: 'reasoning_effort' })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 }, effort: 'high', temperature: 0.7 }),
      true,
    )
    expect(body.reasoning_effort).toBe('high')
    // 思考开启时省略 temperature（双保险）
    expect(body.temperature).toBeUndefined()
  })

  it('默认映射：low→low / medium→medium / max→high（max 收敛，不发 xhigh/max）', () => {
    const adapter = createAdapter({ thinkingMode: 'reasoning_effort' })
    const cases: Array<[string, string]> = [
      ['low', 'low'],
      ['medium', 'medium'],
      ['high', 'high'],
      ['max', 'high'],
    ]
    for (const [effort, expected] of cases) {
      const body = (adapter as any).buildRequestBody(
        baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 }, effort }),
        true,
      )
      expect(body.reasoning_effort).toBe(expected)
    }
  })

  it('无 effort + defaultReasoningEffort → 直接下发该 OpenAI 等级（不过映射）', () => {
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      defaultReasoningEffort: 'high',
    })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 } }),
      true,
    )
    expect(body.reasoning_effort).toBe('high')
  })

  it('无 effort 无 default → medium（OpenAI 官方默认）', () => {
    const adapter = createAdapter({ thinkingMode: 'reasoning_effort' })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'adaptive' } }),
      true,
    )
    expect(body.reasoning_effort).toBe('medium')
  })

  it('request.thinking 缺失（/think off 等关闭路径）→ 不发 reasoning_effort', () => {
    const adapter = createAdapter({ thinkingMode: 'reasoning_effort' })
    const body = (adapter as any).buildRequestBody(baseRequest({ temperature: 0.5 }), true)
    expect(body.reasoning_effort).toBeUndefined()
    // 未开启思考 → temperature 正常透传
    expect(body.temperature).toBe(0.5)
  })

  it("thinkingMode:'auto'（兜底）→ 无 reasoning 参数但请求体正常", () => {
    const adapter = createAdapter({ thinkingMode: 'auto' })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 }, effort: 'high', temperature: 0.5 }),
      true,
    )
    expect(body.reasoning_effort).toBeUndefined()
    // auto 模式不额外省略 temperature（claude.ts 已省略；DeepSeek 接受 temperature）
    expect(body.temperature).toBe(0.5)
  })

  it('reasoningEffortMap 自定义映射生效', () => {
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      reasoningEffortMap: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
    })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 }, effort: 'high' }),
      true,
    )
    expect(body.reasoning_effort).toBe('high')
  })
})

describe('A1 maxTokensParam（用例 3）', () => {
  it("'max_completion_tokens' → body 无 max_tokens、有 max_completion_tokens", () => {
    const adapter = createAdapter({ maxTokensParam: 'max_completion_tokens' })
    const body = (adapter as any).buildRequestBody(baseRequest({ maxTokens: 4096 }), true)
    expect(body.max_completion_tokens).toBe(4096)
    expect(body.max_tokens).toBeUndefined()
  })

  it("默认 'max_tokens'（回归现状）", () => {
    const adapter = createAdapter()
    const body = (adapter as any).buildRequestBody(baseRequest({ maxTokens: 4096 }), true)
    expect(body.max_tokens).toBe(4096)
    expect(body.max_completion_tokens).toBeUndefined()
  })
})

describe('A1 响应解析（用例 4-5）', () => {
  it('流式 delta.reasoning_content → thinking 事件；未配置 → 不产出', () => {
    const adapter = createAdapter({ thinkingMode: 'reasoning_effort' })
    const chunk = {
      id: 'chatcmpl-1',
      model: 'deepseek-chat',
      choices: [{ index: 0, delta: { content: 'hi', reasoning_content: 'thinking...' } }],
    } as never
    const events = (adapter as any).toUnifiedEvents(chunk, new Map(), 'claude-sonnet-4-20250514')
    expect(events).toContainEqual({ type: 'thinking', delta: 'thinking...', signature: '' })

    const disabled = createAdapter()
    const events2 = (disabled as any).toUnifiedEvents(chunk, new Map(), 'claude-sonnet-4-20250514')
    expect(events2.some((e: { type: string }) => e.type === 'thinking')).toBe(false)
  })

  it('非流式 message.reasoning_content → thinking 块在 text 之前；空串不产块', async () => {
    const mockResponse = {
      id: 'chatcmpl-1',
      model: 'deepseek-chat',
      choices: [
        {
          index: 0,
          message: { role: 'assistant', content: 'Answer', reasoning_content: 'thinking...' },
          finish_reason: 'stop',
        },
      ],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    }
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      fetch: (async () =>
        new Response(JSON.stringify(mockResponse), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch,
    })
    const resp = await adapter.sendNonStreaming(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 }, stream: false }),
    )
    expect(resp.message.content[0]).toMatchObject({ type: 'thinking', thinking: 'thinking...' })
    expect(resp.message.content[1]).toMatchObject({ type: 'text', text: 'Answer' })

    // 空串 reasoning_content 不产块
    const emptyAdapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      fetch: (async () =>
        new Response(
          JSON.stringify({
            id: 'x',
            model: 'm',
            choices: [
              { index: 0, message: { role: 'assistant', content: 'Answer', reasoning_content: '' }, finish_reason: 'stop' },
            ],
            usage: { prompt_tokens: 1, completion_tokens: 1 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )) as typeof fetch,
    })
    const resp2 = await emptyAdapter.sendNonStreaming(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 }, stream: false }),
    )
    expect(resp2.message.content).toHaveLength(1)
    expect(resp2.message.content[0]).toMatchObject({ type: 'text' })
  })
})

describe('A1 per-model 覆盖（用例 8）', () => {
  it('models.<id>.defaultReasoningEffort/reasoningEffortMap 在 buildRequestBody 按 request.model 生效', () => {
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      modelConfigs: {
        'claude-sonnet-4-20250514': {
          reasoningEffortMap: { low: 'low', medium: 'medium', high: 'high', max: 'max' },
        },
      },
    })
    // 该模型：medium → medium
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 } }),
      true,
    )
    expect(body.reasoning_effort).toBe('medium')
    // 其他模型：回落 provider 级默认（无 effort → defaultReasoningEffort 'medium' 直接下发）
    const other = (adapter as any).buildRequestBody(
      baseRequest({ model: 'other-model', thinking: { type: 'enabled', budgetTokens: 2048 } }),
      true,
    )
    expect(other.reasoning_effort).toBe('medium')
  })

  it('纯 wire 覆盖：models.<id>.maxTokensParam 覆盖 provider 级', () => {
    const adapter = createAdapter({
      maxTokensParam: 'max_tokens',
      modelConfigs: { 'claude-sonnet-4-20250514': { maxTokensParam: 'max_completion_tokens' } },
    })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ maxTokens: 2048 }),
      true,
    )
    expect(body.max_completion_tokens).toBe(2048)
    expect(body.max_tokens).toBeUndefined()
  })

  it('三层优先级：provider thinkingMode + "*" override false → supports false（wire 同步不发）', () => {
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      modelCapabilityOverrides: { '*': { thinking: false } },
    })
    expect(adapter.supports('thinking')).toBe(false)
    // supports false → claude.ts 不发 body.thinking → buildRequestBody 无 reasoning_effort
    const body = (adapter as any).buildRequestBody(baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 } }), true)
    expect(body.reasoning_effort).toBeUndefined()
  })

  it('无效字段容错：models.<id> 误写 thinkingMode → registry 收窄丢弃（适配器不感知）', () => {
    // 适配器层面模拟 registry 收窄后的结果：modelConfigs 中无 thinkingMode 字段
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      modelConfigs: { 'claude-sonnet-4-20250514': { defaultReasoningEffort: 'high' } },
    })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 } }),
      true,
    )
    // 收窄后仅 wire 字段生效，不影响请求体构造（defaultReasoningEffort 直接下发）
    expect(body.reasoning_effort).toBe('high')
  })

  it('per-model contextWindow/maxOutputTokens：models.<id> 覆盖 provider 级（getDefaultCapabilities(model)）', () => {
    const adapter = createAdapter({
      contextWindow: 64000,
      maxOutputTokens: 8192,
      modelConfigs: {
        'deepseek-v4-flash': { contextWindow: 1000000, maxOutputTokens: 384000 },
      },
    })
    // 该模型：per-model 覆盖
    expect(adapter.getDefaultCapabilities('deepseek-v4-flash')).toEqual({
      contextWindow: 1000000,
      maxOutputTokens: 384000,
    })
    // 其他模型：回落 provider 级
    expect(adapter.getDefaultCapabilities('other-model')).toEqual({
      contextWindow: 64000,
      maxOutputTokens: 8192,
    })
    // 无参：回落 provider 级（兼容旧调用）
    expect(adapter.getDefaultCapabilities()).toEqual({
      contextWindow: 64000,
      maxOutputTokens: 8192,
    })
  })
})

describe('A1 null 降级（用例 9）', () => {
  it('reasoningEffortMap 值 null（等级不支持）→ effort=low 实际发最近较低已支持等级', () => {
    // DeepSeek V4 场景：low → null（不支持 minimal 档），effort=low 应发 high 映射
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      reasoningEffortMap: { low: null, medium: 'high', high: 'high', max: 'max' },
    })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 }, effort: 'low' }),
      true,
    )
    expect(body.reasoning_effort).toBe('high')
  })

  it('effort 存在但全表 null → 不发 reasoning_effort（不报错）', () => {
    const adapter = createAdapter({
      thinkingMode: 'reasoning_effort',
      reasoningEffortMap: { low: null, medium: null, high: null, max: null },
    })
    const body = (adapter as any).buildRequestBody(
      baseRequest({ thinking: { type: 'enabled', budgetTokens: 2048 }, effort: 'high' }),
      true,
    )
    expect(body.reasoning_effort).toBeUndefined()
  })
})

describe('A1 assistantReasoningPassthrough（用例 10）', () => {
  it('true → assistant thinking 块聚合为该消息 reasoning_content', () => {
    const adapter = createAdapter({ assistantReasoningPassthrough: true })
    const messages = (adapter as any).toOpenAIMessages(
      baseRequest({
        messages: [
          {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Answer' },
              { type: 'thinking', thinking: 'thinking...', signature: 'sig' },
              { type: 'thinking', thinking: ' more', signature: 'sig2' },
            ],
          },
        ],
      }),
    )
    const assistantMsg = messages.find((m: { role: string }) => m.role === 'assistant')
    expect(assistantMsg.reasoning_content).toBe('thinking... more')
    expect(assistantMsg.content).toBe('Answer')
  })

  it('false（默认）→ 丢弃（回归现状）', () => {
    const adapter = createAdapter()
    const messages = (adapter as any).toOpenAIMessages(
      baseRequest({
        messages: [
          {
            role: 'assistant',
            content: [
              { type: 'text', text: 'Answer' },
              { type: 'thinking', thinking: 'thinking...', signature: 'sig' },
            ],
          },
        ],
      }),
    )
    const assistantMsg = messages.find((m: { role: string }) => m.role === 'assistant')
    expect(assistantMsg.reasoning_content).toBeUndefined()
    expect(assistantMsg.content).toBe('Answer')
  })
})

describe('A1 unifiedToSdkStream thinking 块时序（用例 7）', () => {
  async function collect(events: AsyncIterable<unknown>) {
    const out: string[] = []
    for await (const e of events as AsyncIterable<{ type: string; index?: number; delta?: { type: string } }>) {
      if (e.type === 'content_block_start') {
        out.push(`start:${e.index}:${(e as { content_block: { type: string } }).content_block.type}`)
      } else if (e.type === 'content_block_delta') {
        out.push(`delta:${e.index}:${e.delta?.type}`)
      } else if (e.type === 'content_block_stop') {
        out.push(`stop:${e.index}`)
      }
    }
    return out
  }

  it('thinking 块 stop 先于 text 块 stop（消息顺序）', async () => {
    async function* source() {
      yield { type: 'message_start', id: 'm1', model: 'deepseek-chat' }
      yield { type: 'thinking', delta: '思考', signature: '' }
      yield { type: 'thinking', delta: '中', signature: '' }
      yield { type: 'text', delta: '答案' }
      yield { type: 'message_delta', stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } }
    }
    const out = await collect(unifiedToSdkStream(source()))
    // start:0:thinking → delta:0 → stop:0 → start:1:text → delta:1 → stop:1
    expect(out).toEqual([
      'start:0:thinking',
      'delta:0:thinking_delta',
      'delta:0:thinking_delta',
      'stop:0',
      'start:1:text',
      'delta:1:text_delta',
      'stop:1',
    ])
  })

  it('thinking 后跟 tool_use：thinking stop 先于 tool_use stop', async () => {
    async function* source() {
      yield { type: 'message_start', id: 'm1', model: 'deepseek-chat' }
      yield { type: 'thinking', delta: '思考', signature: '' }
      yield { type: 'tool_use_start', id: 'call_1', name: 'search', input: {} }
      yield { type: 'tool_use_delta', id: 'call_1', delta: { arguments: '{}' } }
      yield { type: 'tool_use_stop', id: 'call_1' }
      yield { type: 'message_delta', stopReason: 'tool_use' }
    }
    const out = await collect(unifiedToSdkStream(source()))
    expect(out.indexOf('stop:0')).toBeLessThan(out.indexOf('start:1:tool_use'))
    expect(out).toContain('start:1:tool_use')
  })

  it('纯 thinking 流（无后续事件）：G1 兜底关闭 thinking 块', async () => {
    async function* source() {
      yield { type: 'message_start', id: 'm1', model: 'deepseek-chat' }
      yield { type: 'thinking', delta: '思考', signature: '' }
    }
    const out = await collect(unifiedToSdkStream(source()))
    expect(out).toContain('start:0:thinking')
    expect(out).toContain('stop:0')
  })

  it('G1 补发：text 块 content_block_stop 位于 message_delta 之后（R6 前提）', async () => {
    async function* source() {
      yield { type: 'message_start', id: 'm1', model: 'deepseek-chat' }
      yield { type: 'thinking', delta: '思考', signature: '' }
      yield { type: 'text', delta: '答案' }
      // OpenAI 流：finish_reason chunk 产生 message_delta（带 usage），此后流结束
      yield { type: 'message_delta', stopReason: 'end_turn', usage: { inputTokens: 500, outputTokens: 100 } }
    }
    const events: Array<{ type: string; usage?: unknown }> = []
    for await (const e of unifiedToSdkStream(source()) as AsyncIterable<any>) {
      events.push({ type: e.type, usage: e.usage })
    }
    const types = events.map(e => e.type)
    const deltaIdx = types.lastIndexOf('message_delta')
    const stops = types
      .map((t, i) => ({ t, i }))
      .filter(x => x.t === 'content_block_stop')
    expect(stops.length).toBe(2)
    // thinking stop（A1 提前关闭）在 message_delta 前——该消息能收到 message_delta 写回
    expect(stops[0].i).toBeLessThan(deltaIdx)
    // text stop 由 G1 在流耗尽时补发，位于 message_delta 之后——
    // claude.ts message_delta 分支的 newMessages.at(-1) 写回不到它 → R6 在
    // message_stop 写回全部消息
    expect(stops[1].i).toBeGreaterThan(deltaIdx)
    // R2：message_delta 携带真实 usage（不丢失、不兑底）
    expect(events[deltaIdx].usage).toEqual({ input_tokens: 500, output_tokens: 100 })
  })

  it('message_delta 无 usage：省略 usage 字段（R2 回归）', async () => {
    async function* source() {
      yield { type: 'message_start', id: 'm1', model: 'deepseek-chat' }
      yield { type: 'text', delta: '答案' }
      // 端点未返回 usage（旧 vLLM / include_usage 关闭）
      yield { type: 'message_delta', stopReason: 'end_turn' }
    }
    const events: Array<{ type: string; usage?: unknown }> = []
    for await (const e of unifiedToSdkStream(source()) as AsyncIterable<any>) {
      events.push(e)
    }
    const delta = events.find(e => e.type === 'message_delta')
    expect(delta).toBeTruthy()
    expect(delta).not.toHaveProperty('usage')
  })

  it('message_delta 补 cache 字段（A4 预验证）', async () => {
    async function* source() {
      yield { type: 'message_start', id: 'm1', model: 'deepseek-chat' }
      yield {
        type: 'message_delta',
        stopReason: 'end_turn',
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 3, cacheCreationTokens: 2 },
      }
    }
    const events: Array<Record<string, unknown>> = []
    for await (const e of unifiedToSdkStream(source())) {
      events.push(e as unknown as Record<string, unknown>)
    }
    const delta = events.find(e => e.type === 'message_delta') as {
      usage?: { cache_read_input_tokens?: number; cache_creation_input_tokens?: number }
    }
    expect(delta.usage?.cache_read_input_tokens).toBe(3)
    expect(delta.usage?.cache_creation_input_tokens).toBe(2)
  })
})
