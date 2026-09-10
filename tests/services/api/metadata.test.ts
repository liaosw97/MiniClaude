import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// getAPIMetadata 的 host 判定为被测对象；磁盘/账号读取全部隔离，保证用例 hermetic。
// 注意用 importOriginal 部分 mock：config.js / auth.js 是巨型共享模块，
// 整体替换会让 claude.ts 依赖图上的其它消费者拿到 undefined。
vi.mock('src/utils/config.js', async importOriginal => ({
  ...(await importOriginal<typeof import('src/utils/config.js')>()),
  getOrCreateUserID: () => 'test-device-id',
}))
vi.mock('src/utils/auth.js', async importOriginal => ({
  ...(await importOriginal<typeof import('src/utils/auth.js')>()),
  getOauthAccountInfo: () => undefined,
}))

const { getAPIMetadata } = await import('src/services/api/claude')

function setBaseUrl(v: string | undefined) {
  if (v === undefined) {
    delete process.env.ANTHROPIC_BASE_URL
  } else {
    process.env.ANTHROPIC_BASE_URL = v
  }
}

/** 官方分支：user_id 为 JSON 字符串（含 device_id / account_uuid / session_id） */
function expectFullMetadata(userId: unknown) {
  expect(typeof userId).toBe('string')
  const parsed = JSON.parse(userId as string) as Record<string, unknown>
  expect(parsed.device_id).toBe('test-device-id')
  expect('session_id' in parsed).toBe(true)
}

/** 第三方分支：user_id 为简单 device_id 字符串（不含 JSON 结构） */
function expectSimpleMetadata(userId: unknown) {
  expect(userId).toBe('test-device-id')
}

describe('getAPIMetadata — 第三方判定走 isAllowedAnthropicHost（防子串误判）', () => {
  beforeEach(() => {
    ;(globalThis as Record<string, unknown>).MACRO = { VERSION: '1.0.0.test' }
    delete process.env.USER_TYPE
    setBaseUrl(undefined)
  })

  afterEach(() => {
    delete process.env.USER_TYPE
    setBaseUrl(undefined)
  })

  it('未设置 ANTHROPIC_BASE_URL（官方默认）→ 完整 JSON metadata', () => {
    expectFullMetadata(getAPIMetadata().user_id)
  })

  it('官方 api.anthropic.com → 完整 JSON metadata', () => {
    setBaseUrl('https://api.anthropic.com')
    expectFullMetadata(getAPIMetadata().user_id)
  })

  it('第三方 Anthropic 兼容端点（api.deepseek.com/anthropic）→ 仅简单 device_id', () => {
    setBaseUrl('https://api.deepseek.com/anthropic')
    expectSimpleMetadata(getAPIMetadata().user_id)
  })

  // 回归：旧实现 `baseUrl.includes('anthropic.com')` 会把这两个域名判为「官方」，
  // 向非官方 host 泄露 account_uuid / session_id（即 resolve.ts 决策 3 所禁的子串匹配）。
  it('回归：含 anthropic.com 子串的恶意域名 → 简单 device_id（不得泄露 session_id）', () => {
    setBaseUrl('https://foo.anthropic.com.evil.io')
    expectSimpleMetadata(getAPIMetadata().user_id)

    setBaseUrl('https://anthropic-mirror.example.com')
    expectSimpleMetadata(getAPIMetadata().user_id)
  })

  it('边界：官方 host 带端口（api.anthropic.com:8443）→ 判非官方（fail-closed）', () => {
    // new URL().host 含端口 → 不在白名单 → 归第三方。
    // 方向安全（宁可少发元数据），代价是完整 metadata 缺失，与 system.ts attribution 门控一致。
    setBaseUrl('https://api.anthropic.com:8443')
    expectSimpleMetadata(getAPIMetadata().user_id)
  })

  it('边界：无效 baseUrl → 简单 device_id（与 isAllowedAnthropicHost catch 语义一致）', () => {
    setBaseUrl('not-a-url')
    expectSimpleMetadata(getAPIMetadata().user_id)
  })
})
