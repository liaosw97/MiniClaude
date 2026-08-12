import { getSessionTrace } from './traceStore.js'

export function formatAsJsonl(records: any[]): string {
  return records.map(r => JSON.stringify(r)).join('\n') + '\n'
}

const LOG_CONTENT_MAX_LENGTH = 200

export function formatAsLog(records: any[]): string {
  const lines: string[] = []
  for (const r of records) {
    const ts = new Date(r.timestamp || Date.now()).toISOString()
    // #1: 持久化 TraceRecord 走 data.* 路径；兼容广播格式回退
    const isRecord = r && typeof r === 'object' && typeof r.data === 'object' && r.data !== null
    const turn = isRecord ? r.data?.turn : r.turn
    lines.push(`--- Turn ${turn ?? '?'} @ ${ts} ---`)

    const messages = isRecord && r.type === 'request' ? (r.data?.body?.messages ?? []) : (r.request?.body?.messages ?? [])
    for (const m of messages) {
      const role = m.role || 'unknown'
      const content = typeof m.content === 'string'
        ? m.content.slice(0, LOG_CONTENT_MAX_LENGTH) + (m.content.length > LOG_CONTENT_MAX_LENGTH ? '...' : '')
        : JSON.stringify(m.content).slice(0, LOG_CONTENT_MAX_LENGTH)
      lines.push(`[${role}] ${content}`)
    }
    const body = isRecord ? (r.type === 'response' ? r.data?.body : null) : r.response?.body
    if (body) {
      lines.push(`[response] model=${body.model || '?'}, tokens=${JSON.stringify(body.usage || {})}`)
    }
    lines.push('')
  }
  return lines.join('\n')
}

/**
 * 生成自包含 HTML（#6/#21）：将记录直接内嵌为 JSON（UTF-8 安全，无需 atob 解码）
 * 转义 < > 防止 </script> 提前闭合
 */
export function buildEmbeddedHtml(records: unknown[], viewerHtml: string): string {
  const jsonStr = JSON.stringify(records)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
  return viewerHtml.replace(
    '</head>',
    `<script>window._traceData = ${jsonStr};</script></head>`
  )
}

export async function traceExport(
  sessionId: string,
  outputPath?: string,
  format: 'html' | 'jsonl' | 'log' = 'jsonl',
  configDir?: string
): Promise<string> {
  const records = await getSessionTrace(sessionId, configDir)
  if (!records || records.length === 0) {
    return '未找到指定会话'
  }

  let content: string
  switch (format) {
    case 'jsonl':
      content = formatAsJsonl(records)
      break
    case 'log':
      content = formatAsLog(records)
      break
    default:
      // html 由 traceExportCmd 处理（需要 viewer 模板 + 输出文件路径）
      return 'html 格式需指定 -o 输出文件路径（由命令层处理）'
  }

  // 写入文件或将内容返回给调用方
  if (outputPath) {
    const fs = await import('fs/promises')
    await fs.writeFile(outputPath, content, 'utf-8')
    return `已导出到 ${outputPath}`
  }

  return content
}