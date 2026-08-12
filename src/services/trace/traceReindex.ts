import { writeIndex } from './traceStore.js'
import { traceLogger } from './traceLogger.js'
import { getTracesDir, getIndexPath } from './traceStore.js'
import { scanTraceFiles } from './scan.js'

export async function traceReindex(configDir?: string): Promise<string> {
  const tracesDir = getTracesDir(configDir)
  const indexPath = getIndexPath(configDir)

  // 1. 备份旧索引
  try {
    const { copyFile, access } = await import('fs/promises')
    try {
      await access(indexPath)
      await copyFile(indexPath, indexPath + '.bak')
    } catch {
      // 无旧索引，跳过备份
    }
  } catch (err) {
    traceLogger.warn('Failed to backup index', err)
  }

  // 2. 扫描 JSONL 文件（与启动期 reindex 共用 scan.ts：跨日期合并/#1/#29/#31 语义一致）
  const { sessions, totalFiles, skippedFiles } = await scanTraceFiles(tracesDir)

  // 3. 写入新索引（复用 writeIndex：原子写 + 同步内存缓存，#22）
  const recoveredSessions = Array.from(sessions.values())
    .sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime())
  const newIndex = { sessions: recoveredSessions }
  try {
    await writeIndex(newIndex as any, configDir)
  } catch (err) {
    traceLogger.error('Failed to write new index', err)
    return `重建索引失败: ${err}`
  }

  if (totalFiles === 0) {
    return '未找到 trace 文件，已创建空索引'
  }

  const skipMsg = skippedFiles > 0 ? `，跳过 ${skippedFiles} 个损坏文件` : ''
  return `重建索引完成: ${totalFiles} 个文件${skipMsg}`
}
