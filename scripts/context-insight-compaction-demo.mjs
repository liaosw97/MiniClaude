#!/usr/bin/env node
/**
 * 压缩前后对比 Demo（一次性验证脚本）
 *
 * 用法：node scripts/context-insight-compaction-demo.mjs <session.jsonl> [--width=64] [--around=10]
 *
 * 目的：把「compaction 删了什么、删了多少、哪些数字实测、哪些估算、哪些没采到」全部画出来。
 * 图例：· 实测(provider usage)｜≈ 估算(字符密度)｜? 未采集(system/tools/附件)｜⚠ 节点集合为近似重建
 */

import { readFileSync } from 'node:fs'

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--'))
const opt = (n, d) => {
  const hit = args.find((a) => a.startsWith(`--${n}=`))
  return hit ? hit.slice(n.length + 3) : d
}
const WIDTH = Number(opt('width', 64))
const AROUND = Number(opt('around', 10))
if (!file) {
  console.error('用法：node scripts/context-insight-compaction-demo.mjs <session.jsonl> [--width=64] [--around=10]')
  process.exit(2)
}

const CJK = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/g
const countChars = (s) => {
  const cjk = ((s || '').match(CJK) || []).length
  return { latin: (s || '').length - cjk, cjk }
}
// §6 口径：latin/4.0 + cjk/1.2
const tok = (s) => {
  const c = countChars(s)
  return Math.ceil(c.latin / 4 + c.cjk / 1.2)
}
const est4 = (s) => Math.ceil((s || '').length / 4)
const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n)))

// 去重：部分网关把 prompt 同时写进 input 与 cache_creation，直接相加会双算
const promptReal = (r) => r.input + r.cacheRead + Math.max(0, (r.cacheWrite ?? 0) - r.input)
const isDoubled = (r) => (r.cacheWrite ?? 0) > 0 && r.cacheWrite === r.input

function textOf(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((b) => (b?.type === 'text' ? b.text : b?.type === 'thinking' ? b.thinking : '')).join('')
}

const entries = readFileSync(file, 'utf8')
  .split(/\r?\n/)
  .filter(Boolean)
  .flatMap((l) => {
    try {
      return [JSON.parse(l)]
    } catch {
      return []
    }
  })

const CAT_CH = { user: 'u', inject: 'i', assistant: 'a', tool: 't' }
const CAT_NAME = { user: '用户消息', inject: '注入/摘要', assistant: '助手回复', tool: '工具结果' }
const nodes = []
const toolNameById = new Map()
const requests = []
const compactions = []
let group = null
let turn = 0

function finalize() {
  if (group) requests.push(group)
  group = null
}

for (const e of entries) {
  if (e.type === 'user') finalize()
  if (e.type === 'system' && (e.subtype === 'compact_boundary' || e.subtype === 'microcompact_boundary')) finalize()

  if (e.type === 'user' || e.type === 'assistant') {
    const content = e.message?.content
    const isResult = Array.isArray(content) && content.some((b) => b?.type === 'tool_result')
    const isMeta = e.isMeta === true
    const isSummary = e.isCompactSummary === true
    if (e.type === 'user' && !isResult && !isMeta) turn++

    let tokens = 0
    let latin = 0
    let cjk = 0
    let chars4 = 0
    let toolName
    if (Array.isArray(content)) {
      for (const b of content) {
        const add = (s) => {
          const c = countChars(s)
          latin += c.latin
          cjk += c.cjk
          chars4 += (s || '').length
        }
        if (b?.type === 'text') { tokens += tok(b.text); add(b.text) }
        else if (b?.type === 'thinking') { tokens += tok(b.thinking); add(b.thinking) }
        else if (b?.type === 'tool_use') {
          toolNameById.set(b.id, b.name)
          const s = `${b.name}${JSON.stringify(b.input ?? '')}`
          tokens += tok(s); add(s); toolName = b.name
        } else if (b?.type === 'tool_result') {
          const txt = textOf(b.content)
          tokens += tok(txt); add(txt); toolName = toolNameById.get(b.tool_use_id)
        } else if (b?.type === 'image') { tokens += 1600; add('x'.repeat(6000)) }
      }
    } else if (typeof content === 'string') {
      tokens += tok(content)
      const c = countChars(content)
      latin += c.latin; cjk += c.cjk; chars4 += content.length
    }

    const cat = isSummary ? 'inject' : e.type === 'assistant' ? 'assistant' : isResult ? 'tool' : isMeta ? 'inject' : 'user'
    nodes.push({
      seq: nodes.length,
      cat,
      tokens,
      tokens4: Math.ceil(chars4 / 4),
      latin,
      cjk,
      uuid: e.uuid,
      short: (e.uuid ?? '').slice(0, 8),
      toolName,
      summary: isSummary,
      gone: null,
      turn,
    })

    if (e.type === 'assistant') {
      const u = e.message?.usage || {}
      const key = e.requestId ?? e.message?.id ?? e.uuid
      if (group && group.key !== key) finalize()
      if (!group) group = { key, seq: nodes.length - 1, turn, prompt: 0, output: 0, cacheRead: 0, input: 0, cacheWrite: 0, msgs: 0 }
      group.msgs++
      group.prompt = Math.max(group.prompt, (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0))
      group.output = Math.max(group.output, u.output_tokens ?? 0)
      group.cacheRead = Math.max(group.cacheRead, u.cache_read_input_tokens ?? 0)
      group.input = Math.max(group.input, u.input_tokens ?? 0)
      group.cacheWrite = Math.max(group.cacheWrite, u.cache_creation_input_tokens ?? 0)
    }
    continue
  }

  if (e.type === 'system' && e.subtype === 'compact_boundary') {
    const meta = e.compactMetadata || {}
    const anchorUuid = meta.logicalParentUuid ?? e.logicalParentUuid ?? null
    const anchorNode = anchorUuid ? nodes.find((n) => n.uuid === anchorUuid) : null
    const live = nodes.filter((n) => n.gone == null)
    const kept = anchorNode ? live.filter((n) => n.seq > anchorNode.seq) : live.slice(-2)
    const archived = []
    for (const n of live) {
      if (kept.includes(n)) continue
      n.gone = nodes.length
      archived.push(n)
    }
    compactions.push({
      seq: nodes.length,
      turn,
      time: e.timestamp,
      preTokens: meta.preTokens ?? 0,
      trigger: meta.trigger ?? '?',
      anchorFound: Boolean(anchorNode),
      anchorUuid,
      archived,
      kept,
    })
  }
}
finalize()

// ---------- 渲染 ----------
const out = []
const push = (s = '') => out.push(s)
const sumTok = (arr) => arr.reduce((n, x) => n + x.tokens, 0)

function stackBar(parts, width) {
  const total = parts.reduce((n, p) => n + p.tokens, 0)
  if (total <= 0) return ' '.repeat(width)
  const cells = new Array(width).fill(' ')
  let cursor = 0
  for (const p of parts) {
    if (p.tokens <= 0) continue
    const w = Math.max(1, Math.round((p.tokens / total) * width))
    const ch = (p.ch ?? '?').repeat(Math.min(w, width - cursor))
    for (let i = 0; i < ch.length; i++) cells[cursor + i] = ch[i]
    cursor += ch.length
    if (cursor >= width) break
  }
  return cells.join('')
}

push(`会话 ${file}`)
push(`条目 ${entries.length}｜节点 ${nodes.length}｜压缩事件 ${compactions.length}｜请求组 ${requests.length}`)
push('')

if (compactions.length === 0) {
  push('本会话无 compaction（请换一个带 compact_boundary 的会话，例如 a9401b80-2c1c-49ce-939a-41686d2f2e25）。')
  console.log(out.join('\n'))
  process.exit(0)
}

for (const [i, c] of compactions.entries()) {
  const liveBefore = [...c.archived, ...c.kept]
  const estBefore = sumTok(liveBefore)
  const estBefore4 = liveBefore.reduce((n, x) => n + x.tokens4, 0)
  const archivedTok = sumTok(c.archived)
  const keptTok = sumTok(c.kept)
  const byCatBefore = new Map()
  for (const n of liveBefore) byCatBefore.set(n.cat, (byCatBefore.get(n.cat) ?? 0) + n.tokens)
  const byCatArchived = new Map()
  for (const n of c.archived) byCatArchived.set(n.cat, (byCatArchived.get(n.cat) ?? 0) + n.tokens)
  const byCatKept = new Map()
  for (const n of c.kept) byCatKept.set(n.cat, (byCatKept.get(n.cat) ?? 0) + n.tokens)

  const cjkShare = liveBefore.reduce((n, x) => n + x.cjk, 0) / Math.max(1, liveBefore.reduce((n, x) => n + x.latin + x.cjk, 0))
  const unaccounted = Math.max(0, c.preTokens - estBefore)
  const gapAfterDensity = Math.max(0, c.preTokens - estBefore4)

  // 压缩后：紧邻的摘要节点 + 之后的节点（取到下一个压缩或会话末尾，只统计“新增”）
  const after = nodes.filter((n) => n.seq >= c.seq)
  const summaryNode = after.find((n) => n.summary)
  const postSeqs = after.filter((n) => n.seq > c.seq && !n.summary)
  const postTok = sumTok(postSeqs)
  const byCatAfter = new Map()
  for (const n of after) byCatAfter.set(n.cat, (byCatAfter.get(n.cat) ?? 0) + n.tokens)

  const beforeParts = [
    ...['user', 'inject', 'assistant', 'tool'].map((k) => ({ tokens: byCatBefore.get(k) ?? 0, ch: CAT_CH[k] })),
    { tokens: unaccounted, ch: '?' },
  ]
  const afterParts = [
    ...['user', 'inject', 'assistant', 'tool'].map((k) => ({ tokens: byCatAfter.get(k) ?? 0, ch: CAT_CH[k] })),
    { tokens: Math.max(0, (requests.find((r) => r.seq >= c.seq && r.prompt > 0)?.prompt ?? 0) - sumTok(after)), ch: '?' },
  ]

  push(`━━━ 压缩点 #${i + 1}｜turn ${c.turn}｜${c.time} ━━━`)
  push(`trigger ${c.trigger}｜preTokens ${fmt(c.preTokens)} ·（provider 实测，压缩前上下文总量）`)
  push(`回滚锚点 logicalParentUuid: ${c.anchorFound ? `${c.anchorUuid.slice(0, 8)}（命中节点 #${liveBefore.find((n) => n.uuid === c.anchorUuid)?.seq}）·` : '缺失 → 启发式 keep last 2 ⚠'}`)
  push('')
  push('【压缩前 surface（节点估算）】')
  push(`  ${stackBar(beforeParts, WIDTH)}`)
  push(`  ${'u'.padEnd(1)}用户 ${fmt(byCatBefore.get('user') ?? 0)} ｜ i注入 ${fmt(byCatBefore.get('inject') ?? 0)} ｜ a助手 ${fmt(byCatBefore.get('assistant') ?? 0)} ｜ t工具 ${fmt(byCatBefore.get('tool') ?? 0)} ｜ ?未采集 ${fmt(unaccounted)}`)
  push(`  合计 ≈${fmt(estBefore)}（按 §6 密度 latin/4+cjk/1.2）｜按 4.0 平算 ≈${fmt(estBefore4)}｜CJK 占比 ${(cjkShare * 100).toFixed(1)}%`)
  push('')
  push('【压缩后 surface（摘要 + 后续新增）】')
  push(`  ${stackBar(afterParts, WIDTH)}`)
  push(`  u用户 ${fmt(byCatAfter.get('user') ?? 0)} ｜ i摘要+注入 ${fmt(byCatAfter.get('inject') ?? 0)} ｜ a助手 ${fmt(byCatAfter.get('assistant') ?? 0)} ｜ t工具 ${fmt(byCatAfter.get('tool') ?? 0)}`)
  push(`  摘要节点：${summaryNode ? `#${summaryNode.seq} uuid ${summaryNode.short} ≈${fmt(summaryNode.tokens)} tokens` : '未找到 isCompactSummary 节点 ⚠'}`)
  push('')
  push('【删了什么（archive 视图）】')
  push(`  ${stackBar([...['user', 'inject', 'assistant', 'tool'].map((k) => ({ tokens: byCatArchived.get(k) ?? 0, ch: CAT_CH[k] })), { tokens: unaccounted, ch: '?' }], WIDTH)}`)
  push(`  被删 ${c.archived.length} 节点 ≈${fmt(archivedTok)} ｜保留 ${c.kept.length} 节点 ≈${fmt(keptTok)} ⚠（节点集合为近似重建）`)
  push('')
  push('  类别        before      被删       保留')
  for (const k of ['user', 'inject', 'assistant', 'tool']) {
    push(`  ${CAT_NAME[k].padEnd(6)} ${fmt(byCatBefore.get(k) ?? 0).padStart(9)} ${fmt(byCatArchived.get(k) ?? 0).padStart(9)} ${fmt(byCatKept.get(k) ?? 0).padStart(9)}`)
  }
  push('')
  push('  被删节点 Top 10（可点击还原 -> Browser 的历史请求）')
  const topArchived = [...c.archived].sort((a, b) => b.tokens - a.tokens).slice(0, 10)
  for (const n of topArchived) {
    push(`    #${String(n.seq).padStart(4)} ${n.cat.padEnd(9)} ≈${fmt(n.tokens).padStart(8)}  ${n.toolName ? n.toolName.padEnd(8) : ''.padEnd(8)} ${n.short}`)
  }
  const rest = c.archived.length - topArchived.length
  if (rest > 0) push(`    … 其余 ${rest} 个节点 ≈${fmt(archivedTok - sumTok(topArchived))}`)
  push('')
  push('【差额归因：preTokens 与实际能算出的量】')
  push(`  preTokens（实测）          ${fmt(c.preTokens)}`)
  push(`  消息层估算（§6 密度）      ${fmt(estBefore)}   偏差 ${(((estBefore - c.preTokens) / c.preTokens) * 100).toFixed(1)}%`)
  push(`  消息层估算（4.0 平算）      ${fmt(estBefore4)}   偏差 ${(((estBefore4 - c.preTokens) / c.preTokens) * 100).toFixed(1)}%`)
  push(`  未采集（system+tools+附件） ${fmt(unaccounted)}   占 preTokens ${((unaccounted / c.preTokens) * 100).toFixed(1)}%  ?`)
  push(`  参考：另一会话实测 system 7.3k + tools 26.6k ≈ 34k，仅能解释差额的 ${((34e3 / Math.max(1, unaccounted)) * 100).toFixed(0)}%`)
  push(`  剩余需归因：中文密度、未落盘的 attachment、tool_result 预览截断、hook/memory 注入`)
  push('')

  // 附近请求时间线
  const idx = requests.findIndex((r) => r.seq >= c.seq)
  const from = Math.max(0, idx - AROUND)
  const to = Math.min(requests.length, idx + AROUND)
  const window = requests.slice(from, to).filter((r) => !(r.prompt === 0 && r.output === 0))
  const maxP = Math.max(1, ...window.map((r) => promptReal(r)))
  push(`【压缩前后 ±${AROUND} 请求（去重后 prompt ·；⚠ = input==cache_creation 双算）】`)
  for (const r of window) {
    if (r.seq >= c.seq && idx >= 0 && requests[idx] === r) push(`  ${' '.repeat(10)}▼ compaction（preTokens ${fmt(c.preTokens)}）`)
    const v = promptReal(r)
    const w = Math.max(1, Math.round((v / maxP) * (WIDTH - 12)))
    push(
      `  #${String(r.seq).padStart(4)} t${String(r.turn).padStart(2)} ${'█'.repeat(w).padEnd(WIDTH - 12)} ${fmt(v).padStart(7)}${isDoubled(r) ? ' ⚠' : ' '}  [in ${fmt(r.input)} / cr ${fmt(r.cacheRead)} / cw ${fmt(r.cacheWrite)}｜原报 ${fmt(r.prompt)}]`,
    )
  }
  const winDoubled = window.filter(isDoubled).length
  push('')
  push('【usage 分桶异常（直接影响阈值与占用率）】')
  push(`  本窗口 ${winDoubled}/${window.length} 个请求 input == cache_creation（vendor 双写）`)
  const lastBefore = [...requests].reverse().find((r) => r.seq <= c.seq && r.prompt > 0)
  if (lastBefore) {
    push(`  压缩触发请求 #${lastBefore.seq}：原报 prompt ${fmt(lastBefore.prompt)} → 去重后 ${fmt(promptReal(lastBefore))}`)
    push(`  → preTokens ${fmt(c.preTokens)} 是双算值（虚高 ${(c.preTokens / Math.max(1, promptReal(lastBefore))).toFixed(2)}x）；真实压缩前上下文 ≈ ${fmt(promptReal(lastBefore))}`)
    push(`  → 若上下文窗口 1M，真实占用率 ≈ ${((promptReal(lastBefore) / 1e6) * 100).toFixed(0)}%，而 getTokenCountFromUsage 看到 ${((c.preTokens / 1e6) * 100).toFixed(0)}% → 压缩提前触发`)
  }
  push('')
  push('【开启 light 采集后会变成什么（预期）】')
  push('  system/tools 每请求指纹  →  ? 变 ·（差额 −34k 量级，且能拆到每个工具）')
  push('  每请求 usage（已有）     →  总量 ·（保持）')
  push('  消息节点分类            →  ≈（分类占比仍估算，但按 usage 锚定后总和精确）')
  push('  attachment / hook 注入   →  仍缺 ?（需新增落盘点，M0 §3 缺口表）')
  push('')
}

push('图例：u 用户 ｜ i 注入/摘要 ｜ a 助手 ｜ t 工具结果 ｜ ? 未采集 ｜ · 实测 ｜ ≈ 估算 ｜ ⚠ 近似节点集合')
console.log(out.join('\n'))
