// src/services/trace/index-lock.ts
import { getFileSystem } from './runtime/fs.js'
import { getIndexPath } from './traceStore.js'
import { dirname } from 'path'

// 内存锁 Map
const locks = new Map<string, Promise<void>>()

/**
 * 基于 Promise 队列的异步锁，确保同一时间只有一个写入者。
 * 新调用直接排在当前尾部，而不是在前一个释放后重新竞争，
 * 避免多个等待者同时唤醒后覆盖 locks Map。
 */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const previous = locks.get(key)
  let release!: () => void
  const current = new Promise<void>(resolve => { release = resolve })
  locks.set(key, current)

  if (previous) await previous.catch(() => {})

  try {
    return await fn()
  } finally {
    if (locks.get(key) === current) locks.delete(key)
    release()
  }
}

// 内存缓存
interface CacheEntry {
  data: unknown
  dirty: boolean
}

const cache = new Map<string, CacheEntry>()

export function createIndexCache() {
  return {
    get(key: string): unknown {
      return cache.get(key)?.data
    },
    set(key: string, data: unknown): void {
      cache.set(key, { data, dirty: true })
    },
    has(key: string): boolean {
      return cache.has(key)
    },
    isDirty(key: string): boolean {
      return cache.get(key)?.dirty ?? false
    },
    markClean(key: string): void {
      const entry = cache.get(key)
      if (entry) entry.dirty = false
    }
  }
}

let flushTimer: ReturnType<typeof setInterval> | null = null
let writeCount = 0
const FLUSH_INTERVAL = 5000
const FLUSH_WRITE_THRESHOLD = 10

/**
 * 递增写入计数，达到阈值时触发刷盘
 */
export function incrementWriteCount(): void {
  writeCount++
  if (writeCount >= FLUSH_WRITE_THRESHOLD) {
    writeCount = 0
    flushCache().catch(() => {})
  }
}

/**
 * 启动定期持久化
 */
export function startPeriodicFlush(intervalMs: number = FLUSH_INTERVAL): void {
  if (flushTimer) return
  flushTimer = setInterval(async () => {
    await flushCache()
  }, intervalMs)
}

/**
 * 停止定期持久化
 */
export function stopPeriodicFlush(): void {
  if (flushTimer) {
    clearInterval(flushTimer)
    flushTimer = null
  }
}

/**
 * 将脏缓存写入磁盘（原子写：tmp + rename，避免并发写损坏）
 * 遍历所有缓存条目，按 key 确定各自路径写入
 */
export async function flushCache(): Promise<void> {
  const fs = getFileSystem()

  for (const [key, entry] of cache.entries()) {
    if (!entry.dirty) continue

    const configDir = key === 'default' ? undefined : key
    const indexPath = getIndexPath(configDir)
    // POSIX 路径不含反斜杠，必须用 dirname 计算目录（#23）
    const dir = dirname(indexPath)

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await fs.mkdir(dir, { recursive: true })
        const tmpPath = indexPath + '.tmp'
        await fs.writeFile(tmpPath, JSON.stringify(entry.data, null, 2))
        await fs.rename(tmpPath, indexPath)
        entry.dirty = false
        writeCount = 0
        break
      } catch (error) {
        if (attempt < 2) {
          await new Promise(r => setTimeout(r, 100))
        } else {
          console.error(`[trace] Failed to flush index after 3 retries: ${error}`)
        }
      }
    }
  }
}

let exitHandlerRegistered = false

/**
 * 注册退出处理（SIGINT/SIGTERM）
 */
export function registerExitHandler(): void {
  if (exitHandlerRegistered) return
  exitHandlerRegistered = true
  const handler = async () => {
    await flushCache()
    stopPeriodicFlush()
  }
  process.on('SIGINT', handler)
  process.on('SIGTERM', handler)
}