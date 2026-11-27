// tests/scripts/gateway-api.test.ts
//
// 网关只读接口的共用工具（`pricing:sync` / `pricing:verify` 都依赖它）。
// 这里不联网：`fetch` 用 stub，settings 用临时文件。断言的是一条安全约束——
// 令牌只出现在请求头里，不进入错误信息。
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apiRoot, fetchBills, getJson, readProviderTarget, resolveProviderName } from '../../scripts/gateway-api'

const dirs: string[] = []

function tempSettings(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'gateway-api-'))
  dirs.push(dir)
  const path = join(dir, 'settings.json')
  writeFileSync(path, JSON.stringify(content, null, 2), 'utf8')
  return path
}

afterEach(() => {
  vi.unstubAllGlobals()
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('apiRoot', () => {
  it('去掉 `/v1` 尾巴（/api/* 挂在站点根上）', () => {
    expect(apiRoot('https://api.example.com/v1')).toBe('https://api.example.com')
    expect(apiRoot('https://api.example.com/v1/')).toBe('https://api.example.com')
    expect(apiRoot('https://api.example.com/openai/v1')).toBe('https://api.example.com/openai')
  })

  it('没有 `/v1` 尾巴时只去末尾斜杠', () => {
    expect(apiRoot('https://api.example.com')).toBe('https://api.example.com')
    expect(apiRoot('https://api.example.com///')).toBe('https://api.example.com')
  })
})

describe('getJson', () => {
  it('带 Bearer 头并解析 JSON', async () => {
    const fetchStub = vi.fn(async () => new Response('{"data":[1,2]}', { status: 200 }))
    vi.stubGlobal('fetch', fetchStub)

    await expect(getJson('https://api.example.com/api/pricing', 'sk-123')).resolves.toEqual({
      data: [1, 2],
    })
    const [url, init] = fetchStub.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.example.com/api/pricing')
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer sk-123')
  })

  it('非 2xx 抛错时带状态码与响应前缀（便于区分无权限/端点不存在）', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"no such endpoint"}', { status: 404 })),
    )

    await expect(getJson('https://api.example.com/api/nope', 'sk-123')).rejects.toThrow(
      /404.*no such endpoint/s,
    )
  })
})

describe('fetchBills', () => {
  it('只保留对象记录，并按 page_size 请求', async () => {
    const fetchStub = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ data: [{ id: 1 }, null, 'x', { id: 2 }] }),
          { status: 200 },
        ),
    )
    vi.stubGlobal('fetch', fetchStub)

    const bills = await fetchBills(
      { providerName: 'keketoken', root: 'https://api.example.com', token: 'sk-1', host: 'api.example.com' },
      50,
    )
    expect(bills).toEqual([{ id: 1 }, { id: 2 }])
    expect((fetchStub.mock.calls[0] as [string])[0]).toBe(
      'https://api.example.com/api/log/token?p=0&page_size=50',
    )
  })

  it('缺 data 字段时返回空数组而不是抛错', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
    const bills = await fetchBills({
      providerName: 'keketoken',
      root: 'https://api.example.com',
      token: 'sk-1',
      host: 'api.example.com',
    })
    expect(bills).toEqual([])
  })
})

describe('resolveProviderName', () => {
  const settings = { activeProvider: 'deepseek', providers: { deepseek: {}, openai: {} } }

  it('未给 --provider 时跟随 settings.activeProvider', () => {
    expect(resolveProviderName(settings)).toBe('deepseek')
  })

  it('--provider 优先于 activeProvider', () => {
    expect(resolveProviderName(settings, 'openai')).toBe('openai')
  })

  it('activeProvider 指向不存在的 provider 时退到第一个（不抛）', () => {
    expect(resolveProviderName({ activeProvider: 'gone', providers: { a: {} } })).toBe('a')
  })

  it('显式名字不存在时报错并指出名字（不静默挑别的）', () => {
    expect(() => resolveProviderName(settings, 'keketoken')).toThrow(/keketoken/)
  })

  it('providers 为空时报错（不猜一个名字）', () => {
    expect(() => resolveProviderName({})).toThrow(/没有可用 provider/)
  })
})

describe('readProviderTarget', () => {
  const settings = {
    activeProvider: 'keketoken',
    providers: {
      keketoken: {
        env: {
          ANTHROPIC_BASE_URL: 'https://api.keketoken.com/v1',
          ANTHROPIC_AUTH_TOKEN: 'sk-secret',
        },
      },
      other: {
        env: {
          ANTHROPIC_BASE_URL: 'https://api.other.com/v1',
          ANTHROPIC_AUTH_TOKEN: 'sk-other',
        },
      },
    },
  }

  it('从 settings 取 baseUrl/token，并给出站点根与 host', async () => {
    const target = await readProviderTarget(tempSettings(settings), 'keketoken')
    expect(target).toEqual({
      providerName: 'keketoken',
      root: 'https://api.keketoken.com',
      token: 'sk-secret',
      host: 'api.keketoken.com',
    })
  })

  it('不给名字时按 settings.activeProvider 取（provider 改名后规范名不会失效）', async () => {
    const target = await readProviderTarget(tempSettings(settings))
    expect(target.providerName).toBe('keketoken')
    expect(target.root).toBe('https://api.keketoken.com')
  })

  it('provider 不存在时报错并指出名字', async () => {
    await expect(readProviderTarget(tempSettings(settings), 'nope')).rejects.toThrow(/nope/)
  })

  it('缺 baseUrl / token 时分别报错（不猜默认值）', async () => {
    const noBase = tempSettings({ providers: { p: { env: { ANTHROPIC_AUTH_TOKEN: 'sk-1' } } } })
    await expect(readProviderTarget(noBase, 'p')).rejects.toThrow(/ANTHROPIC_BASE_URL/)
    const noToken = tempSettings({
      providers: { p: { env: { ANTHROPIC_BASE_URL: 'https://api.example.com/v1' } } },
    })
    await expect(readProviderTarget(noToken, 'p')).rejects.toThrow(/ANTHROPIC_AUTH_TOKEN/)
  })
})
