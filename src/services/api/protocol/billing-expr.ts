// MiniClaude/src/services/api/protocol/billing-expr.ts
//
// 解析网关 `/api/pricing` 里的 `billing_expr`，得出「基础价 + 分时倍率」。
//
// 为什么不让人手写：峰谷档位是**网关侧的商业规则**，会变。我们实测到的两种形态：
//
//   分时（deepseek-v4.1-flash）：
//     ((hour("Asia/Shanghai") >= 9 && hour("Asia/Shanghai") < 12) ||
//      (hour("Asia/Shanghai") >= 14 && hour("Asia/Shanghai") < 18))
//       ? tier("peak",  p * 2.0 + c * 8.0 + cr * 0.04)
//       : tier("offpeak", p * 1.0 + c * 4.0 + cr * 0.02)
//
//   按长度（gpt-6.1-sol，当前 schema 不支持，显式报 unsupported 而不是猜）：
//     len <= 272000 ? tier("0_272k", p * 2 + c * 10 + cr * 0.1 + cc * 2.5)
//                   : tier("272k_plus", p * 4 + c * 15 + cr * 0.2 + cc * 5)
//
// 表达式里的系数是「原始成本单位」，不是美元/百万 token —— 换算要另乘账号侧的
// 实测倍率（`quota / raw_cost`）与 quota↔美元汇率，见 `scripts/gateway-pricing.ts`。

export type BillingCoefs = {
  /** 未命中输入的 token 数系数 */
  p: number
  /** 输出 token 数系数 */
  c: number
  /** 缓存命中 token 数系数 */
  cr: number
  /** 缓存写入 token 数系数 */
  cc: number
}

export type BillingHourWindow = {
  from: string
  to: string
}

export type ParsedBillingExpr =
  | {
      supported: true
      /** 分档维度：hour（分时）或 none（单一价） */
      dimension: 'hour' | 'none'
      /** 条件里出现的时区（如 Asia/Shanghai） */
      timezone?: string
      /** 基础价（条件不成立时的那个分支） */
      base: BillingCoefs
      baseName?: string
      /** 命中条件时的分支 */
      peak?: BillingCoefs
      peakName?: string
      /** 分时窗口（24 小时制 'HH:MM'） */
      windows: BillingHourWindow[]
      /** 命中分支相对基础价的倍数（p/c/cr/cc 必须同倍，否则 unsupported） */
      multiplier?: number
    }
  | {
      supported: false
      reason: string
    }

const TIER_CALL = /\btier\s*\(/g

/** 取 `name` 开头的配平括号内的子串（返回内部文本与结束位置）。 */
function readCallBody(expr: string, openIndex: number): { body: string; end: number } | undefined {
  let depth = 0
  for (let i = openIndex; i < expr.length; i += 1) {
    const ch = expr[i]
    if (ch === '(') depth += 1
    else if (ch === ')') {
      depth -= 1
      if (depth === 0) return { body: expr.slice(openIndex + 1, i), end: i }
    }
  }
  return undefined
}

/** `"name", <linear expr>` → 名字与系数 */
function parseTierCall(body: string): { name?: string; coefs: BillingCoefs } | undefined {
  const match = /^\s*"([^"]*)"\s*,([\s\S]*)$/.exec(body)
  const rest = match ? match[2]! : body
  const coefs: BillingCoefs = { p: 0, c: 0, cr: 0, cc: 0 }
  let seen = false
  for (const coef of rest.matchAll(/\b(p|cr|cc|c)\s*\*\s*(\d+(?:\.\d+)?)/g)) {
    const key = coef[1] as keyof BillingCoefs
    coefs[key] = Number(coef[2])
    seen = true
  }
  if (!seen) return undefined
  if (!(coefs.p > 0) && !(coefs.c > 0)) return undefined
  return { ...(match ? { name: match[1] } : {}), coefs }
}

/**
 * 从条件里抽 `hour(TZ) >= H && hour(TZ) < H2` 窗口。
 * 第二个 hour() 可能省略时区参数（实测表达式里就是这样）。
 */
function parseHourWindows(condition: string): { timezone?: string; windows: BillingHourWindow[] } {
  const windows: BillingHourWindow[] = []
  let timezone: string | undefined
  const pattern =
    /hour\s*\(\s*"([^"]+)"\s*\)\s*>=\s*(\d{1,2})(?::(\d{2}))?\s*&&\s*hour\s*\(\s*(?:"[^"]*"\s*)?\)\s*<\s*(\d{1,2})(?::(\d{2}))?/g
  for (const match of condition.matchAll(pattern)) {
    timezone ??= match[1]
    const fromHour = Number(match[2])
    const fromMin = Number(match[3] ?? 0)
    const toHour = Number(match[4])
    const toMin = Number(match[5] ?? 0)
    if (fromHour > 23 || toHour > 24) continue
    windows.push({
      from: `${String(fromHour).padStart(2, '0')}:${String(fromMin).padStart(2, '0')}`,
      to: `${toHour === 24 ? '24' : String(toHour).padStart(2, '0')}:${String(toMin).padStart(2, '0')}`,
    })
  }
  return { ...(timezone ? { timezone } : {}), windows }
}

function ratioOf(peak: BillingCoefs, base: BillingCoefs): number | undefined {
  const pairs: Array<[number, number]> = [
    [peak.p, base.p],
    [peak.c, base.c],
    [peak.cr, base.cr],
    [peak.cc, base.cc],
  ]
  let ratio: number | undefined
  for (const [p, b] of pairs) {
    if (p === 0 && b === 0) continue
    if (b === 0) return undefined
    const current = p / b
    if (ratio === undefined) ratio = current
    else if (Math.abs(current - ratio) > 1e-9) return undefined
  }
  return ratio
}

/**
 * 解析 `billing_expr`。任何无法确定的情况都返回 `supported: false` —— 宁可让
 * 成本显示保持基础价，也不要用错的倍率。
 */
export function parseBillingExpr(expr: string | null | undefined): ParsedBillingExpr {
  if (typeof expr !== 'string' || expr.trim() === '') {
    return { supported: false, reason: 'empty expression' }
  }
  const questionMark = expr.indexOf('?')
  const condition = questionMark >= 0 ? expr.slice(0, questionMark).trim() : ''
  if (/\blen\b/.test(condition)) {
    return { supported: false, reason: 'tier depends on prompt length (len), which the client schema cannot express' }
  }

  // 收集所有 tier(...) 调用
  const calls: Array<{ name?: string; coefs: BillingCoefs }> = []
  TIER_CALL.lastIndex = 0
  for (let match = TIER_CALL.exec(expr); match; match = TIER_CALL.exec(expr)) {
    const openIndex = expr.indexOf('(', match.index)
    const body = readCallBody(expr, openIndex)
    if (!body) return { supported: false, reason: 'unbalanced tier() call' }
    const parsed = parseTierCall(body.body)
    if (!parsed) return { supported: false, reason: 'tier() arguments are not linear in p/c/cr/cc' }
    calls.push(parsed)
    TIER_CALL.lastIndex = body.end
  }
  if (calls.length === 0) {
    return { supported: false, reason: 'no tier() call found' }
  }
  if (calls.length === 1) {
    return {
      supported: true,
      dimension: 'none',
      base: calls[0]!.coefs,
      ...(calls[0]!.name ? { baseName: calls[0]!.name } : {}),
      windows: [],
    }
  }
  if (calls.length !== 2) {
    return { supported: false, reason: `expected 1 or 2 tier() branches, found ${calls.length}` }
  }

  const { timezone, windows } = parseHourWindows(condition)
  if (windows.length === 0) {
    return { supported: false, reason: 'two-branch expression without a recognised hour() window' }
  }

  // ternary 顺序：`cond ? tier(...) : tier(...)` → 第二个分支是 else（基础价）
  const [peakBranch, baseBranch] = calls as [
    { name?: string; coefs: BillingCoefs },
    { name?: string; coefs: BillingCoefs },
  ]
  const multiplier = ratioOf(peakBranch.coefs, baseBranch.coefs)
  if (multiplier === undefined) {
    return { supported: false, reason: 'tier branches are not a uniform multiple of each other' }
  }
  return {
    supported: true,
    dimension: 'hour',
    ...(timezone ? { timezone } : {}),
    base: baseBranch.coefs,
    ...(baseBranch.name ? { baseName: baseBranch.name } : {}),
    peak: peakBranch.coefs,
    ...(peakBranch.name ? { peakName: peakBranch.name } : {}),
    windows,
    multiplier,
  }
}

/**
 * 经典倍率模型（`billing_mode` 为空的老式配置）→ 系数。
 * 公式经实测校验（glm-5.3-flash：24×0.4×0.25 + 4×0.4×3.5×0.25 = 3.8 → quota 4）。
 */
export function ratioToCoefs(params: {
  modelRatio: number
  completionRatio: number
  cacheRatio?: number
  createCacheRatio?: number
}): BillingCoefs {
  // 只做一次除法/乘法就会带出 1.4000000000000001 这类噪声；保留 6 位足够（价格
  // 本来也只到这个量级），避免把噪声传播到 settings.json。
  const r6 = (x: number) => Number(x.toFixed(6))
  return {
    p: r6(params.modelRatio),
    c: r6(params.modelRatio * params.completionRatio),
    cr: r6(params.modelRatio * (params.cacheRatio ?? params.modelRatio)),
    cc: r6(params.modelRatio * (params.createCacheRatio ?? 0)),
  }
}
