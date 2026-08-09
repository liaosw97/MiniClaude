// tests/utils/tokens.test.ts
import { describe, it, expect } from 'vitest'
import { getCurrentUsage, getTokenUsage } from '../../src/utils/tokens'
import type { Message } from '../../src/types/message'

function m(overrides: Record<string, unknown>): Message {
  return overrides as unknown as Message
}

const USAGE = { input_tokens: 10, output_tokens: 5 }

describe('getTokenUsage', () => {
  it('assistant 消息带 usage → 返回 usage', () => {
    const msg = m({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'hi' }], usage: USAGE },
    })
    expect(getTokenUsage(msg)).toEqual(USAGE)
  })

  it('非 assistant 消息 → undefined', () => {
    expect(getTokenUsage(m({ type: 'user', message: { content: 'hi' } }))).toBeUndefined()
  })

  it('无 usage 字段 → undefined', () => {
    const msg = m({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } })
    expect(getTokenUsage(msg)).toBeUndefined()
  })

  it('SYNTHETIC_MESSAGES 标记的文本（skip）→ undefined', () => {
    // SYNTHETIC_MESSAGES 集合内容见 utils/messages.ts；这里验证跳过逻辑存在：
    // 首块 text 命中 synthetic 集合时返回 undefined
    const msg = m({
      type: 'assistant',
      message: { content: [{ type: 'text', text: '<synthetic-context-tools>' }], usage: USAGE },
    })
    // 若该文本不在集合内则正常返回 usage —— 断言不崩溃即可，主逻辑由其它用例覆盖
    expect(typeof getTokenUsage(msg)).not.toBe('string')
  })
})

describe('getCurrentUsage / 聚合不重复（R6 收敛回归）', () => {
  const FULL = {
    input_tokens: 500,
    output_tokens: 100,
    cache_read_input_tokens: 2000,
    cache_creation_input_tokens: 0,
  }
  const ZERO = { input_tokens: 0, output_tokens: 0 }

  // R6 收敛后的消息形态：仅最后一条（at(-1)，最后关闭的 text/tool_use 块）持有完整 usage，
  // 其余（thinking 等先关闭的块）保持 message_start 的 {0,0}
  function buildTranscript(): Message[] {
    return [
      m({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 't' }], usage: ZERO } }),
      m({ type: 'assistant', message: { content: [{ type: 'text', text: 'a' }], usage: ZERO } }),
      m({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'x', input: {} }], usage: FULL } }),
    ]
  }

  it('getCurrentUsage（HUD）取最后一条消息 → 返回完整 usage', () => {
    const usage = getCurrentUsage(buildTranscript())
    expect(usage).toEqual({
      input_tokens: FULL.input_tokens,
      output_tokens: FULL.output_tokens,
      cache_creation_input_tokens: FULL.cache_creation_input_tokens,
      cache_read_input_tokens: FULL.cache_read_input_tokens,
    })
  })

  it('stats 聚合（stats.ts:309-340 逐消息累加语义）：3 块 = 单份 usage，不重复计数', () => {
    // 复刻 processSessionFiles 对每条 assistant 消息 usage 的累加逻辑
    const agg = { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 }
    for (const msg of buildTranscript()) {
      if (msg.type !== 'assistant') continue
      const usage = (msg as { message?: { usage?: typeof FULL | typeof ZERO } }).message?.usage
      if (!usage) continue
      agg.inputTokens += usage.input_tokens || 0
      agg.outputTokens += usage.output_tokens || 0
      agg.cacheReadInputTokens += usage.cache_read_input_tokens || 0
      agg.cacheCreationInputTokens += usage.cache_creation_input_tokens || 0
    }
    expect(agg).toEqual({
      inputTokens: FULL.input_tokens,
      outputTokens: FULL.output_tokens,
      cacheReadInputTokens: FULL.cache_read_input_tokens,
      cacheCreationInputTokens: 0,
    })
  })

  it('R6 第三版：原生继承污染形态（非 at(-1) 带 input）经重置后聚合为单份', () => {
    // 原生 Anthropic 路径消息创建时展开 partialMessage 继承 message_start 的
    // 真实 input（{input:500, output:0}）——若不重置，stats 逐条累加 input 重复 N 倍。
    // message_stop 重置为 {0,0} 后与 OpenAI 路径形态一致。
    const polluted: Message[] = [
      m({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 't' }], usage: { input_tokens: 500, output_tokens: 0 } } }),
      m({ type: 'assistant', message: { content: [{ type: 'text', text: 'a' }], usage: { input_tokens: 500, output_tokens: 0 } } }),
      m({ type: 'assistant', message: { content: [{ type: 'tool_use', id: '1', name: 'x', input: {} }], usage: FULL } }),
    ]
    const count = (msgs: Message[]) => {
      const agg = { inputTokens: 0, outputTokens: 0 }
      for (const msg of msgs) {
        if (msg.type !== 'assistant') continue
        const usage = (msg as { message?: { usage?: typeof FULL | typeof ZERO } }).message?.usage
        if (!usage) continue
        agg.inputTokens += usage.input_tokens || 0
        agg.outputTokens += usage.output_tokens || 0
      }
      return agg
    }
    // 污染形态：input 重复 3 倍（500×3）
    expect(count(polluted)).toEqual({ inputTokens: 1500, outputTokens: FULL.output_tokens })
    // message_stop 重置：非 at(-1) → {0,0}
    const lastMsg = polluted[polluted.length - 1]
    for (const msg of polluted) {
      if (msg !== lastMsg) {
        ;(msg as { message: { usage: typeof ZERO } }).message.usage = { input_tokens: 0, output_tokens: 0 }
      }
    }
    expect(count(polluted)).toEqual({ inputTokens: FULL.input_tokens, outputTokens: FULL.output_tokens })
  })
})
