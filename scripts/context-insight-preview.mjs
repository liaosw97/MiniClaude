#!/usr/bin/env node
/**
 * 一次性验证脚本 v2：近似重建上下文时间线 + 与 trace 精确基线对比
 *
 * 用法：
 *   node scripts/context-insight-preview.mjs <session.jsonl> [--trace=<trace.jsonl>] [--width=48] [--limit=40]
 *
 * 回答：
 *  1) 只用 transcript（无 trace）能否近似出每请求 prompt 大小与组成？误差分布如何？
 *  2) 补上 trace 里的 system/tools（即 light 采集的收益）后误差降到多少？
 *  3) compaction 两种回滚策略哪个可用；文件/命令/prune 事件能抽出多少。
 */

import { readFileSync, existsSync, createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { basename, dirname, join } from 'node:path'

const args = process.argv.slice(2)
const file = args.find((a) => !a.startsWith('--'))
const opt = (name, dflt) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : dflt
}
const WIDTH = Number(opt('width', 48))
const LIMIT = Number(opt('limit', 40))
const tracePath = opt('trace', null)
if (!file) {
  console.error('用法：node scripts/context-insight-preview.mjs <session.jsonl> [--trace=<trace.jsonl>] [--width=48] [--limit=40]')
  process.exit(2)
}

const CHARS_PER_TOKEN = 4
const est = (s) => Math.ceil((s || '').length / CHARS_PER_TOKEN)
const CJK_RE = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uff00-\uffef]/g
const countChars = (s) => {
  const str = s || ''
  const cjk = (str.match(CJK_RE) || []).length
  return { latin: str.length - cjk, cjk }
}
const jsonEst = (v) => {
  if (v == null) return 0
  try {
    return est(typeof v === 'string' ? v : JSON.stringify(v))
  } catch {
    return 0
  }
}
const fmt = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(Math.round(n)))
const pct = (x) => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`

function textOfContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let out = ''
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text') out += b.text ?? ''
    else if (b.type === 'thinking') out += b.thinking ?? ''
  }
  return out
}

function blockStats(content) {
  const st = { text: 0, thinking: 0, toolUse: 0, toolResult: 0, image: 0, toolIds: [], toolCalls: [], chars: 0, latin: 0, cjk: 0 }
  const add = (s) => {
    const c = countChars(s)
    st.latin += c.latin
    st.cjk += c.cjk
    st.chars += (s || '').length
  }
  if (typeof content === 'string') {
    st.text += est(content)
    add(content)
    return st
  }
  if (!Array.isArray(content)) return st
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text') {
      st.text += est(b.text)
      add(b.text)
    } else if (b.type === 'thinking') {
      st.thinking += est(b.thinking)
      add(b.thinking)
    } else if (b.type === 'tool_use') {
      st.toolUse += est(b.name) + jsonEst(b.input)
      add(`${b.name ?? ''}${JSON.stringify(b.input ?? '')}`)
      st.toolIds.push(b.id)
      st.toolCalls.push({ id: b.id, name: b.name, input: b.input })
    } else if (b.type === 'tool_result') {
      const txt = textOfContent(b.content)
      st.toolResult += est(txt)
      add(txt)
      st.toolIds.push(b.tool_use_id)
    } else if (b.type === 'image') {
      st.image += 1600
      st.latin += 6000
      st.chars += 6000
    }
  }
  return st
}

// ---------- trace：流式采样多条 request，取 system/tools 真实体积 ----------
async function* streamLines(path) {
  const rl = createInterface({ input: createReadStream(path, 'utf8'), crlfDelay: Infinity })
  try {
    for await (const line of rl) yield line
  } finally {
    rl.close()
  }
}

async function readTraceSamples(path, n) {
  let total = 0
  for await (const line of streamLines(path)) if (line.includes('"type":"request"')) total++
  const k = total === 0 ? 1 : Math.max(1, Math.ceil(total / n))
  const samples = []
  let i = -1
  for await (const line of streamLines(path)) {
    if (!line.includes('"type":"request"')) continue
    i++
    if (i % k !== 0) continue
    try {
      const rec = JSON.parse(line)
      samples.push({ index: i, ...normalizeBody(rec?.data?.body) })
    } catch {
      continue
    }
  }
  return { total, samples }
}

function normalizeBody(body) {
  const out = { system: '', tools: [], toolsTokens: 0, systemTokens: 0, shape: 'unknown', messageCount: 0 }
  if (!body) return out
  const msgs = Array.isArray(body.messages) ? body.messages : []
  out.messageCount = msgs.length
  if (typeof body.system === 'string') {
    out.system = body.system
    out.shape = 'anthropic'
  } else if (Array.isArray(body.system)) {
    out.system = body.system.map((b) => b?.text ?? '').join('')
    out.shape = 'anthropic'
  } else if (msgs[0]?.role === 'system') {
    out.system = textOfContent(msgs[0].content)
    out.shape = 'openai'
  }
  out.systemTokens = est(out.system)
  const tools = Array.isArray(body.tools) ? body.tools : []
  out.tools = tools.map((t) => ({
    name: t?.name ?? t?.function?.name ?? '?',
    tokens: jsonEst(t),
    shape: t?.function ? 'openai' : 'anthropic',
  }))
  out.toolsTokens = out.tools.reduce((n, t) => n + t.tokens, 0)
  return out
}

// ---------- 解析 transcript ----------
const raw = readFileSync(file, 'utf8').split(/\r?\n/)
const entries = []
let bad = 0
for (const line of raw) {
  if (!line.trim()) continue
  try {
    entries.push(JSON.parse(line))
  } catch {
    bad++
  }
}

const sessionId = basename(file, '.jsonl')
const projectDir = dirname(file)
const toolResultsDir = join(projectDir, sessionId, 'tool-results')

const nodes = []
let nodeSeq = 0
const requests = []
const events = []
const fileOps = new Map()
const commands = new Map()
const resultById = new Map()
const replacements = []
const nodeByRef = new Map()
let turn = 0
let step = 0
let lastModel = null
let totalMessageChars = 0
const compactionReports = []

// 一次 API 响应在 openai 适配层会被拆成多条 assistant 消息（thinking / tool_use / text 各一条），
// 因此「请求」必须按 requestId 分组，而不是按消息条数。
let group = null
function finalizeGroup() {
  if (!group) return
  const g = group
  group = null
  requests.push({
    seq: g.seq,
    lastSeq: nodeSeq - 1,
    turn: g.turn,
    step: g.step,
    model: g.model,
    prompt: g.prompt,
    output: g.output,
    input: g.input,
    cacheRead: g.cacheRead,
    cacheWrite: g.cacheWrite,
    surfaceTokens: g.surfaceTokens,
    surfaceChars: g.surfaceChars,
    surfaceLatin: g.surfaceLatin,
    surfaceCjk: g.surfaceCjk,
    msgs: g.msgs,
    msgsAt: nodes.length,
    synthetic: g.model === '<synthetic>',
  })
}

for (const e of entries) {
  const t = e.type
  if (t === 'user') finalizeGroup()
  if (t === 'system' && (e.subtype === 'compact_boundary' || e.subtype === 'microcompact_boundary')) finalizeGroup()
  if (t === 'content-replacement') finalizeGroup()
  if (t === 'user' || t === 'assistant') {
    const st = blockStats(e.message?.content)
    const isToolResult = Array.isArray(e.message?.content) && e.message.content.some((b) => b?.type === 'tool_result')
    const isSummary = e.isCompactSummary === true
    const isMeta = e.isMeta === true
    if (t === 'user' && !isToolResult && !isMeta) turn++

    if (t === 'assistant') {
      const u = e.message?.usage || {}
      const model = e.message?.model ?? lastModel ?? '?'
      const prompt = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
      const output = u.output_tokens ?? 0
      const key = e.requestId ?? e.message?.id ?? e.uuid ?? `msg-${nodeSeq}`
      if (group && (group.key !== key || (group.model === '<synthetic>') !== (model === '<synthetic>'))) finalizeGroup()
      if (!group) {
        group = {
          key,
          model,
          seq: nodeSeq,
          turn,
          step: ++step,
          prompt: 0,
          output: 0,
          input: 0,
          cacheRead: 0,
          cacheWrite: 0,
          surfaceTokens: nodes.reduce((n, x) => n + (x.gone == null ? x.tokens : 0), 0),
          surfaceChars: nodes.reduce((n, x) => n + (x.gone == null ? x.chars : 0), 0),
          surfaceLatin: nodes.reduce((n, x) => n + (x.gone == null ? x.latin : 0), 0),
          surfaceCjk: nodes.reduce((n, x) => n + (x.gone == null ? x.cjk : 0), 0),
          msgs: 0,
        }
      }
      group.msgs++
      group.prompt = Math.max(group.prompt, prompt)
      group.output = Math.max(group.output, output)
      group.input = Math.max(group.input, u.input_tokens ?? 0)
      group.cacheRead = Math.max(group.cacheRead, u.cache_read_input_tokens ?? 0)
      group.cacheWrite = Math.max(group.cacheWrite, u.cache_creation_input_tokens ?? 0)
      if (model !== '<synthetic>' && lastModel !== null && model !== lastModel) {
        events.push({ seq: group.seq, kind: 'model', detail: `${lastModel} → ${model}`, turn, step: group.step })
      }
      if (model !== '<synthetic>') lastModel = model
      const evSeq = group.seq
      for (const c of st.toolCalls) {
        toolUseByIdSet(c)
        const name = c.name
        const input = c.input || {}
        if (name === 'Task' || name === 'Agent') {
          events.push({ seq: evSeq, kind: 'agent', detail: input.subagent_type || input.description || 'agent', turn, step: group.step })
        }
        if (name === 'Bash') {
          const program = naiveProgram(String(input.command ?? ''))
          const rec = commands.get(program) ?? { n: 0, ids: [] }
          rec.n++
          rec.ids.push(c.id)
          commands.set(program, rec)
        }
        if (name === 'Read' || name === 'Write' || name === 'Edit' || name === 'Grep' || name === 'Glob') {
          const path = input.file_path || input.path || input.pattern || '?'
          const rec = fileOps.get(path) ?? { read: 0, write: 0, edit: 0, search: 0, added: 0, removed: 0, ids: [] }
          if (name === 'Read') rec.read++
          if (name === 'Write') {
            rec.write++
            rec.added += String(input.content ?? '').split('\n').length
          }
          if (name === 'Edit') {
            rec.edit++
            rec.added += String(input.new_string ?? '').split('\n').length
            rec.removed += String(input.old_string ?? '').split('\n').length
          }
          if (name === 'Grep' || name === 'Glob') rec.search++
          rec.ids.push(c.id)
          fileOps.set(path, rec)
        }
      }
    }

    const node = {
      seq: nodeSeq++,
      cat: isSummary ? 'inject' : t === 'assistant' ? 'assistant' : isToolResult ? 'tool' : isMeta ? 'inject' : 'user',
      tokens: st.text + st.thinking + st.toolUse + st.toolResult + st.image,
      chars: st.chars,
      latin: st.latin,
      cjk: st.cjk,
      uuid: e.uuid,
      gone: null,
    }
    nodes.push(node)
    if (e.uuid) nodeByRef.set(e.uuid, node)
    for (const id of st.toolIds) if (id) nodeByRef.set(id, node)
    totalMessageChars += st.chars
    if (isToolResult) for (const b of e.message.content) if (b?.type === 'tool_result') resultById.set(b.tool_use_id, b)
    if (isSummary) events.push({ seq: node.seq, kind: 'inject', detail: 'compact-summary', turn, step })
    continue
  }

  if (t === 'system' && e.subtype === 'compact_boundary') {
    const meta = e.compactMetadata || {}
    const anchor = meta.logicalParentUuid ?? e.logicalParentUuid ?? null
    const anchorNode = anchor ? nodeByRef.get(anchor) : null
    const live = nodes.filter((n) => n.gone == null)
    const mode = anchorNode ? 'anchor(logicalParentUuid)' : 'heuristic(keep last 2)'
    const kept = anchorNode ? live.filter((n) => n.seq > anchorNode.seq) : live.slice(-2)
    let goneTokens = 0
    let goneCount = 0
    for (const n of live) {
      if (kept.includes(n)) continue
      n.gone = nodeSeq
      goneTokens += n.tokens
      goneCount++
    }
    compactionReports.push({ mode, preTokens: meta.preTokens ?? 0, goneTokens, goneCount, kept: kept.length, anchor: !!anchorNode })
    events.push({ seq: nodeSeq, kind: 'compact', detail: `${mode} preTokens=${fmt(meta.preTokens ?? 0)} archived≈${fmt(goneTokens)} (${goneCount} nodes)`, turn, step })
    continue
  }

  if (t === 'system' && e.subtype === 'microcompact_boundary') {
    const m = e.microcompactMetadata || {}
    events.push({ seq: nodeSeq, kind: 'prune', detail: `microcompact saved=${fmt(m.tokensSaved ?? 0)} cleared=${(m.compactedToolIds ?? []).length}`, turn, step })
    continue
  }

  if (t === 'content-replacement') {
    for (const r of e.replacements ?? []) {
      replacements.push(r)
      const node = nodeByRef.get(r.toolUseId)
      if (!node) continue
      const stub = est(r.replacement)
      const lost = !existsSync(join(toolResultsDir, `${r.toolUseId}.txt`))
      const old = node.tokens
      node.tokens = stub
      events.push({ seq: node.seq, kind: 'prune', detail: `replaced ≈${fmt(old)}→${fmt(stub)} originalLost=${lost}`, turn, step })
    }
  }
}

function toolUseByIdSet(c) {
  // 保留扩展位；当前仅命令/文件需要 id
  void c
}
finalizeGroup()

function naiveProgram(cmd) {
  const first = cmd.trim().split(/[\s|;&]+/)[0] || '?'
  return first.replace(/^\.\//, '')
}

// ---------- 渲染 ----------
const out = []
const push = (s = '') => out.push(s)

const realReqs = requests.filter((r) => !r.synthetic && !(r.prompt === 0 && r.output === 0))
const syntheticReqs = requests.filter((r) => r.synthetic)
const zeroReqs = requests.filter((r) => !r.synthetic && r.prompt === 0 && r.output === 0)
const sum = (f) => realReqs.reduce((n, r) => n + f(r), 0)

push(`会话   ${file}`)
if (tracePath) push(`trace  ${tracePath}（采样 ${opt('trace-samples', 6)} 条 request）`)
push(`条目   ${entries.length}（解析失败 ${bad}）｜请求 ${requests.length}（有效 ${realReqs.length} / synthetic ${syntheticReqs.length} / 零 usage ${zeroReqs.length}）｜turns ${turn}｜节点 ${nodes.length}`)

const totalPrompt = sum((r) => r.prompt)
const totalOut = sum((r) => r.output)
const totalRead = sum((r) => r.cacheRead)
const totalWrite = sum((r) => r.cacheWrite)
const totalUncached = sum((r) => r.input)
const hitRate = totalRead + totalWrite + totalUncached > 0 ? totalRead / (totalRead + totalWrite + totalUncached) : 0
push('')
push('【总量】')
push(`  prompt ${fmt(totalPrompt)}（uncached ${fmt(totalUncached)} / cacheRead ${fmt(totalRead)} / cacheWrite ${fmt(totalWrite)}）`)
push(`  output ${fmt(totalOut)}｜cache 命中率 ${(hitRate * 100).toFixed(1)}%`)

// trace 基线
let base = { systemTokens: 0, toolsTokens: 0, system: '', tools: [], shape: '-', messageCount: 0 }
let traceSamples = []
let traceTotal = 0
if (tracePath) {
  if (!existsSync(tracePath)) {
    push('  ✗ trace 文件不存在')
  } else {
    const read = await readTraceSamples(tracePath, Number(opt('trace-samples', 6)))
    traceSamples = read.samples
    traceTotal = read.total
    base = traceSamples[0] ?? base
    push('')
    push('【trace 基线（采样）】')
    push(`  trace 请求总数 ${traceTotal}｜采样 ${traceSamples.length} 条（按 messageCount 最近匹配）`)
    push(`  首条：${base.shape}｜system ${fmt(base.systemTokens)} tokens（${base.system.length} 字符）｜tools ${base.tools.length} 个 / ${fmt(base.toolsTokens)} tokens｜messages ${base.messageCount}`)
    const topTools = [...base.tools].sort((a, b) => b.tokens - a.tokens).slice(0, 5)
    push(`  最大工具：${topTools.map((t) => `${t.name} ${fmt(t.tokens)}`).join('  ')}`)
    const sysRange = traceSamples.map((s) => s.systemTokens)
    const toolRange = traceSamples.map((s) => s.toolsTokens)
    push(`  system 采样范围 ${fmt(Math.min(...sysRange))}~${fmt(Math.max(...sysRange))}｜tools ${fmt(Math.min(...toolRange))}~${fmt(Math.max(...toolRange))}`)
  }
}

// 近似度分布
if (realReqs.length > 0) {
  const devOf = (r, extra) => (r.surfaceTokens + extra - r.prompt) / r.prompt
  const devMsg = realReqs.map((r) => devOf(r, 0)).sort((a, b) => a - b)
  const devAll = realReqs.map((r) => devOf(r, base.systemTokens + base.toolsTokens)).sort((a, b) => a - b)
  const nearest = (r) => {
    if (traceSamples.length === 0) return { systemTokens: 0, toolsTokens: 0 }
    let best = traceSamples[0]
    let bd = Infinity
    for (const s of traceSamples) {
      const d = Math.abs((s.messageCount || 0) - (r.msgsAt || 0))
      if (d < bd) {
        bd = d
        best = s
      }
    }
    return best
  }
  const devLight = realReqs.map((r) => {
    const s = nearest(r)
    return devOf(r, s.systemTokens + s.toolsTokens)
  }).sort((a, b) => a - b)
  const extraOf = (r) => {
    const s = nearest(r)
    return s.systemTokens + s.toolsTokens
  }
  const cjkShare = realReqs.reduce((n, r) => n + r.surfaceCjk, 0) / Math.max(1, realReqs.reduce((n, r) => n + r.surfaceChars, 0))
  const modelDev = (fn) => realReqs.map((r) => (fn(r) + extraOf(r) - r.prompt) / r.prompt).sort((a, b) => a - b)
  const m1 = modelDev((r) => r.surfaceTokens)
  const m2 = modelDev((r) => Math.ceil(r.surfaceLatin / 4 + r.surfaceCjk * 1.0))
  const m3 = modelDev((r) => Math.ceil(r.surfaceLatin / 3.6 + r.surfaceCjk * 1.3))
  const m4 = modelDev((r) => Math.ceil(r.surfaceLatin / 3.8 + r.surfaceCjk * 1.2))
  const median = (a) => a[Math.floor(a.length / 2)]
  const within = (a, lim) => a.filter((x) => Math.abs(x) <= lim).length
  const bins = (a) => {
    const b = { '≤-40%': 0, '-40..-20%': 0, '-20..20%': 0, '20..40%': 0, '>40%': 0 }
    for (const x of a) {
      if (x <= -0.4) b['≤-40%']++
      else if (x <= -0.2) b['-40..-20%']++
      else if (x <= 0.2) b['-20..20%']++
      else if (x <= 0.4) b['20..40%']++
      else b['>40%']++
    }
    return b
  }
  push('')
  push('【近似度｜A 仅 transcript｜B 会话级 system+tools 基线｜C 每请求 light 指纹（采样模拟）】')
  push(`  A 中位偏差 ${pct(median(devMsg))}｜|偏差|≤20% ${within(devMsg, 0.2)}/${devMsg.length}（${Math.round((within(devMsg, 0.2) / devMsg.length) * 100)}%）`)
  push(`  B 中位偏差 ${pct(median(devAll))}｜|偏差|≤20% ${within(devAll, 0.2)}/${devAll.length}（${Math.round((within(devAll, 0.2) / devAll.length) * 100)}%）`)
  if (traceSamples.length > 0) {
    push(`  C 中位偏差 ${pct(median(devLight))}｜|偏差|≤20% ${within(devLight, 0.2)}/${devLight.length}（${Math.round((within(devLight, 0.2) / devLight.length) * 100)}%）`)
  }
  const bA = bins(devMsg)
  const bB = bins(devAll)
  push(`  分布 A：${Object.entries(bA).map(([k, v]) => `${k} ${v}`).join(' | ')}`)
  push(`  分布 B：${Object.entries(bB).map(([k, v]) => `${k} ${v}`).join(' | ')}`)
  if (traceSamples.length > 0) {
    const bC = bins(devLight)
    push(`  分布 C：${Object.entries(bC).map(([k, v]) => `${k} ${v}`).join(' | ')}`)
  }
  push('')
  push(`【token 密度模型（CJK 占比 ${(cjkShare * 100).toFixed(1)}%）】`)
  push(`  密度 A 全按 4.0 字/token（现状）：中位 ${pct(median(m1))}｜±20% ${within(m1, 0.2)}/${m1.length}`)
  push(`  密度 B latin/4.0 + cjk/1.0      ：中位 ${pct(median(m2))}｜±20% ${within(m2, 0.2)}/${m2.length}`)
  push(`  密度 C latin/3.6 + cjk/1.3      ：中位 ${pct(median(m3))}｜±20% ${within(m3, 0.2)}/${m3.length}`)
  push(`  密度 D latin/3.8 + cjk/1.2（两会话折中）：中位 ${pct(median(m4))}｜±20% ${within(m4, 0.2)}/${m4.length}`)
  let best = null
  for (let ld = 3.4; ld <= 4.61; ld += 0.2) {
    for (let cd = 0.9; cd <= 1.61; cd += 0.1) {
      const d = realReqs.map((r) => (Math.ceil(r.surfaceLatin / ld + r.surfaceCjk / cd) + extraOf(r) - r.prompt) / r.prompt)
      d.sort((a, b) => a - b)
      const med = Math.abs(median(d))
      const w = within(d, 0.2)
      if (!best || med < best.med || (med === best.med && w > best.w)) best = { ld: Number(ld.toFixed(1)), cd: Number(cd.toFixed(1)), med, w }
    }
  }
  if (best) push(`  拟合最优：latin/${best.ld} + cjk/${best.cd} → 中位 ${pct(median(modelDev((r) => Math.ceil(r.surfaceLatin / best.ld + r.surfaceCjk / best.cd))))}｜±20% ${best.w}/${realReqs.length}`)
  const charsPerToken = sum((r) => r.surfaceChars) / Math.max(1, sum((r) => r.surfaceTokens))
  push(`  估算等效 ${charsPerToken.toFixed(2)} 字符/token（当前脚本按 4.0 计）`)

  const worst = [...realReqs].sort((a, b) => Math.abs(devOf(b, 0)) - Math.abs(devOf(a, 0))).slice(0, 5)
  push('')
  push('【偏差最大的 5 个请求】')
  for (const r of worst) {
    push(`  #${String(r.seq).padStart(4)} actual ${fmt(r.prompt).padStart(7)}  estMsg ${fmt(r.surfaceTokens).padStart(7)}  dev ${pct(devOf(r, 0)).padStart(7)}  chars ${fmt(r.surfaceChars)}`)
  }
}

// 时间线
push('')
push('【Context Timeline｜实际 usage（? = 零 usage / synthetic 已跳过）】')
const shown = realReqs.length > LIMIT ? realReqs.filter((_, i) => i % Math.ceil(realReqs.length / LIMIT) === 0) : realReqs
const maxPrompt = Math.max(1, ...shown.map((r) => r.prompt))
const compactEvents = events.filter((e) => e.kind === 'compact')
let ci = 0
for (const r of shown) {
  while (ci < compactEvents.length && compactEvents[ci].seq <= r.seq) {
    const e = compactEvents[ci++]
    push(`  ${' '.repeat(12)}▼ compact: ${e.detail}`)
  }
  const w = Math.max(1, Math.round((r.prompt / maxPrompt) * WIDTH))
  push(`  #${String(r.seq).padStart(4)} t${String(r.turn).padStart(2)} ${'█'.repeat(w)}${' '.repeat(WIDTH - w)} ${fmt(r.prompt).padStart(7)}`)
}
while (ci < compactEvents.length) push(`  ${' '.repeat(12)}▼ compact: ${compactEvents[ci++].detail}`)
if (shown.length !== realReqs.length) push(`  …（有效请求 ${realReqs.length} 个，仅显示 ${shown.length} 个）`)

push('')
push('【Compaction 回滚】')
if (compactionReports.length === 0) push('  （本会话无 compaction）')
compactionReports.forEach((c, i) =>
  push(`  #${i + 1} ${c.mode} anchor=${c.anchor ? 'yes' : 'no'}｜preTokens ${fmt(c.preTokens)}｜archived≈${fmt(c.goneTokens)}｜${c.goneCount} nodes｜kept ${c.kept}`),
)

push('')
push('【事件统计】')
const byKind = new Map()
for (const e of events) byKind.set(e.kind, (byKind.get(e.kind) ?? 0) + 1)
push(`  ${[...byKind].map(([k, n]) => `${k}=${n}`).join('  ') || '无'}`)
for (const e of events.slice(0, 10)) push(`  • ${e.kind.padEnd(7)} ${e.detail}`)

push('')
push('【File Activity｜Top 10】')
const files = [...fileOps.entries()].sort((a, b) => b[1].read + b[1].edit + b[1].write + b[1].search - (a[1].read + a[1].edit + a[1].write + a[1].search))
for (const [p, r] of files.slice(0, 10)) push(`  R${r.read} W${r.write} E${r.edit} S${r.search}  +${r.added}/-${r.removed}  ${p}`)
if (files.length === 0) push('  （无）')

push('')
push('【Command Executions｜Top 10】')
const cmds = [...commands.entries()].sort((a, b) => b[1].n - a[1].n)
for (const [p, r] of cmds.slice(0, 10)) {
  let errors = 0
  for (const id of r.ids) if (resultById.get(id)?.is_error) errors++
  push(`  ${String(r.n).padStart(3)}x  错误 ${errors}  ${p}`)
}
if (cmds.length === 0) push('  （无）')

push('')
push('【Prune】')
push(`  content-replacement ${replacements.length} 条${replacements.length ? '' : '（未触发）'}`)

console.log(out.join('\n'))
