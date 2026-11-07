import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { materializeProviderTypes } from 'src/migrations/materializeProviderTypes'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from 'src/utils/settings/settings'

vi.mock('src/utils/settings/settings.js', () => ({
  getSettingsForSource: vi.fn(),
  updateSettingsForSource: vi.fn(() => ({ error: null })),
}))

vi.mock('src/utils/debug.js', () => ({
  logForDebugging: vi.fn(),
}))

vi.mock('src/utils/log.js', () => ({
  logError: vi.fn(),
}))

const mockGet = vi.mocked(getSettingsForSource)
const mockUpdate = vi.mocked(updateSettingsForSource)

function settingsWithProviders(providers: Record<string, unknown>) {
  return { providers } as never
}

function writtenProviders(): Record<string, { type?: string }> {
  expect(mockUpdate).toHaveBeenCalledTimes(1)
  const [, written] = mockUpdate.mock.calls[0]!
  return (written as { providers: Record<string, { type?: string }> }).providers
}

describe('materializeProviderTypes（#8.1 迁移）', () => {
  const savedBaseUrl = process.env.ANTHROPIC_BASE_URL

  beforeEach(() => {
    mockGet.mockReset()
    mockUpdate.mockReset()
    mockUpdate.mockReturnValue({ error: null })
    delete process.env.ANTHROPIC_BASE_URL
  })

  afterEach(() => {
    if (savedBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL
    else process.env.ANTHROPIC_BASE_URL = savedBaseUrl
  })

  it('缺失 type + 非官方 baseUrl → 固化为 openai-compatible（保持升级前行为）', () => {
    mockGet.mockReturnValue(
      settingsWithProviders({
        gw: { env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1' } },
      }),
    )

    materializeProviderTypes()

    expect(writtenProviders().gw?.type).toBe('openai-compatible')
  })

  it('缺失 type + 官方/无 baseUrl → 固化为 firstParty', () => {
    mockGet.mockReturnValue(
      settingsWithProviders({
        official: { env: { ANTHROPIC_BASE_URL: 'https://api.anthropic.com' } },
        noBaseUrl: { env: {} },
      }),
    )

    materializeProviderTypes()

    expect(writtenProviders().official?.type).toBe('firstParty')
    expect(writtenProviders().noBaseUrl?.type).toBe('firstParty')
  })

  it('显式 type: "auto" 不被固化（#8.2：保留跟随 CLAUDE_CODE_API_PROVIDER 的语义）', () => {
    mockGet.mockReturnValue(
      settingsWithProviders({
        autoGw: {
          type: 'auto',
          env: { ANTHROPIC_BASE_URL: 'https://gw.example.com' },
        },
      }),
    )

    materializeProviderTypes()

    // 没有任何 provider 需要固化 → 不写盘，auto 原样保留
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('混合场景：只固化缺失 type 的 provider，auto 保持原样', () => {
    mockGet.mockReturnValue(
      settingsWithProviders({
        autoGw: {
          type: 'auto',
          env: { ANTHROPIC_BASE_URL: 'https://gw.example.com' },
        },
        legacy: {
          env: { ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1' },
        },
      }),
    )

    materializeProviderTypes()

    const written = writtenProviders()
    expect(written.autoGw?.type).toBe('auto')
    expect(written.legacy?.type).toBe('openai-compatible')
  })

  it('显式 type（含 firstParty / openai-compatible / gemini / bedrock）一律不动', () => {
    mockGet.mockReturnValue(
      settingsWithProviders({
        a: { type: 'firstParty', env: {} },
        b: { type: 'openai-compatible', env: {} },
        c: { type: 'gemini', env: {} },
        d: { type: 'bedrock', env: {} },
      }),
    )

    materializeProviderTypes()

    // 无任何变更 → 不写盘
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('无 providers 配置 → 不写盘', () => {
    mockGet.mockReturnValue({} as never)

    materializeProviderTypes()

    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('写盘失败 → 不抛错（迁移失败不阻断启动）', () => {
    mockGet.mockReturnValue(
      settingsWithProviders({ gw: { env: { ANTHROPIC_BASE_URL: 'https://gw.example.com' } } }),
    )
    mockUpdate.mockReturnValue({ error: new Error('disk full') })

    expect(() => materializeProviderTypes()).not.toThrow()
  })

  it('迁移后解析层不再猜：写回的显式 type 使 source 变为 type', async () => {
    const { resolveProtocolWithSource } = await import('src/commands/provider/resolve')
    expect(
      resolveProtocolWithSource(undefined, 'https://gw.example.com', {
        allowHostInference: false,
      }),
    ).toEqual({ protocol: 'anthropic', source: 'default' })
  })
})
