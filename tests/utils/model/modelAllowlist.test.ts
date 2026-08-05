import { describe, expect, it, vi, beforeEach } from 'vitest'

// 隔离 settings 依赖：mock getSettings_DEPRECATED 返回受控的 availableModels
vi.mock('src/utils/settings/settings', () => ({
  getSettings_DEPRECATED: vi.fn(),
}))

// alias 解析依赖 modelStrings：mock getModelStrings 返回固定值，避免触发
// registry 初始化（测试环境 settings 被 mock 后不可用）
vi.mock('src/utils/model/modelStrings', () => ({
  getModelStrings: () => ({
    opus46: 'claude-opus-4-6',
    sonnet46: 'claude-sonnet-4-6',
    haiku45: 'claude-haiku-4-5',
  }),
  resolveOverriddenModel: (m: string) => m,
}))

import { getSettings_DEPRECATED } from 'src/utils/settings/settings'
import { isModelAllowed } from 'src/utils/model/modelAllowlist'

const mockedSettings = vi.mocked(getSettings_DEPRECATED)

describe('isModelAllowed — 非 1P 模型放行（4.1 修复）', () => {
  beforeEach(() => {
    mockedSettings.mockReset()
  })

  it('availableModels 未配置 → 全部放行（现状保持）', () => {
    mockedSettings.mockReturnValue({} as never)
    expect(isModelAllowed('deepseek-chat')).toBe(true)
    expect(isModelAllowed('claude-opus-4-5')).toBe(true)
  })

  it('availableModels 配置 → Claude 模型仍受管控（现状保持）', () => {
    mockedSettings.mockReturnValue({ availableModels: ['opus-4-5'] } as never)
    expect(isModelAllowed('claude-opus-4-5')).toBe(true)
    expect(isModelAllowed('claude-opus-4-6')).toBe(false)
  })

  it('availableModels 配置 → family alias 仍受管控（不误放行）', () => {
    mockedSettings.mockReturnValue({ availableModels: ['opus-4-5'] } as never)
    // 'opus' 是 family alias，非 claude- 前缀但仍是 1P 选择 → 走 allowlist → 不匹配
    expect(isModelAllowed('opus')).toBe(false)
  })

  it('availableModels 配置 → OpenAI 兼容供应商模型名放行（4.1 修复）', () => {
    mockedSettings.mockReturnValue({ availableModels: ['opus-4-5'] } as never)
    expect(isModelAllowed('deepseek-chat')).toBe(true)
    expect(isModelAllowed('qwen-plus')).toBe(true)
  })

  it('空 allowlist → Claude 模型阻断、非 1P 模型放行', () => {
    mockedSettings.mockReturnValue({ availableModels: [] } as never)
    expect(isModelAllowed('claude-opus-4-5')).toBe(false)
    expect(isModelAllowed('deepseek-chat')).toBe(true)
  })
})
