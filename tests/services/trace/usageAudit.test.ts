import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { writeFileSync, mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import {
  auditTranscriptFile,
  auditUsage,
  renderUsageAudit,
} from '../../../src/services/trace/usageAudit'

let dir: string
let file: string

function assistant(usage: unknown, requestId?: string, content: unknown[] = [{ type: 'text', text: 'ok' }]) {
  return JSON.stringify({
    type: 'assistant',
    uuid: `uuid-${Math.random().toString(36).slice(2)}`,
    requestId,
    message: { id: `msg-${Math.random().toString(36).slice(2)}`, model: 'deepseek-v4.1-flash', role: 'assistant', usage, content },
  })
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'usage-audit-'))
  file = join(dir, 'sess-1.jsonl')
  const lines = [
    JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } }),
    // 双写：input == cache_creation
    assistant({ input_tokens: 500, cache_creation_input_tokens: 500, cache_read_input_tokens: 0, output_tokens: 10 }, 'req-A'),
    // 同 requestId 的拆分消息（thinking-only，零 usage）
    assistant({ input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 }, 'req-A', [{ type: 'thinking', thinking: 'x' }]),
    // 正常 Anthropic 分桶
    assistant({ input_tokens: 100, cache_creation_input_tokens: 30, cache_read_input_tokens: 200, output_tokens: 5 }, 'req-B'),
    // 零 usage 且无 requestId
    assistant({ input_tokens: 0, output_tokens: 0 }),
  ]
  writeFileSync(file, lines.join('\n') + '\n', 'utf8')
})

afterAll(() => {
  rmSync(dir, { recursive: true, force: true })
})

describe('auditTranscriptFile', () => {
  it('统计双写 / 零 usage / requestId 分组', async () => {
    const row = await auditTranscriptFile(file, 'D--demo')
    expect(row.assistantMessages).toBe(4)
    expect(row.overlapMessages).toBe(1)
    expect(row.inflatedPromptTokens).toBe(500)
    expect(row.zeroUsageMessages).toBe(2)
    expect(row.requestGroups).toBe(3)
    expect(row.requestGroupsWithoutUsage).toBe(1)
    expect(row.sessionId).toBe('sess-1')
  })
})

describe('auditUsage', () => {
  it('--file 模式只审计单个文件', async () => {
    const result = await auditUsage({ file })
    expect(result.rows).toHaveLength(1)
    expect(result.totals.scanned).toBe(1)
    expect(result.totals.overlapMessages).toBe(1)
    expect(result.totals.sessionsAffected).toBe(1)
    expect(result.totals.inflatedPromptTokens).toBe(500)
  })
})

describe('renderUsageAudit', () => {
  it('输出包含合计与说明', async () => {
    const result = await auditUsage({ file })
    const text = renderUsageAudit(result)
    expect(text).toContain('usage audit')
    expect(text).toContain('合计')
    expect(text).toContain('usageBuckets.ts')
  })
})
