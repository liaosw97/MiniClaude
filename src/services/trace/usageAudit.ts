/**
 * usage audit: scan local transcripts for token-bucket anomalies.
 *
 * Covers:
 *  1) input_tokens == cache_creation_input_tokens AND nested cache_creation.ephemeral_*
 *     both zero  (legacy adapter mirrored the prompt into creation -> context + cost
 *     doubled). 判定复用 `utils/usageBuckets.ts#isCacheCreationOverlapped`，不在这里
 *     另写一份。
 *  2) usage all-zero / missing                     (OpenAI-compatible stream without usage)
 *  3) one API response split into several assistant messages (needs requestId grouping)
 */

import { createReadStream } from 'fs'
import { readdir, stat } from 'fs/promises'
import { join } from 'path'
import { homedir } from 'os'
import { createInterface } from 'readline'
import { isCacheCreationOverlapped } from '../../utils/usageBuckets.js'

export interface UsageAuditOptions {
  configDir?: string
  limit?: number
  project?: string
  file?: string
  json?: boolean
}

export interface SessionUsageAudit {
  project: string
  sessionId: string
  mtimeMs: number
  assistantMessages: number
  overlapMessages: number
  inflatedPromptTokens: number
  zeroUsageMessages: number
  requestGroups: number
  requestGroupsWithoutUsage: number
}

interface UsageLike {
  input_tokens?: number | null
  output_tokens?: number | null
  cache_creation_input_tokens?: number | null
  cache_read_input_tokens?: number | null
}

function hasAnyUsage(usage: UsageLike | undefined): boolean {
  if (!usage) return false
  return Boolean(
    (usage.input_tokens ?? 0) ||
      (usage.output_tokens ?? 0) ||
      (usage.cache_read_input_tokens ?? 0) ||
      (usage.cache_creation_input_tokens ?? 0),
  )
}

function sessionIdOf(filePath: string): string {
  const parts = filePath.split(/[\\/]/)
  const name = parts[parts.length - 1] ?? filePath
  return name.replace(/\.jsonl$/, '')
}

export async function auditTranscriptFile(
  filePath: string,
  project = '',
  mtimeMs = 0,
): Promise<SessionUsageAudit> {
  const row: SessionUsageAudit = {
    project,
    sessionId: sessionIdOf(filePath),
    mtimeMs,
    assistantMessages: 0,
    overlapMessages: 0,
    inflatedPromptTokens: 0,
    zeroUsageMessages: 0,
    requestGroups: 0,
    requestGroupsWithoutUsage: 0,
  }
  // requestId -> 该组是否至少有一条消息带真实 usage
  const groups = new Map<string, boolean>()
  const rl = createInterface({
    input: createReadStream(filePath, 'utf8'),
    crlfDelay: Infinity,
  })
  try {
    for await (const line of rl) {
      if (!line.includes('"type":"assistant"')) continue
      let entry: any
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      if (entry?.type !== 'assistant') continue
      const usage: UsageLike | undefined = entry?.message?.usage
      row.assistantMessages++
      const has = hasAnyUsage(usage)
      if (!has) {
        row.zeroUsageMessages++
      } else if (usage && isCacheCreationOverlapped(usage)) {
        row.overlapMessages++
        row.inflatedPromptTokens += usage.cache_creation_input_tokens ?? 0
      }
      const key =
        entry?.requestId ??
        entry?.message?.id ??
        entry?.uuid ??
        `anon-${row.assistantMessages}`
      groups.set(key, (groups.get(key) ?? false) || has)
    }
  } finally {
    rl.close()
  }
  row.requestGroups = groups.size
  for (const has of groups.values()) if (!has) row.requestGroupsWithoutUsage++
  return row
}

function configBase(configDir?: string): string {
  return configDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
}

interface TranscriptRef {
  path: string
  project: string
  mtimeMs: number
}

async function collectTranscripts(
  base: string,
  projectFilter?: string,
): Promise<TranscriptRef[]> {
  const projectsDir = join(base, 'projects')
  let dirs: string[]
  try {
    dirs = await readdir(projectsDir)
  } catch {
    return []
  }
  const out: TranscriptRef[] = []
  for (const dir of dirs) {
    if (projectFilter && !dir.includes(projectFilter)) continue
    const dirPath = join(projectsDir, dir)
    let names: string[]
    try {
      names = await readdir(dirPath)
    } catch {
      continue
    }
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue
      const p = join(dirPath, name)
      try {
        const st = await stat(p)
        out.push({ path: p, project: dir, mtimeMs: st.mtimeMs })
      } catch {
        // 文件在扫描中被删除，跳过
      }
    }
  }
  // 最近修改优先，配合 --limit 只审计最新的会话
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs)
}

export interface UsageAuditTotals {
  scanned: number
  sessionsAffected: number
  assistantMessages: number
  overlapMessages: number
  inflatedPromptTokens: number
  zeroUsageMessages: number
  requestGroups: number
  requestGroupsWithoutUsage: number
}

export interface UsageAuditResult {
  rows: SessionUsageAudit[]
  totals: UsageAuditTotals
}

function sumOf(rows: SessionUsageAudit[]): UsageAuditTotals {
  const totals: UsageAuditTotals = {
    scanned: rows.length,
    sessionsAffected: rows.filter((r) => r.overlapMessages > 0).length,
    assistantMessages: 0,
    overlapMessages: 0,
    inflatedPromptTokens: 0,
    zeroUsageMessages: 0,
    requestGroups: 0,
    requestGroupsWithoutUsage: 0,
  }
  for (const r of rows) {
    totals.assistantMessages += r.assistantMessages
    totals.overlapMessages += r.overlapMessages
    totals.inflatedPromptTokens += r.inflatedPromptTokens
    totals.zeroUsageMessages += r.zeroUsageMessages
    totals.requestGroups += r.requestGroups
    totals.requestGroupsWithoutUsage += r.requestGroupsWithoutUsage
  }
  return totals
}

export async function auditUsage(opts: UsageAuditOptions = {}): Promise<UsageAuditResult> {
  if (opts.file) {
    const st = await stat(opts.file).catch(() => null)
    const row = await auditTranscriptFile(opts.file, '', st?.mtimeMs ?? 0)
    return { rows: [row], totals: sumOf([row]) }
  }
  const base = configBase(opts.configDir)
  const files = (await collectTranscripts(base, opts.project)).slice(0, opts.limit ?? 300)
  const rows: SessionUsageAudit[] = []
  for (const f of files) {
    rows.push(await auditTranscriptFile(f.path, f.project, f.mtimeMs))
  }
  return { rows, totals: sumOf(rows) }
}

function fmtTokens(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`
  return String(n)
}

function argValue(args: string[], name: string): string | undefined {
  const eq = args.find((a) => a.startsWith(`--${name}=`))
  if (eq) return eq.slice(name.length + 3)
  const i = args.findIndex((a) => a === `--${name}`)
  if (i >= 0 && args[i + 1] && !args[i + 1]!.startsWith('--')) return args[i + 1]
  return undefined
}

export function renderUsageAudit(result: UsageAuditResult): string {
  const { rows, totals } = result
  const lines: string[] = []
  lines.push('usage audit（transcript）')
  lines.push(
    `扫描 ${totals.scanned} 个会话 · 助手消息 ${totals.assistantMessages} · requestId 分组 ${totals.requestGroups}（无 usage ${totals.requestGroupsWithoutUsage}）`,
  )
  lines.push('')
  const top = [...rows]
    .sort((a, b) => b.inflatedPromptTokens - a.inflatedPromptTokens)
    .slice(0, 20)
  for (const r of top) {
    const name = `${r.project}/${r.sessionId}`.slice(-58).padEnd(58)
    lines.push(
      `${name}  双写 ${String(r.overlapMessages).padStart(5)}/${String(r.assistantMessages).padEnd(5)}  虚增 ${fmtTokens(r.inflatedPromptTokens).padStart(9)}  零usage ${String(r.zeroUsageMessages).padStart(5)}  分组 ${String(r.requestGroups).padStart(4)}(${r.requestGroupsWithoutUsage})`,
    )
  }
  lines.push('')
  lines.push(
    `合计：双写 ${totals.overlapMessages} 条消息 / ${totals.sessionsAffected} 个会话，虚增 prompt ${fmtTokens(totals.inflatedPromptTokens)} tokens`,
  )
  lines.push(`零 usage 消息 ${totals.zeroUsageMessages} 条；requestId 分组无 usage ${totals.requestGroupsWithoutUsage} 组`)
  lines.push('')
  lines.push('说明：双写（input == cache_creation）已由 utils/usageBuckets.ts 自动去重；')
  lines.push('      若上游网关仍双写，建议同时向网关反馈（影响其它客户端）。')
  return lines.join('\n')
}

export async function usageAuditCommand(args: string[]): Promise<void> {
  const limitRaw = argValue(args, 'limit')
  const result = await auditUsage({
    limit: limitRaw ? Number(limitRaw) : undefined,
    project: argValue(args, 'project'),
    file: argValue(args, 'file'),
  })
  if (args.includes('--json')) {
    console.log(JSON.stringify(result, null, 2))
    return
  }
  console.log(renderUsageAudit(result))
}
