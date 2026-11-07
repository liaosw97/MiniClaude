import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// #10 同类回归：协议解析必须用「当前生效 provider」的口径（session > settings），
// 不能用只持久化 activeProvider 的旧读法；非官方 host 的告警只打一次。
const state = vi.hoisted(() => ({
  sessionProvider: null as string | null,
  settings: {} as Record<string, unknown>,
}))

vi.mock('src/commands/provider/providerActivation', () => ({
  getSessionProvider: () => state.sessionProvider,
}))

vi.mock('src/utils/settings/settings', () => ({
  getInitialSettings: () => state.settings,
}))

import { getAPIProvider } from 'src/utils/model/providers'

describe('getAPIProvider 使用当前生效 provider（#10 同类）', () => {
  const savedBaseUrl = process.env.ANTHROPIC_BASE_URL
  const savedEnvProvider = process.env.CLAUDE_CODE_API_PROVIDER

  beforeEach(() => {
    delete process.env.ANTHROPIC_BASE_URL
    delete process.env.CLAUDE_CODE_API_PROVIDER
    state.sessionProvider = null
    state.settings = {}
  })

  afterEach(() => {
    if (savedBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL
    else process.env.ANTHROPIC_BASE_URL = savedBaseUrl
    if (savedEnvProvider === undefined) delete process.env.CLAUDE_CODE_API_PROVIDER
    else process.env.CLAUDE_CODE_API_PROVIDER = savedEnvProvider
  })

  it('无 session 时读 settings.activeProvider 的 type', () => {
    state.settings = {
      activeProvider: 'global-p',
      providers: { 'global-p': { type: 'openai-compatible' } },
    }
    expect(getAPIProvider()).toBe('openai-compatible')
  })

  it('会话级切换（/provider -s）优先于 settings.activeProvider', () => {
    state.settings = {
      activeProvider: 'global-p',
      providers: {
        'global-p': { type: 'openai-compatible' },
        'session-p': { type: 'firstParty' },
      },
    }
    // 旧实现只读 settings.activeProvider → 这里会错误返回 openai-compatible
    state.sessionProvider = 'session-p'
    expect(getAPIProvider()).toBe('firstParty')
  })

  it('session provider 未声明 type 时不再按 host 猜测 → firstParty（#8.1）', () => {
    state.settings = {
      activeProvider: 'global-p',
      providers: {
        'global-p': { type: 'firstParty' },
        'session-p': {},
      },
    }
    state.sessionProvider = 'session-p'
    process.env.ANTHROPIC_BASE_URL = 'https://api.deepseek.com/v1'
    // 具名 provider 缺失 type：按原生 anthropic 处理，不再被非官方 host 改写成 openai-compatible
    expect(getAPIProvider()).toBe('firstParty')
  })
})
