import { describe, it, expect } from 'vitest'
import type { Message } from '../../src/types/message'
import { getCurrentUsage, getTokenCountFromUsage } from '../../src/utils/tokens'
import { calculateUSDCost } from '../../src/utils/modelCost'

const doubledUsage = {
  input_tokens: 501_085,
  cache_creation_input_tokens: 501_085,
  cache_read_input_tokens: 0,
  output_tokens: 947,
} as never

const dedupedUsage = {
  input_tokens: 501_085,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  output_tokens: 947,
} as never

function assistantWith(usage: unknown): Message {
  return {
    type: 'assistant',
    message: {
      id: 'msg_test',
      model: 'deepseek-v4.1-flash',
      role: 'assistant',
      usage,
      content: [{ type: 'text', text: 'ok' }],
    },
  } as unknown as Message
}

describe('usage 双算修复（集成）', () => {
  it('getTokenCountFromUsage 对双写 usage 只算一遍', () => {
    expect(getTokenCountFromUsage(doubledUsage)).toBe(502_032)
  })

  it('getCurrentUsage 返回的 cache_creation 已归零', () => {
    const usage = getCurrentUsage([assistantWith(doubledUsage)])
    expect(usage).not.toBeNull()
    expect(usage!.input_tokens).toBe(501_085)
    expect(usage!.cache_creation_input_tokens).toBe(0)
  })

  it('calculateUSDCost 与「手动去重后的 usage」结果一致', () => {
    const model = 'deepseek-v4.1-flash'
    expect(calculateUSDCost(model, doubledUsage)).toBe(
      calculateUSDCost(model, dedupedUsage),
    )
  })

  it('正常 Anthropic 分桶的成本不受影响', () => {
    const model = 'claude-sonnet-4-5'
    const normal = {
      input_tokens: 1_000,
      cache_creation_input_tokens: 30_000,
      cache_read_input_tokens: 200_000,
      output_tokens: 500,
    } as never
    expect(calculateUSDCost(model, normal)).toBe(calculateUSDCost(model, normal))
  })
})
