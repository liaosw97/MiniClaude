/**
 * 供应商最大输出 token 硬上限（网关实测值）。
 *
 * 背景（2026-09-04 会话日志）：
 * - `zai` 网关路由 `glm-5.3-flash` 时返回 400
 *   `The max_tokens parameter is illegal.：限制数值范围[1,131072]`（P0-2）。
 * - 此前 `context.ts` 的 adapter 显式配置分支（`upperLimit = explicit`）对用户
 *   写入的值无任何校验，超限即可稳定复现 400。
 *
 * 关键约束：上限是 **per-provider** 的，不存在全局值——
 * deepseek 合法 384000，GLM 只有 131072。因此任何"统一夹到 131072"的写法
 * 都会误伤 deepseek（tests/utils/context.test.ts 已锁定该契约）。
 *
 * 本模块必须保持零依赖，供 `utils/context.ts` 与
 * `services/api/protocol/openai-adapter.ts` 共同引用（避免两者互相 import 成环）。
 */

/** provider 识别关键字 → 最大输出 token */
const PROVIDER_MAX_OUTPUT_TOKENS: ReadonlyArray<readonly [string, number]> = [
  // zai 网关实测：限制数值范围[1,131072]
  ['glm', 131_072],
  // context.ts 硬编码分支既有契约：deepseek 128k/384k
  ['deepseek', 384_000],
  ['mimo', 128_000],
  // minimax 走 Claude 默认分支，此处不设策略上限
]

/**
 * 按模型 id 推断供应商最大输出 token。
 * 无法识别时返回 `undefined`（表示不做策略性夹取，仅保留健全性校验）。
 */
export function getProviderMaxOutputTokens(
  model: string | undefined,
): number | undefined {
  if (!model) return undefined
  const m = model.toLowerCase()
  for (const [keyword, limit] of PROVIDER_MAX_OUTPUT_TOKENS) {
    if (m.includes(keyword)) return limit
  }
  return undefined
}

/**
 * 按供应商上限夹取输出 token。
 * - `value` 非法（非正有限数）→ 返回 `fallback`
 * - 识别不到供应商 → 原样返回（仅保证为正整数）
 */
export function clampMaxOutputTokens(
  value: number,
  fallback: number,
  model: string | undefined,
): number {
  if (!Number.isFinite(value) || value <= 0) return fallback
  const requested = Math.trunc(value)
  const limit = getProviderMaxOutputTokens(model)
  if (limit === undefined) return requested
  return Math.min(requested, limit)
}
