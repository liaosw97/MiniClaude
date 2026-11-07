import { describe, it, expect, vi, beforeEach } from 'vitest'
import * as React from 'react'

const activateProviderMock = vi.fn()
vi.mock('src/commands/provider/providerActivation', () => ({
  activateProvider: (...args: unknown[]) => activateProviderMock(...args),
  getActiveProviderName: vi.fn().mockReturnValue(null),
}))

const getSettingsForSourceMock = vi.fn()
const getInitialSettingsMock = vi.fn()
vi.mock('src/utils/settings/settings', () => ({
  getSettingsForSource: (...args: unknown[]) => getSettingsForSourceMock(...args),
  getInitialSettings: (...args: unknown[]) => getInitialSettingsMock(...args),
}))

const getCurrentAdapterMock = vi.fn()
const initAdaptersMock = vi.fn()
vi.mock('src/services/api/protocol/registry', () => ({
  getCurrentAdapter: (...args: unknown[]) => getCurrentAdapterMock(...args),
  initAdapters: (...args: unknown[]) => initAdaptersMock(...args),
}))

vi.mock('src/services/analytics/index', () => ({
  logEvent: vi.fn(),
}))

vi.mock('src/state/AppState', () => ({
  useSetAppState: vi.fn().mockReturnValue(vi.fn()),
}))

import { call } from 'src/commands/provider/provider'

const PROVIDERS = {
  deepseek: {
    type: 'openai-compatible' as const,
    env: {
      ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1',
      ANTHROPIC_AUTH_TOKEN: 'sk-test',
    },
    model: 'deepseek-chat',
  },
  firstParty: {
    env: {},
    model: 'claude-sonnet-4',
  },
}

describe('provider command call', () => {
  beforeEach(() => {
    activateProviderMock.mockReset()
    activateProviderMock.mockReturnValue({ error: null })
    initAdaptersMock.mockReset()
    getCurrentAdapterMock.mockReset()
    getSettingsForSourceMock.mockReset()
    getSettingsForSourceMock.mockReturnValue({ providers: PROVIDERS })
    getInitialSettingsMock.mockReset()
    getInitialSettingsMock.mockReturnValue({} as never)
  })

  it('reports when no providers configured', async () => {
    getSettingsForSourceMock.mockReturnValue({})
    const onDone = vi.fn()
    await call(onDone, {} as any, 'deepseek')
    expect(onDone).toHaveBeenCalledWith(expect.stringMatching(/No providers configured/))
    expect(activateProviderMock).not.toHaveBeenCalled()
  })

  it('reports unknown provider', async () => {
    const onDone = vi.fn()
    await call(onDone, {} as any, 'ghost')
    expect(onDone).toHaveBeenCalledWith(expect.stringContaining('Unknown provider "ghost"'))
    expect(activateProviderMock).not.toHaveBeenCalled()
  })

  it('rejects invalid --type value without activating (issue #14)', async () => {
    const onDone = vi.fn()
    await call(onDone, {} as any, 'deepseek --type rest')
    expect(onDone).toHaveBeenCalledWith(
      expect.stringContaining('Invalid provider type "rest"'),
    )
    expect(activateProviderMock).not.toHaveBeenCalled()
  })

  it('activates provider with correct args and rebuilds adapters', async () => {
    const onDone = vi.fn()
    const result = await call(onDone, {} as any, 'deepseek')
    expect(activateProviderMock).toHaveBeenCalledWith('deepseek', PROVIDERS.deepseek, {
      sessionOnly: false,
      typeOverride: undefined,
    })
    expect(initAdaptersMock).toHaveBeenCalled()
    expect(React.isValidElement(result)).toBe(true)
    expect((result as any).props.providerName).toBe('deepseek')
  })

  it('parses -s as sessionOnly (issue #16)', async () => {
    const onDone = vi.fn()
    await call(onDone, {} as any, 'deepseek -s')
    expect(activateProviderMock).toHaveBeenCalledWith('deepseek', PROVIDERS.deepseek, {
      sessionOnly: true,
      typeOverride: undefined,
    })
  })

  it('parses --session as sessionOnly', async () => {
    const onDone = vi.fn()
    await call(onDone, {} as any, 'deepseek --session')
    expect(activateProviderMock).toHaveBeenCalledWith('deepseek', PROVIDERS.deepseek, {
      sessionOnly: true,
      typeOverride: undefined,
    })
  })

  it('passes valid --type override (not persisted, only session-level UI)', async () => {
    const onDone = vi.fn()
    const result = await call(onDone, {} as any, 'firstParty --type openai-compatible')
    expect(activateProviderMock).toHaveBeenCalledWith('firstParty', PROVIDERS.firstParty, {
      sessionOnly: false,
      typeOverride: 'openai-compatible',
    })
    // 展示用快照：type 覆盖仅用于 UI，原始 provider 对象不被 mutation（#2）
    expect((PROVIDERS.firstParty as { type?: string }).type).toBeUndefined()
    expect(((result as any).props.provider as { type: string }).type).toBe('openai-compatible')
  })

  it('passes --type anthropic alias (config-level alias for firstParty)', async () => {
    const onDone = vi.fn()
    const result = await call(onDone, {} as any, 'firstParty --type anthropic')
    expect(activateProviderMock).toHaveBeenCalledWith('firstParty', PROVIDERS.firstParty, {
      sessionOnly: false,
      typeOverride: 'anthropic',
    })
    expect(((result as any).props.provider as { type: string }).type).toBe('anthropic')
  })

  it('renders ProviderList when no provider arg given', async () => {
    const onDone = vi.fn()
    const result = await call(onDone, {} as any, '')
    expect(activateProviderMock).not.toHaveBeenCalled()
    expect(React.isValidElement(result)).toBe(true)
    expect((result as any).props.providers).toBe(PROVIDERS)
  })

  it('propagates activateProvider error', async () => {
    activateProviderMock.mockReturnValue({ error: 'provider not found' })
    const onDone = vi.fn()
    await call(onDone, {} as any, 'deepseek')
    expect(onDone).toHaveBeenCalledWith('provider not found')
  })
})