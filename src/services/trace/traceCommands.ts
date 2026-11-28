/**
 * Trace CLI 命令
 */

import { join, dirname } from 'path'
import { fileURLToPath } from 'url'
import { startTraceServer, openBrowser } from './traceServer.js'
import { listSessions, getSessionTrace, getTraceFilePath, readIndex, writeIndex, repairTraceFile } from './traceStore.js'
import { traceLogger } from './traceLogger.js'
import { usageAuditCommand } from './usageAudit.js'
import { existsSync, readFileSync, writeFileSync } from 'fs'

// ESM 兼容：获取当前模块的 __dirname 等效值
const _dirname = (() => {
  try {
    if (typeof __dirname !== 'undefined' && !__dirname.includes('bundle')) return __dirname
    const binPath = typeof process !== 'undefined' && process.argv[1]
      ? dirname(process.argv[1])
      : null
    if (binPath && binPath !== '.') {
      if (existsSync(join(binPath, 'viewer', 'viewer.html'))) {
        return binPath
      }
      // [spec:trace-recording#trace export 命令同样支持 dist/ 回退]
      const parentDir = join(binPath, '..')
      const distViewerPath = join(parentDir, 'dist', 'viewer', 'viewer.html')
      if (existsSync(distViewerPath)) {
        return join(parentDir, 'dist')
      }
    }
  } catch (e) {
    console.debug('[trace] _dirname fallback check failed:', e);
  }
  return dirname(fileURLToPath(import.meta.url))
})()

export async function traceCommand(args: string[]): Promise<void> {
  const subcommand = args[0]

  switch (subcommand) {
    case 'dashboard':
      await traceDashboard()
      break
    case 'view':
      await traceView(args[1])
      break
    case 'export':
      await traceExportCmd(args)
      break
    case 'clean':
      await traceCleanCmd(args)
      break
    case 'list':
      await traceList()
      break
    case 'stats':
      await traceStatsCmd(args[1])
      break
    case 'usage-audit':
      await usageAuditCommand(args.slice(1))
      break
    case 'reindex':
      await traceReindexCmd()
      break
    case 'repair':
      await traceRepairCmd(args)
      break
    default:
      console.log('Usage: trace <dashboard|view|export|clean|list|stats|usage-audit|reindex|repair>')
      console.log('')
      console.log('Commands:')
      console.log('  dashboard        Open trace dashboard in browser')
      console.log('  view <file>      View a trace file in browser')
      console.log('  export <sessionId> [--format jsonl|log|html] [-o output]  Export trace')
      console.log('  clean [--days N]  Clean old traces (default: 30 days)')
      console.log('  list             List all trace sessions')
      console.log('  stats [sessionId]  Show trace statistics')
      console.log('  usage-audit [--limit N] [--project X] [--file path] [--json]  Audit token buckets in transcripts')
      console.log('  reindex          Rebuild index.json from trace files')
      console.log('  repair <sessionId> | --file <path> [--all]  Drop corrupt lines and salvage embedded records')
      process.exit(1)
  }
}

async function traceDashboard(): Promise<void> {
  traceLogger.info('Starting dashboard')
  try {
    const server = await startTraceServer({
      onPort: (port) => {
        console.log(`[trace] Dashboard started at http://127.0.0.1:${port}/dashboard`)
      }
    })
    openBrowser(`http://127.0.0.1:${server.port}/dashboard`)
  } catch (error: any) {
    traceLogger.error('Failed to start dashboard', error)
    console.error(`[trace] Failed to start dashboard: ${error.message}`)
    process.exit(1)
  }
}

async function traceView(filePath: string): Promise<void> {
  if (!filePath) {
    console.error('[trace] Error: Missing file path')
    console.error('Usage: trace view <file>')
    process.exit(1)
  }

  if (!existsSync(filePath)) {
    console.error(`[trace] Error: File not found: ${filePath}`)
    process.exit(1)
  }

  // 验证 JSONL 格式：读取前几行检查是否为合法 JSON
  try {
    const content = readFileSync(filePath, 'utf-8')
    const lines = content.trim().split('\n').filter(line => line.trim())
    if (lines.length === 0) {
      console.error(`[trace] Error: Invalid trace file format: ${filePath}`)
      process.exit(1)
    }
    // 验证第一行是否为合法 JSON
    JSON.parse(lines[0])
  } catch {
    console.error(`[trace] Error: Invalid trace file format: ${filePath}`)
    process.exit(1)
  }

  try {
    const server = await startTraceServer({
      // trace view <file>: 根路径嵌入该文件，viewer 打开即展示文件内容（嵌入式模式）
      viewFile: filePath,
      onPort: (port) => {
        console.log(`[trace] Viewer started at http://127.0.0.1:${port}`)
      }
    })
    openBrowser(`http://127.0.0.1:${server.port}`)
  } catch (error: any) {
    console.error(`[trace] Failed to start viewer: ${error.message}`)
    process.exit(1)
  }
}

/**
 * 解析 clean 命令参数（#27: 支持 --days N，默认 30）
 */
function parseCleanArgs(args: string[]): number {
  let days = 30
  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--days' && args[i + 1]) {
      const parsed = parseInt(args[i + 1], 10)
      if (!isNaN(parsed) && parsed >= 0) {
        days = parsed
        i++
      }
    } else if (args[i] === '--older-than' && args[i + 1]) {
      // 向后兼容旧参数
      const parsed = parseInt(args[i + 1], 10)
      if (!isNaN(parsed) && parsed >= 0) {
        days = parsed
        i++
      }
    }
  }
  return days
}

async function traceCleanCmd(args: string[]): Promise<void> {
  const daysToKeep = parseCleanArgs(args)
  await traceClean(daysToKeep)
}

async function traceClean(daysToKeep: number): Promise<void> {
  try {
    const sessions = await listSessions()
    const cutoffDate = new Date()
    cutoffDate.setDate(cutoffDate.getDate() - daysToKeep)

    const oldSessions = sessions.filter(s => new Date(s.date) < cutoffDate)

    if (oldSessions.length === 0) {
      console.log(`[trace] No traces older than ${daysToKeep} days found.`)
      return
    }

    console.log(`[trace] Found ${oldSessions.length} trace(s) older than ${daysToKeep} days.`)

    // 仅在交互式终端请求确认
    if (process.stdin.isTTY) {
      console.log('[trace] Delete? (y/N)')
      const response = await new Promise<string>((resolve) => {
        process.stdin.once('data', (data) => {
          resolve(data.toString().trim().toLowerCase())
        })
      })

      if (response !== 'y' && response !== 'yes') {
        console.log('[trace] Cancelled.')
        return
      }
    }

    // 删除旧文件
    const { unlinkSync } = await import('fs')
    const deletedIds: string[] = []
    for (const session of oldSessions) {
      const filePath = getTraceFilePath(session.id, session.date)
      if (existsSync(filePath)) {
        try {
          unlinkSync(filePath)
          deletedIds.push(session.id)
          console.log(`[trace] Deleted: ${filePath}`)
        } catch (error: any) {
          console.warn(`[trace] Warning: Skipping ${filePath} (${error.code || error.message})`)
        }
      }
    }

    // #15: 删除后同步索引，避免 list/stats 残留已删除会话
    if (deletedIds.length > 0) {
      try {
        const index = await readIndex()
        index.sessions = index.sessions.filter(s => !deletedIds.includes(s.id))
        await writeIndex(index)
      } catch (error: any) {
        console.warn(`[trace] Warning: Failed to update index after clean: ${error.message}`)
      }
    }

    console.log(`[trace] Cleaned ${oldSessions.length} trace(s).`)
  } catch (error: any) {
    console.error(`[trace] Failed to clean: ${error.message}`)
    process.exit(1)
  }
}

async function traceList(): Promise<void> {
  try {
    const sessions = await listSessions()

    if (sessions.length === 0) {
      console.log('[trace] No trace sessions found.')
      return
    }

    console.log(`[trace] Found ${sessions.length} session(s):`)
    console.log('')
    for (const session of sessions) {
      console.log(`  ${session.id}`)
      console.log(`    Date: ${session.date}`)
      console.log(`    Model: ${session.model}`)
      console.log(`    Turns: ${session.turns}`)
      console.log(`    Tokens: ${session.totalInputTokens + session.totalOutputTokens}`)
      console.log('')
    }
  } catch (error: any) {
    console.error(`[trace] Failed to list: ${error.message}`)
    process.exit(1)
  }
}

async function traceStatsCmd(sessionId?: string): Promise<void> {
  try {
    const { traceStats } = await import('./traceStats.js')
    const output = await traceStats(sessionId)
    console.log(output)
  } catch (error: any) {
    console.error(`[trace] Failed to get stats: ${error.message}`)
    process.exit(1)
  }
}

async function traceReindexCmd(): Promise<void> {
  try {
    const { traceReindex } = await import('./traceReindex.js')
    const output = await traceReindex()
    console.log(output)
  } catch (error: any) {
    console.error(`[trace] Failed to reindex: ${error.message}`)
    process.exit(1)
  }
}

/**
 * trace repair <sessionId> | --file <path> [--all]
 *
 * 清理损坏行（进程被 kill 时的半条记录 / 跨进程交错写入），并尽量从损坏行中
 * 打捞出嵌入的完整记录。原文件备份为 `<file>.bak`。
 */
async function traceRepairCmd(args: string[]): Promise<void> {
  const files: string[] = []
  let repairAll = false
  let sessionId: string | undefined

  for (let i = 1; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--file' && args[i + 1]) {
      files.push(args[++i]!)
    } else if (arg === '--all') {
      repairAll = true
    } else if (arg && !arg.startsWith('--')) {
      sessionId = arg
    }
  }

  if (repairAll) {
    const index = await readIndex()
    for (const session of index.sessions) {
      files.push(getTraceFilePath(session.id, session.date))
    }
  } else if (sessionId) {
    const index = await readIndex()
    const session = index.sessions.find(s => s.id === sessionId)
    if (!session) {
      console.error(`[trace] Error: Session not found: ${sessionId}`)
      process.exit(1)
    }
    files.push(getTraceFilePath(session.id, session.date))
  }

  if (files.length === 0) {
    console.error('[trace] Error: Missing target')
    console.error('Usage: trace repair <sessionId> | --file <path> [--all]')
    process.exit(1)
  }

  for (const file of files) {
    if (!existsSync(file)) {
      console.error(`[trace] Skip missing trace file: ${file}`)
      continue
    }
    try {
      const report = await repairTraceFile(file)
      console.log(
        `[trace] repaired ${report.filePath}: kept=${report.kept} dropped=${report.dropped} salvaged=${report.salvaged}` +
          (report.backupPath ? ` backup=${report.backupPath}` : ''),
      )
    } catch (error: any) {
      console.error(`[trace] Failed to repair ${file}: ${error.message}`)
    }
  }
}

async function traceExportCmd(args: string[]): Promise<void> {
  // Parse args: trace export <sessionId> [--format jsonl|log|html] [-o output]
  // #19: 默认格式 jsonl（此前默认 html 必然报错，用户必须先加 --format jsonl）
  let format: 'html' | 'jsonl' | 'log' = 'jsonl'
  let outputPath: string | undefined
  let sessionId: string | undefined

  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--format' && args[i + 1]) {
      const f = args[++i] as 'html' | 'jsonl' | 'log'
      if (['html', 'jsonl', 'log'].includes(f)) {
        format = f
      } else {
        console.error(`[trace] Error: 不支持的格式: "${f}"，支持的格式: jsonl, log, html`)
        process.exit(1)
      }
    } else if (args[i] === '-o' && args[i + 1]) {
      outputPath = args[++i]
    } else if (!args[i].startsWith('-')) {
      sessionId = args[i]
    }
  }

  if (!sessionId) {
    console.error('[trace] Error: Missing session ID')
    console.error('Usage: trace export <sessionId> [--format jsonl|log|html] [-o output]')
    process.exit(1)
  }

  try {
    if (format === 'html') {
      // html 格式：生成自包含 HTML（内嵌 JSON，UTF-8 安全，供 viewer 回放）
      const { buildEmbeddedHtml } = await import('./traceExport.js')
      const records = await getSessionTrace(sessionId)
      if (!records || records.length === 0) {
        console.error(`[trace] 未找到会话 ${sessionId} 的数据`)
        process.exit(1)
      }
      const outputFile = outputPath || `trace-export-${sessionId}.html`

      // 读取 viewer.html 模板（优先嵌入宏，回退文件系统）
      let viewerHtml: string
      const macroViewer = (typeof globalThis !== 'undefined' && (globalThis as any).MACRO_VIEWER_HTML) ?? ''
      if (macroViewer) {
        viewerHtml = macroViewer
      } else {
        const viewerPath = join(_dirname, 'viewer', 'viewer.html')
        viewerHtml = readFileSync(viewerPath, 'utf-8')
      }

      writeFileSync(outputFile, buildEmbeddedHtml(records, viewerHtml))
      console.log(`[trace] Exported ${records.length} records to ${outputFile}`)
      return
    }

    const { traceExport } = await import('./traceExport.js')
    const result = await traceExport(sessionId, outputPath, format)
    console.log(result)
  } catch (error: any) {
    console.error(`[trace] Failed to export: ${error.message}`)
    process.exit(1)
  }
}
