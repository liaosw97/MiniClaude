import { beforeEach, describe, expect, it, vi } from 'vitest'

// #10 同类回归：getModelStrings() 首次调用曾把 ProtocolType('anthropic') 当
// APIProvider 去查 ALL_MODEL_CONFIGS（只有 firstParty 键）→ 全部 undefined。
const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }))

vi.mock('src/utils/settings/settings', () => ({
  getInitialSettings: () => state.settings,
}))

import { resetModelStringsForTestingOnly } from 'src/bootstrap/state'
import { getModelStrings } from 'src/utils/model/modelStrings'

describe('getModelStrings 首次调用', () => {
  beforeEach(() => {
    resetModelStringsForTestingOnly()
    state.settings = {}
  })

  it('返回真实 canonical 模型名（不是 undefined）', () => {
    const ms = getModelStrings()
    expect(ms.opus46).toBe('claude-opus-4-6')
    expect(ms.sonnet46).toBe('claude-sonnet-4-6')
    expect(ms.haiku45).toBe('claude-haiku-4-5-20251001')
  })

  it('第二次调用与首次一致（缓存生效）', () => {
    const first = getModelStrings()
    const second = getModelStrings()
    expect(second).toEqual(first)
  })

  it('settings.modelOverrides 仍然生效', () => {
    state.settings = {
      modelOverrides: { 'claude-opus-4-6': 'arn:aws:bedrock:opus-profile' },
    }
    expect(getModelStrings().opus46).toBe('arn:aws:bedrock:opus-profile')
    // 未覆盖的键保持内置值
    expect(getModelStrings().sonnet46).toBe('claude-sonnet-4-6')
  })
})
