import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getAttributionHeader } from 'src/constants/system'

// getAttributionHeader 读取 globalThis.MACRO.VERSION —— 测试环境无 preload.ts
// 注入，这里补一个稳定值（仅测试用，断言不依赖其具体内容）。
const TEST_VERSION = '1.0.0.test'

function setBaseUrl(v: string | undefined) {
  if (v === undefined) {
    delete process.env.ANTHROPIC_BASE_URL
  } else {
    process.env.ANTHROPIC_BASE_URL = v
  }
}

describe('getAttributionHeader — host 判定（第三方 Anthropic 兼容端点不发送 attribution/cch）', () => {
  beforeEach(() => {
    ;(globalThis as Record<string, unknown>).MACRO = {
      VERSION: TEST_VERSION,
    }
    delete process.env.CLAUDE_CODE_ATTRIBUTION_HEADER
    delete process.env.USER_TYPE
    setBaseUrl(undefined)
  })

  afterEach(() => {
    delete process.env.CLAUDE_CODE_ATTRIBUTION_HEADER
    delete process.env.USER_TYPE
    setBaseUrl(undefined)
  })

  it('未设置 ANTHROPIC_BASE_URL（默认官方端点）时发送 attribution header', () => {
    const header = getAttributionHeader('abc')
    expect(header.startsWith('x-anthropic-billing-header:')).toBe(true)
    // 含 cch 占位符，等待 client.ts 发送前签名替换
    expect(header).toContain('cch=00000')
    expect(header).toContain(`cc_version=${TEST_VERSION}.abc`)
  })

  it('官方 api.anthropic.com 照常发送（含 cch 占位符）', () => {
    setBaseUrl('https://api.anthropic.com')
    const header = getAttributionHeader('abc')
    expect(header.startsWith('x-anthropic-billing-header:')).toBe(true)
    expect(header).toContain('cch=00000')
  })

  it('第三方 Anthropic 兼容端点（如 api.deepseek.com/anthropic）不发送 → 返回空串', () => {
    setBaseUrl('https://api.deepseek.com/anthropic')
    expect(getAttributionHeader('abc')).toBe('')
  })

  it('自定义中转/代理 host 不发送', () => {
    setBaseUrl('https://my-proxy.example.com')
    expect(getAttributionHeader('abc')).toBe('')
  })

  it('非官方 host 即使带 anthropic 子串（如 anthropic-mirror.example.com）也不发送', () => {
    // resolve.ts 决策 3：恶意域名不得误判为官方（避免 CCH 签名暴露）
    setBaseUrl('https://anthropic-mirror.example.com')
    expect(getAttributionHeader('abc')).toBe('')
  })

  it('无法解析的无效 baseUrl 不发送（与 isAllowedAnthropicHost catch 语义一致）', () => {
    setBaseUrl('not-a-url')
    expect(getAttributionHeader('abc')).toBe('')
  })

  it('官方 host 显式 CLAUDE_CODE_ATTRIBUTION_HEADER=0 时仍可关闭', () => {
    setBaseUrl('https://api.anthropic.com')
    process.env.CLAUDE_CODE_ATTRIBUTION_HEADER = '0'
    expect(getAttributionHeader('abc')).toBe('')
  })

  it('第三方 host 显式 CLAUDE_CODE_ATTRIBUTION_HEADER=1 也不能强制发送（host 判定优先）', () => {
    setBaseUrl('https://api.deepseek.com/anthropic')
    process.env.CLAUDE_CODE_ATTRIBUTION_HEADER = '1'
    expect(getAttributionHeader('abc')).toBe('')
  })
})
