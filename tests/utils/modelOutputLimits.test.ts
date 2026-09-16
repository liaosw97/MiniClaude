import { describe, it, expect } from 'vitest'
import {
  getProviderMaxOutputTokens,
  clampMaxOutputTokens,
} from '../../src/utils/model/modelOutputLimits'

/**
 * 回归测试：供应商输出上限必须 per-provider。
 *
 * 背景：2026-09-04 日志中 zai 网关报
 * `The max_tokens parameter is illegal.：限制数值范围[1,131072]`（GLM）。
 * 修复时若把 131072 当成全局上限，会误伤 deepseek 的合法 384000
 * （tests/utils/context.test.ts:308 已锁定该契约）。
 */
describe('getProviderMaxOutputTokens', () => {
  it('GLM → 131072（日志中的网关实测值）', () => {
    expect(getProviderMaxOutputTokens('zai/glm-5.3-flash')).toBe(131_072)
    expect(getProviderMaxOutputTokens('glm-4')).toBe(131_072)
  })

  it('deepseek → 384000（不得被 GLM 的值收窄）', () => {
    expect(getProviderMaxOutputTokens('deepseek-v4-flash')).toBe(384_000)
    expect(getProviderMaxOutputTokens('deepseek-chat')).toBe(384_000)
  })

  it('mimo → 128000', () => {
    expect(getProviderMaxOutputTokens('mimo-7b')).toBe(128_000)
  })

  it('未识别供应商 → undefined（不做策略性夹取）', () => {
    expect(getProviderMaxOutputTokens('claude-sonnet-4-6')).toBeUndefined()
    expect(getProviderMaxOutputTokens('qwen-max')).toBeUndefined()
    expect(getProviderMaxOutputTokens(undefined)).toBeUndefined()
  })
})

describe('clampMaxOutputTokens', () => {
  it('超过 GLM 上限 → 夹到 131072', () => {
    expect(clampMaxOutputTokens(200_000, 128_000, 'glm-5.3-flash')).toBe(131_072)
  })

  it('GLM 合法值原样保留', () => {
    expect(clampMaxOutputTokens(64_000, 128_000, 'glm-5.3-flash')).toBe(64_000)
  })

  it('deepseek 的 384000 不被误夹', () => {
    expect(clampMaxOutputTokens(384_000, 128_000, 'deepseek-v4-flash')).toBe(384_000)
  })

  it('deepseek 超过自身上限才夹取', () => {
    expect(clampMaxOutputTokens(500_000, 128_000, 'deepseek-chat')).toBe(384_000)
  })

  it('未识别供应商 → 仅保证为正整数', () => {
    expect(clampMaxOutputTokens(999_999, 1, 'qwen-max')).toBe(999_999)
    expect(clampMaxOutputTokens(1000.7, 1, 'qwen-max')).toBe(1000)
  })

  it('非法值 → 回退 fallback', () => {
    expect(clampMaxOutputTokens(0, 4096, 'glm-5')).toBe(4096)
    expect(clampMaxOutputTokens(-5, 4096, 'glm-5')).toBe(4096)
    expect(clampMaxOutputTokens(NaN, 4096, 'glm-5')).toBe(4096)
    expect(clampMaxOutputTokens(Infinity, 4096, 'glm-5')).toBe(4096)
  })
})
