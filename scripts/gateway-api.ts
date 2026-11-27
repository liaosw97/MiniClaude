// MiniClaude/scripts/gateway-api.ts
//
// 网关只读接口的共用小工具（`pricing:sync` 与 `pricing:verify` 都用）。
//
// 只做 GET + JSON 解析；不写密钥、不发模型请求。错误信息带状态码与响应前缀，
// 便于区分「没权限」「端点不存在」「CF Worker 兼容模式返回空」三类情况。
import { readFile } from 'node:fs/promises'

export type GatewayTarget = {
  providerName: string
  /** 站点根（去掉末尾 `/v1`）：/api/* 都挂在这里 */
  root: string
  token: string
  host: string
}

/** `/api/*` 挂在站点根上，而 ANTHROPIC_BASE_URL 通常带 `/v1` 尾巴 */
export function apiRoot(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return trimmed.endsWith('/v1') ? trimmed.slice(0, -3) : trimmed
}

export async function getJson(url: string, token: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
  })
  const text = await response.text()
  if (!response.ok) throw new Error(`GET ${url} → ${response.status}: ${text.slice(0, 200)}`)
  return JSON.parse(text)
}

/** 逐请求账单（固定最近 100 条；接口忽略翻页参数，不要指望 --page 取更多） */
export async function fetchBills(
  target: GatewayTarget,
  pageSize = 100,
): Promise<Record<string, unknown>[]> {
  const payload = (await getJson(
    `${target.root}/api/log/token?p=0&page_size=${pageSize}`,
    target.token,
  )) as { data?: unknown[] }
  return (payload.data ?? []).filter(
    (record): record is Record<string, unknown> => !!record && typeof record === 'object',
  )
}

export type ProviderConfig = Record<string, unknown>

export type GatewaySettings = {
  activeProvider?: unknown
  providers?: Record<string, ProviderConfig>
}

/**
 * 解析要用的 provider 名：`--provider` 优先；否则跟随 `settings.activeProvider`，
 * 再退到 settings 里第一个 provider。
 *
 * 为什么不写死默认名：provider 改名后写死的默认值会让 `pricing:sync` / `pricing:verify`
 * 对着一个不存在的名字报错，也会让快照存成与新名字不匹配的文件、运行时永远 miss。
 * 本仓库踩过一次（`keketoken` → `deepseek`）。
 */
export function resolveProviderName(settings: GatewaySettings, requested?: string): string {
  const providers = settings.providers ?? {}
  if (requested) {
    if (!providers[requested]) throw new Error(`settings 里没有 provider "${requested}"`)
    return requested
  }
  const active = typeof settings.activeProvider === 'string' ? settings.activeProvider : undefined
  if (active && providers[active]) return active
  const first = Object.keys(providers)[0]
  if (first) return first
  throw new Error('settings 里没有可用 provider（providers 为空且未设 activeProvider）')
}

/** 从 settings.json 取 provider 的 baseUrl / token（沿用现有 provider 配置，不新增字段） */
export async function readProviderTarget(
  settingsPath: string,
  providerName?: string,
): Promise<GatewayTarget> {
  const settings = JSON.parse(await readFile(settingsPath, 'utf8')) as GatewaySettings
  const resolved = resolveProviderName(settings, providerName)
  const provider = settings.providers?.[resolved]
  if (!provider) throw new Error(`settings 里没有 provider "${resolved}"`)
  const env = (provider.env ?? {}) as Record<string, unknown>
  const baseUrl = typeof env.ANTHROPIC_BASE_URL === 'string' ? env.ANTHROPIC_BASE_URL : undefined
  const token =
    typeof env.ANTHROPIC_AUTH_TOKEN === 'string' ? env.ANTHROPIC_AUTH_TOKEN : undefined
  if (!baseUrl) throw new Error(`provider "${resolved}" 缺 env.ANTHROPIC_BASE_URL`)
  if (!token) throw new Error(`provider "${resolved}" 缺 env.ANTHROPIC_AUTH_TOKEN`)
  const root = apiRoot(baseUrl)
  return { providerName: resolved, root, token, host: new URL(root).host }
}
