import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import {
  resolveProtocolType,
  resolveProtocolWithSource,
  isAllowedAnthropicHost,
  isProviderTypeValid,
  VALID_PROVIDER_TYPES,
} from 'src/commands/provider/resolve'

describe('resolveProtocolType', () => {
  beforeEach(() => {
    delete process.env.CLAUDE_CODE_API_PROVIDER
  })

  afterEach(() => {
    delete process.env.CLAUDE_CODE_API_PROVIDER
  })

  it('accepts anthropic as a config-level alias for firstParty', () => {
    // 用非官方 host 区分：未知 type 会被 host 推断成 openai-compatible，
    // 只有真正支持别名才会返回 anthropic。
    expect(resolveProtocolType('anthropic', 'https://gw.example.com')).toBe('anthropic')
  })

  it('normalizes firstParty to anthropic (issue #6)', () => {
    expect(resolveProtocolType('firstParty')).toBe('anthropic')
  })

  it('returns explicit types as-is (openai-compatible/gemini/bedrock)', () => {
    expect(resolveProtocolType('openai-compatible')).toBe('openai-compatible')
    expect(resolveProtocolType('gemini')).toBe('gemini')
    expect(resolveProtocolType('bedrock')).toBe('bedrock')
  })

  it('falls back to CLAUDE_CODE_API_PROVIDER env when type is auto/undefined', () => {
    process.env.CLAUDE_CODE_API_PROVIDER = 'openai-compatible'
    expect(resolveProtocolType('auto')).toBe('openai-compatible')
    expect(resolveProtocolType(undefined)).toBe('openai-compatible')
  })

  it('falls back to anthropic when type auto/undefined and no env override', () => {
    expect(resolveProtocolType('auto')).toBe('anthropic')
    expect(resolveProtocolType(undefined)).toBe('anthropic')
  })

  it('does not use env override when explicit type is given (type wins)', () => {
    process.env.CLAUDE_CODE_API_PROVIDER = 'openai-compatible'
    expect(resolveProtocolType('firstParty')).toBe('anthropic')
    expect(resolveProtocolType('gemini')).toBe('gemini')
  })

  it('auto-detects openai-compatible from non-anthropic baseUrl host (issue #28)', () => {
    expect(resolveProtocolType('auto', 'https://api.deepseek.com/v1')).toBe('openai-compatible')
    expect(resolveProtocolType(undefined, 'https://proxy.example.com')).toBe('openai-compatible')
  })

  it('returns anthropic for official baseUrl host', () => {
    expect(resolveProtocolType('auto', 'https://api.anthropic.com')).toBe('anthropic')
  })

  it('invalid baseUrl: non-whitelist → openai-compatible (issue #28 semantics)', () => {
    // #28：非白名单 host（含无法解析的无效 URL）→ 判为 openai-compatible
    // （isAllowedAnthropicHost catch 返回 false，与方案"非白名单 → openai-compatible"一致）
    expect(resolveProtocolType('auto', 'not-a-url')).toBe('openai-compatible')
  })

  it('Anthropic-compatible 第三方端点：显式 firstParty + 非官方 host → anthropic（#8）', () => {
    // LiteLLM / 各家 Anthropic-compatible 网关的正确配置方式：
    // 只设 ANTHROPIC_BASE_URL 会被 host 自动检测判为 openai-compatible 并错误翻译
    expect(resolveProtocolType('firstParty', 'https://api.deepseek.com/anthropic')).toBe(
      'anthropic',
    )
    expect(resolveProtocolType('firstParty', 'https://litellm.example.com')).toBe('anthropic')
  })

  it('CLAUDE_CODE_API_PROVIDER 优先于 host 自动检测（#8 优先级）', () => {
    // 显式 type 缺位时：env 覆盖 > host 检测
    process.env.CLAUDE_CODE_API_PROVIDER = 'firstParty'
    expect(resolveProtocolType('auto', 'https://litellm.example.com')).toBe('anthropic')

    process.env.CLAUDE_CODE_API_PROVIDER = 'openai-compatible'
    expect(resolveProtocolType(undefined, 'https://api.anthropic.com')).toBe('openai-compatible')
  })

  it('子串陷阱域名不会被判为 anthropic（删除 includes 子串匹配的决策）', () => {
    expect(resolveProtocolType('auto', 'https://anthropic-mirror.example.com')).toBe(
      'openai-compatible',
    )
    expect(isAllowedAnthropicHost('https://api.anthropic.com.evil.com')).toBe(false)
  })
})

describe('isAllowedAnthropicHost', () => {
  it('returns true for undefined/empty baseUrl', () => {
    expect(isAllowedAnthropicHost()).toBe(true)
    expect(isAllowedAnthropicHost('')).toBe(true)
  })

  it('returns true for official anthropic host', () => {
    expect(isAllowedAnthropicHost('https://api.anthropic.com/v1')).toBe(true)
  })

  it('returns false for non-anthropic host', () => {
    expect(isAllowedAnthropicHost('https://api.deepseek.com/v1')).toBe(false)
  })

  it('returns false for invalid URL', () => {
    expect(isAllowedAnthropicHost('not-a-url')).toBe(false)
  })

  it('allows staging host for ant users', () => {
    const before = process.env.USER_TYPE
    try {
      delete process.env.USER_TYPE
      expect(isAllowedAnthropicHost('https://api-staging.anthropic.com')).toBe(false)
      process.env.USER_TYPE = 'ant'
      expect(isAllowedAnthropicHost('https://api-staging.anthropic.com')).toBe(true)
    } finally {
      if (before === undefined) {
        delete process.env.USER_TYPE
      } else {
        process.env.USER_TYPE = before
      }
    }
  })
})

describe('VALID_PROVIDER_TYPES / isProviderTypeValid', () => {
  it('has all 6 valid types', () => {
    expect(VALID_PROVIDER_TYPES).toEqual([
      'firstParty',
      'anthropic',
      'openai-compatible',
      'gemini',
      'bedrock',
      'auto',
    ])
  })

  it('accepts valid types', () => {
    for (const t of VALID_PROVIDER_TYPES) {
      expect(isProviderTypeValid(t)).toBe(true)
    }
  })

  it('rejects invalid/undefined types', () => {
    expect(isProviderTypeValid('foo')).toBe(false)
    expect(isProviderTypeValid(undefined)).toBe(false)
    expect(isProviderTypeValid('first-party')).toBe(false)
  })
})
describe('resolveProtocolWithSource（协议判定来源）', () => {
  beforeEach(() => {
    delete process.env.CLAUDE_CODE_API_PROVIDER
  })

  afterEach(() => {
    delete process.env.CLAUDE_CODE_API_PROVIDER
  })

  it('显式 type → source: type（host 检测不参与）', () => {
    expect(resolveProtocolWithSource('firstParty')).toEqual({
      protocol: 'anthropic',
      source: 'type',
    })
    // anthropic 别名与 firstParty 同义
    expect(resolveProtocolWithSource('anthropic')).toEqual({
      protocol: 'anthropic',
      source: 'type',
    })
    // 显式 firstParty / anthropic + 非官方 host：仍是 type 来源、仍是 anthropic
    expect(resolveProtocolWithSource('firstParty', 'https://gw.example.com')).toEqual({
      protocol: 'anthropic',
      source: 'type',
    })
    expect(resolveProtocolWithSource('anthropic', 'https://gw.example.com')).toEqual({
      protocol: 'anthropic',
      source: 'type',
    })
    expect(resolveProtocolWithSource('openai-compatible')).toEqual({
      protocol: 'openai-compatible',
      source: 'type',
    })
  })

  it('CLAUDE_CODE_API_PROVIDER → source: env', () => {
    process.env.CLAUDE_CODE_API_PROVIDER = 'openai-compatible'
    expect(resolveProtocolWithSource('auto')).toEqual({
      protocol: 'openai-compatible',
      source: 'env',
    })
    process.env.CLAUDE_CODE_API_PROVIDER = 'firstParty'
    expect(resolveProtocolWithSource(undefined, 'https://gw.example.com')).toEqual({
      protocol: 'anthropic',
      source: 'env',
    })
    // anthropic 别名同样可用于环境变量
    process.env.CLAUDE_CODE_API_PROVIDER = 'anthropic'
    expect(resolveProtocolWithSource(undefined, 'https://gw.example.com')).toEqual({
      protocol: 'anthropic',
      source: 'env',
    })
  })

  it('非官方 host → source: host（"猜"出来的协议）', () => {
    expect(resolveProtocolWithSource(undefined, 'https://gw.example.com')).toEqual({
      protocol: 'openai-compatible',
      source: 'host',
    })
    expect(resolveProtocolWithSource('auto', 'https://api.deepseek.com/v1')).toEqual({
      protocol: 'openai-compatible',
      source: 'host',
    })
  })

  it('官方 host / 无 baseUrl → source: default', () => {
    expect(resolveProtocolWithSource(undefined, 'https://api.anthropic.com')).toEqual({
      protocol: 'anthropic',
      source: 'default',
    })
    expect(resolveProtocolWithSource(undefined)).toEqual({
      protocol: 'anthropic',
      source: 'default',
    })
  })

  describe('allowHostInference（#8.1 具名 provider 关闭 host 推断）', () => {
    it('默认允许 host 推断（纯 env 行为不变）', () => {
      expect(resolveProtocolWithSource(undefined, 'https://gw.example.com')).toEqual({
        protocol: 'openai-compatible',
        source: 'host',
      })
    })

    it('关闭后非官方 host 不再判 openai-compatible → anthropic/default', () => {
      expect(
        resolveProtocolWithSource(undefined, 'https://gw.example.com', {
          allowHostInference: false,
        }),
      ).toEqual({ protocol: 'anthropic', source: 'default' })
    })

    it('显式 type 不受该开关影响', () => {
      expect(
        resolveProtocolWithSource('openai-compatible', 'https://gw.example.com', {
          allowHostInference: false,
        }),
      ).toEqual({ protocol: 'openai-compatible', source: 'type' })
      expect(
        resolveProtocolWithSource('firstParty', 'https://gw.example.com', {
          allowHostInference: false,
        }),
      ).toEqual({ protocol: 'anthropic', source: 'type' })
    })
  })
})
