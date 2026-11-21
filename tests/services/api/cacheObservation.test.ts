import { afterEach, describe, expect, it, vi } from 'vitest'

// 观测摘要必须走 debug 日志（计划 §4.5：脱敏 debug 摘要），此处捕获其输出。
// vi.hoisted：工厂会被提升到 import 之前执行，不能用普通顶层 const。
const { mockLogForDebugging } = vi.hoisted(() => ({ mockLogForDebugging: vi.fn() }))
vi.mock('../../../src/utils/debug.js', () => ({
  logForDebugging: mockLogForDebugging,
}))

import { runWithAgentContext } from '../../../src/utils/agentContext.js'
import {
  getCacheObservationReport,
  observeRequest,
  observeUsage,
  resetCacheObservationForTestingOnly,
} from '../../../src/services/api/cacheObservation.js'

// vi.mock 早于 import 生效；每个用例后复位内存观测与 mock。
afterEach(() => {
  resetCacheObservationForTestingOnly()
  mockLogForDebugging.mockReset()
})

const MESSAGE = { role: 'user', content: 'private prompt' }
const TOOLS = [{ function: { name: 'tool-a' } }]
const BASE = { model: 'model-a', messages: [MESSAGE], tools: TOOLS }

describe('cache observation', () => {
  it('records the first request of a lineage as unavailable', () => {
    observeRequest(BASE)

    const request = getCacheObservationReport().requests[0]
    expect(request?.requestHash).toBeTruthy()
    expect(request?.comparisonStatus).toBe('unavailable')
    expect(request?.messagesAppendOnly).toBeNull()
    expect(request?.modelChanged).toBeNull()
    expect(request?.toolsChanged).toBeNull()
    expect(request?.systemChanged).toBeNull()
    expect(request?.prefixBrokenAt).toBeNull()
    // A3：不保留原始请求正文
    expect(JSON.stringify(getCacheObservationReport())).not.toContain('private prompt')
  })

  it('marks an append-only turn as compared + appendOnly', () => {
    observeRequest(BASE)
    observeRequest({ ...BASE, messages: [...BASE.messages, { role: 'assistant', content: 'answer' }] })

    const second = getCacheObservationReport().requests[1]
    expect(second?.comparisonStatus).toBe('compared')
    expect(second?.messagesAppendOnly).toBe(true)
    expect(second?.prefixBrokenAt).toBeNull()
    expect(second?.modelChanged).toBe(false)
    expect(second?.toolsChanged).toBe(false)
    expect(second?.systemChanged).toBe(false)
  })

  it('locates an in-place rewrite of an earlier message', () => {
    observeRequest(BASE)
    observeRequest({ ...BASE, messages: [{ role: 'user', content: 'rewritten' }] })

    const second = getCacheObservationReport().requests[1]
    expect(second?.comparisonStatus).toBe('compared')
    expect(second?.prefixBrokenAt).toBe(0)
    expect(second?.messagesAppendOnly).toBe(false)
  })

  it('reports tools/model/system changes without claiming a message prefix', () => {
    observeRequest(BASE)
    observeRequest({
      model: 'model-b',
      messages: [MESSAGE],
      tools: [{ function: { name: 'tool-b' } }],
    })

    const second = getCacheObservationReport().requests[1]
    expect(second?.comparisonStatus).toBe('compared')
    expect(second?.modelChanged).toBe(true)
    expect(second?.toolsChanged).toBe(true)
    expect(second?.prefixBrokenAt).toBeNull()
  })

  it('treats a shrinking message list as a rebaseline, not a prefix break', () => {
    observeRequest(BASE)
    observeRequest({ ...BASE, messages: [...BASE.messages, { role: 'assistant', content: 'answer' }] })
    // 压缩 fork / 摘要请求：消息数变少
    observeRequest({ ...BASE, messages: [MESSAGE] })

    const third = getCacheObservationReport().requests[2]
    expect(third?.comparisonStatus).toBe('rebaselined')
    expect(third?.prefixBrokenAt).toBeNull()
    expect(third?.messagesAppendOnly).toBeNull()
  })

  it('keeps concurrent agent lineages independent', async () => {
    await runWithAgentContext(
      { agentId: 'agent-a', agentType: 'subagent' },
      async () => {
        observeRequest({ ...BASE, messages: [{ role: 'user', content: 'agent a turn 1' }] })
        observeRequest({
          ...BASE,
          messages: [
            { role: 'user', content: 'agent a turn 1' },
            { role: 'assistant', content: 'a answer' },
          ],
        })
      },
    )
    // 主线程请求插在 agent 请求之间：不得污染 agent-a 的基线
    observeRequest({ ...BASE, messages: [{ role: 'user', content: 'main turn 1' }] })
    await runWithAgentContext(
      { agentId: 'agent-b', agentType: 'subagent' },
      async () => {
        observeRequest({ ...BASE, messages: [{ role: 'user', content: 'agent b turn 1' }] })
      },
    )

    const requests = getCacheObservationReport().requests
    expect(requests.map(request => request.comparisonStatus)).toEqual([
      'unavailable', 'compared', 'unavailable', 'unavailable',
    ])
    // 同一 agent 内的纯追加不报断裂（旧全局实现会因主线程/其他 agent 插入而误报）
    expect(requests[1]?.messagesAppendOnly).toBe(true)
    expect(requests[1]?.prefixBrokenAt).toBeNull()
    // agent-b 与 agent-a 内容不同，但两条基线互不相干 → 首条不报断裂
    expect(requests[3]?.prefixBrokenAt).toBeNull()
    expect(new Set(requests.map(request => request.lineageHash)).size).toBe(3)
  })

  it('flags prefixTruncated once the message list exceeds the tracking cap', () => {
    const messages = Array.from({ length: 2049 }, (_, i) => ({ role: 'user', content: `message-${i}` }))
    observeRequest({ messages })
    observeRequest({ messages })

    const requests = getCacheObservationReport().requests
    expect(requests[0]?.prefixTruncated).toBe(true)
    expect(requests[1]?.prefixTruncated).toBe(true)
    // 截断后不得宣称"纯追加"
    expect(requests[1]?.messagesAppendOnly).toBe(false)
  })

  it('distinguishes missing cache usage from explicitly reported zero', () => {
    observeUsage(undefined, 'stream')
    observeUsage({ prompt_cache_hit_tokens: 0, prompt_tokens_details: { cached_tokens: 0 } }, 'non-stream')

    const report = getCacheObservationReport()
    expect(report.usages[0]?.source).toBe('stream')
    expect(report.usages[0]?.reportedHitTokens).toBeNull()
    expect(report.usages[0]?.reportedHitFields).toEqual([])
    expect(report.usages[1]?.source).toBe('non-stream')
    expect(report.usages[1]?.reportedHitTokens).toBe(0)
    expect(report.usages[1]?.reportedHitFields).toEqual([
      'prompt_cache_hit_tokens',
      'prompt_tokens_details.cached_tokens',
    ])
  })

  it('records custom cache read and creation fields used by the adapter', () => {
    observeUsage(
      {
        vendor_hit: 12,
        vendor_write: 4,
        prompt_tokens: 16,
        completion_tokens: 2,
      },
      'non-stream',
      { read: ['vendor_hit'], creation: ['vendor_write'] },
    )

    const usage = getCacheObservationReport().usages[0]
    expect(usage?.reportedHitTokens).toBe(12)
    expect(usage?.reportedHitFields).toEqual(['vendor_hit'])
    expect(usage?.reportedCreationTokens).toBe(4)
    expect(usage?.reportedCreationFields).toEqual(['vendor_write'])
  })

  it('bounds retained observations', () => {
    for (let i = 0; i < 250; i++) observeRequest({ model: `model-${i}`, messages: [] })
    expect(getCacheObservationReport().requests.length).toBeLessThanOrEqual(100)
  })

  it('emits a redacted debug summary per request so --debug can read real wire data', () => {
    observeRequest(BASE)
    observeRequest({ ...BASE, messages: [...BASE.messages, { role: 'assistant', content: 'answer' }] })

    expect(mockLogForDebugging).toHaveBeenCalledTimes(2)
    const first = mockLogForDebugging.mock.calls[0]?.[0] as string
    expect(first).toContain('api: cache-obs request')
    expect(first).toContain('turn=1')
    expect(first).toMatch(/requestHash=[0-9a-f]{8}/)
    expect(first).toMatch(/lineage=[0-9a-f]{8}/)
    expect(first).toContain('comparisonStatus=unavailable')
    expect(first).toContain('messagesAppendOnly=null')

    const second = mockLogForDebugging.mock.calls[1]?.[0] as string
    expect(second).toContain('comparisonStatus=compared')
    expect(second).toContain('messagesAppendOnly=true')
    expect(second).toContain('prefixBrokenAt=null')
    expect(second).toContain('modelChanged=false')
    expect(second).toContain('toolsChanged=false')
    expect(second).toContain('systemChanged=false')

    // A3：日志不得包含原始请求正文
    expect(first).not.toContain('private prompt')
    expect(second).not.toContain('private prompt')
  })

  it('emits a redacted debug summary per usage with reported cache fields', () => {
    observeUsage(
      {
        prompt_cache_hit_tokens: 7,
        prompt_cache_miss_tokens: 3,
        prompt_tokens: 10,
        completion_tokens: 4,
      },
      'stream',
    )
    observeUsage(undefined, 'non-stream')

    expect(mockLogForDebugging).toHaveBeenCalledTimes(2)
    const withFields = mockLogForDebugging.mock.calls[0]?.[0] as string
    expect(withFields).toContain('api: cache-obs usage')
    expect(withFields).toContain('source=stream')
    expect(withFields).toContain('hit=7')
    expect(withFields).toContain('hitFields=prompt_cache_hit_tokens')
    expect(withFields).toContain('miss=3')
    expect(withFields).toContain('missFields=prompt_cache_miss_tokens')
    expect(withFields).toContain('prompt=10')
    expect(withFields).toContain('completion=4')

    // 缺失字段必须显式标为 null / none，不能被当作 0（计划 §4.7）
    const missing = mockLogForDebugging.mock.calls[1]?.[0] as string
    expect(missing).toContain('source=non-stream')
    expect(missing).toContain('hit=null')
    expect(missing).toContain('hitFields=none')
    expect(missing).toContain('miss=null')
  })
})
