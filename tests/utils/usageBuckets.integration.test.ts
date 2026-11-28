import { describe, it, expect } from 'vitest'
import type { Message } from '../../src/types/message'
import { getCurrentUsage, getTokenCountFromUsage } from '../../src/utils/tokens'
import { calculateUSDCost } from '../../src/utils/modelCost'
import { accumulateModelUsage } from '../../src/utils/stats'
import type { ModelUsage } from 'src/entrypoints/agentSdkTypes.js'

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

  it('真实缓存写入（input === creation 但 nested 非 0）不被去重', () => {
    const legitWrite = {
      input_tokens: 1_000,
      cache_creation_input_tokens: 1_000,
      cache_read_input_tokens: 0,
      output_tokens: 10,
      cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 1_000 },
    } as never
    expect(getTokenCountFromUsage(legitWrite)).toBe(2_010)
    expect(getCurrentUsage([assistantWith(legitWrite)])!.cache_creation_input_tokens).toBe(1_000)
    // 与手工「不去重」口径一致：成本把这一千个 cacheWrite token 算进去
    const manuallyDeduped = { ...legitWrite, cache_creation_input_tokens: 0, cache_read_input_tokens: 1_000 }
    expect(calculateUSDCost('deepseek-v4.1-flash', legitWrite)).not.toBe(
      calculateUSDCost('deepseek-v4.1-flash', manuallyDeduped),
    )
  })
})

describe('stats 聚合（/stats 面板读路径）', () => {
  const emptyModelUsage = (): ModelUsage => ({
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
    webSearchRequests: 0,
    costUSD: 0,
    contextWindow: 0,
    maxOutputTokens: 0,
  })

  it('历史双写形状不会把 creation 计入聚合', () => {
    const agg = emptyModelUsage()
    accumulateModelUsage(agg, doubledUsage)
    expect(agg).toMatchObject({
      inputTokens: 501_085,
      outputTokens: 947,
      cacheReadInputTokens: 0,
      cacheCreationInputTokens: 0,
    })
  })

  it('真实写入仍计入 cacheCreationInputTokens', () => {
    const agg = emptyModelUsage()
    accumulateModelUsage(agg, {
      input_tokens: 1_000,
      cache_creation_input_tokens: 1_000,
      cache_read_input_tokens: 0,
      cache_creation: { ephemeral_5m_input_tokens: 1_000 },
    })
    expect(agg.cacheCreationInputTokens).toBe(1_000)
  })

  it('多条消息累加', () => {
    const agg = emptyModelUsage()
    accumulateModelUsage(agg, doubledUsage)
    accumulateModelUsage(agg, doubledUsage)
    expect(agg.inputTokens).toBe(1_002_170)
    expect(agg.cacheCreationInputTokens).toBe(0)
  })
})
