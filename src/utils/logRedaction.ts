/**
 * 日志密钥脱敏。
 *
 * 背景（2026-09-04 会话日志）：权限规则与文件快照被原样写入 debug 日志，
 * 其中 `ruleContent` 携带 `KEY="sk-weaviate-…"` 明文，9 处落盘。
 *
 * 设计原则：
 * - 单点接入：只在 logForDebugging 出口调用，覆盖所有日志调用方。
 * - 保守匹配：需要"密钥名 + 分隔符"或已知前缀，长度阈值 12 避免误伤
 *   `token: true` 这类字面量。
 * - 保留前后缀：便于事后排查是哪把 key，但不泄露完整值。
 */

/** 命中长度不足以安全展示前后缀时的占位符 */
const MASK = '***REDACTED***'

/**
 * 保留可识别前后缀的掩码。长度 ≤ 12 一律整体替换，避免前后缀拼出原值。
 */
export function maskSecret(value: string): string {
  if (value.length <= 12) return MASK
  return `${value.slice(0, 6)}…${value.slice(-4)}`
}

/** 被视作"密钥名"的字段（带词边界，避免 monkey / hockey 之类误伤） */
const SECRET_NAME =
  '(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|secret|password|key)'
/** 可选字面反斜杠 + 可选引号（日志中 JSON 转义形态为 KEY=\"…\"） */
const OPEN = '\\\\?["\']?'
const CLOSE = '\\\\?["\']?'

type Rule = { pattern: RegExp; replace: (match: string, ...groups: string[]) => string }

const RULES: Rule[] = [
  {
    // Authorization: Bearer <token>（含 "authorization": "Bearer <token>"）
    pattern: /(\bBearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi,
    replace: (_m, prefix, token) => `${prefix}${maskSecret(token)}`,
  },
  {
    // 密钥名 + 分隔符 + 值，覆盖四种写法：
    //   JSON   "api_key": "xxx"       env   ACCESS_TOKEN=xxx
    //   shell  KEY="xxx"              YAML  secret: xxx
    // 日志中引号可能被转义为 \" —— 由 OPEN/CLOSE 容忍。
    pattern: new RegExp(
      `(${OPEN}\\b${SECRET_NAME}\\b${CLOSE}\\s*[:=]\\s*${OPEN})([A-Za-z0-9._~+/=-]{12,})`,
      'gi',
    ),
    replace: (_m, prefix, value) => `${prefix}${maskSecret(value)}`,
  },
  {
    // 无密钥名时的已知前缀（sk- / sk-ant- / sk-proj- 等）。
    // 放在具名规则之后：整值已被掩码时，掩码中的 `…` 会切断 token 连续段，
    // 因此不会二次套用。
    pattern: /\bsk-[A-Za-z0-9_-]{8,}\b/g,
    replace: match => `sk-${maskSecret(match.slice(3))}`,
  },
]

/**
 * 对任意日志文本做密钥脱敏。幂等：对已脱敏文本再次调用不会继续变形
 * （掩码含 `…`，会切断 token 字符的连续段，使长度阈值不再满足）。
 */
export function redactSecrets(input: string): string {
  if (!input) return input
  let output = input
  for (const rule of RULES) {
    // 重建正则以复位 lastIndex（规则对象在模块级复用）
    const re = new RegExp(rule.pattern.source, rule.pattern.flags)
    output = output.replace(
      re,
      rule.replace as (substring: string, ...args: string[]) => string,
    )
  }
  return output
}
