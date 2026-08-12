/**
 * Trace 文件扫描 — CLI reindex 与启动期 reindex 共用的唯一实现
 *
 * 语义与 traceStats/traceRecorder 对齐（#1 数据契约、#29 turns=request 记录数、
 * #31 lastTurn/startedAt 续传点、跨日期合并），避免两处 reindex 各自实现产生漂移
 * （历史教训：traceStore.reindex 只处理首个日期文件并用 Object.assign 覆盖扫描值）。
 */

import { join } from 'path'
import type { SessionMetadata } from './types.js'

export interface TraceScanResult {
  /** sessionId → 扫描统计（跨日期已合并） */
  sessions: Map<string, SessionMetadata>
  /** 成功读取的文件数 */
  totalFiles: number
  /** 无法读取或无可解析行的文件数 */
  skippedFiles: number
}

/**
 * 扫描 traces 目录下全部 JSONL，统计会话元数据
 * @param tracesDir traces 根目录（由调用方传入，避免循环依赖）
 */
export async function scanTraceFiles(tracesDir: string): Promise<TraceScanResult> {
  const sessions = new Map<string, SessionMetadata>()
  let totalFiles = 0
  let skippedFiles = 0

  try {
    const { readdir, readFile } = await import('fs/promises')
    const dateDirs = await readdir(tracesDir, { withFileTypes: true })

    for (const dateDir of dateDirs) {
      if (!dateDir.isDirectory()) continue
      const datePath = join(tracesDir, dateDir.name)

      let files: string[]
      try {
        files = await readdir(datePath)
      } catch {
        continue
      }

      for (const file of files) {
        if (!file.endsWith('.jsonl')) continue
        const sessionId = file.replace('.jsonl', '')

        let content: string
        try {
          content = await readFile(join(datePath, file), 'utf-8')
        } catch {
          skippedFiles++
          continue
        }
        const lines = content.trim().split('\n').filter(l => l.trim())
        if (lines.length === 0) {
          skippedFiles++
          continue
        }

        // 单文件统计（坏行跳过，不影响整文件）
        let totalInput = 0
        let totalOutput = 0
        let errorCount = 0
        let requestCount = 0
        let maxTurn = 0
        let firstTs = ''
        let lastTs = ''
        let cacheHits = 0
        let model = 'unknown'

        for (const line of lines) {
          try {
            const parsed = JSON.parse(line)
            // #1: 统一访问路径 data?.normalized_usage || data?.usage
            const usage = parsed?.data?.normalized_usage ?? parsed?.data?.usage
            if (usage) {
              totalInput += usage.input_tokens || 0
              totalOutput += usage.output_tokens || 0
              // #4: 请求命中缓存 = 响应 usage 的 cache_read_input_tokens > 0
              if ((usage.cache_read_input_tokens || 0) > 0) cacheHits++
            }
            // #1: TraceRecord 无 status 字段，错误码在 data.error.statusCode
            const status = parsed?.data?.error?.statusCode
            if (typeof status === 'number' && status >= 400) errorCount++
            if (parsed?.type === 'request') requestCount++
            // #31: lastTurn = 最大 turn（供 initTurnCounter 断点续传）
            const turn = parsed?.data?.turn
            if (typeof turn === 'number' && turn > maxTurn) maxTurn = turn
            if (!firstTs && parsed?.timestamp) firstTs = parsed.timestamp
            if (parsed?.timestamp) lastTs = parsed.timestamp
            if (model === 'unknown') {
              const body = parsed?.data?.body
              if (body?.model) model = body.model
              else if (parsed?.model) model = parsed.model // 广播格式兼容
            }
          } catch {
            // 坏行跳过
          }
        }
        totalFiles++

        // 若整文件无可解析行，视为损坏跳过
        if (!firstTs && !lastTs && model === 'unknown' && requestCount === 0 && totalInput === 0 && totalOutput === 0) {
          skippedFiles++
          continue
        }

        const existing = sessions.get(sessionId)
        if (existing) {
          // 跨日期合并（与 CLI traceReindex 语义一致）
          existing.turns += requestCount
          existing.totalInputTokens += totalInput
          existing.totalOutputTokens += totalOutput
          existing.errors = (existing.errors || 0) + errorCount
          existing.cacheHits = (existing.cacheHits || 0) + cacheHits
          if (maxTurn > (existing.lastTurn || 0)) existing.lastTurn = maxTurn
          if (firstTs && (!existing.startedAt || firstTs < existing.startedAt)) existing.startedAt = firstTs
          if (lastTs > existing.lastActivity) {
            existing.lastActivity = lastTs
            existing.date = dateDir.name
          }
          if (model !== 'unknown' && existing.model === 'unknown') existing.model = model
        } else {
          sessions.set(sessionId, {
            id: sessionId,
            date: dateDir.name,
            model,
            startedAt: firstTs || new Date().toISOString(),
            lastActivity: lastTs || new Date().toISOString(),
            turns: requestCount,
            lastTurn: maxTurn,
            totalInputTokens: totalInput,
            totalOutputTokens: totalOutput,
            errors: errorCount,
            cacheHits,
          })
        }
      }
    }
  } catch {
    // traces 目录不存在或无法读取
  }

  return { sessions, totalFiles, skippedFiles }
}
