// tests/query/queryLoop.recovery.test.ts
//
// 查询循环的端到端恢复路径（计划文档 §6.4 的遗留缺口：媒体恢复只有单元级用例，
// 驱动真实 queryLoop 的 413 用例一直没写）。
//
// 测试口径：
//  - 判定函数用真的（`services/api/errors.ts`、`compact.ts#stripImagesFromMessages`、
//    `query/mediaRecovery.ts`、`query/overflowRecovery.ts`）。mock 掉判定就等于只证明
//    “fake 与 fake 一致”，样本一变就失效。
//  - 只替换真正的边界：`deps`（callModel / microcompact / autocompact / uuid）、压缩实现、
//    stop hooks、附件、遥测。
//  - 断言落在“调用方看到了什么”与“重试请求里装了什么”，不读内部状态字段。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AssistantMessage, Message } from '../../src/types/message.js'
import type { QueryDeps } from '../../src/query/deps.js'
import { countMediaBlocks } from '../../src/query/mediaRecovery.js'
import { query } from '../../src/query.js'
import {
  createCompactBoundaryMessage,
  createUserMessage,
} from '../../src/utils/messages.js'
import {
  apiErrorAssistant,
  assistantText,
  collectQuery,
  createTestToolUseContext,
  scriptedCallModel,
  toolResultWithMedia,
  userText,
  userWithMedia,
} from '../helpers/queryLoop.js'

// ── 可控开关（`vi.mock` 工厂被提升，所以状态必须走 `vi.hoisted`）───────────────
const h = vi.hoisted(() => ({
  autoCompactEnabled: true,
  compactImpl: null as null | ((messages: Message[]) => Promise<unknown>),
  compactCalls: 0,
  stopFailureTexts: [] as string[],
}))

vi.mock('../../src/services/compact/autoCompact.js', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../src/services/compact/autoCompact.js')
  >()),
  // PTL 的扣留条件之一。真实现读 settings/env，测试里必须可控，
  // 否则“扣留 / 不扣留”两条分支取决于本机配置。
  isAutoCompactEnabled: () => h.autoCompactEnabled,
}))

vi.mock('../../src/services/compact/compact.js', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../src/services/compact/compact.js')
  >()),
  // 只替换真正会发 API 请求的压缩实现；stripImagesFromMessages /
  // buildPostCompactMessages 保持真的——媒体剥离的断言依赖它们。
  compactConversation: async (messages: Message[]) => {
    h.compactCalls += 1
    if (!h.compactImpl) throw new Error('compactImpl not configured')
    return h.compactImpl(messages)
  },
}))

vi.mock('../../src/query/stopHooks.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/query/stopHooks.js')>()),
  // `query.ts` does `yield* handleStopHooks(...)`, so the stand-in must be a generator.
  handleStopHooks: async function* () {
    return { preventContinuation: false, blockingErrors: [] }
  },
}))

vi.mock('../../src/utils/hooks.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../../src/utils/hooks.js')>()
  return {
    ...actual,
    executeStopFailureHooks: (message: AssistantMessage) => {
      h.stopFailureTexts.push(
        message.message.content
          .filter(block => block.type === 'text')
          .map(block => (block as { text: string }).text)
          .join(''),
      )
    },
  }
})

vi.mock('../../src/utils/hooks/postSamplingHooks.js', () => ({
  executePostSamplingHooks: () => {},
}))

vi.mock('../../src/services/analytics/index.js', () => ({ logEvent: () => {} }))

vi.mock('../../src/utils/attachments.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/utils/attachments.js')>()),
  // 记忆预取与跨轮附件在本文件不关心；留 null / 空生成器免得读磁盘。
  startRelevantMemoryPrefetch: () => null,
  getAttachmentMessages: async function* () {},
  filterDuplicateMemoryAttachments: () => [],
}))

vi.mock('../../src/services/trace/traceRecorder.js', async importOriginal => ({
  ...(await importOriginal<
    typeof import('../../src/services/trace/traceRecorder.js')
  >()),
  isTraceEnabled: () => false,
}))

vi.mock('../../src/services/api/dumpPrompts.js', () => ({
  createDumpPromptsFetch: () => globalThis.fetch,
}))

vi.mock('../../src/utils/sessionStorage.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/utils/sessionStorage.js')>()),
  recordContentReplacement: async () => {},
}))

vi.mock('../../src/utils/model/model.js', async importOriginal => ({
  ...(await importOriginal<typeof import('../../src/utils/model/model.js')>()),
  // 真实现会读本机 settings 决定主循环模型——测试里必须是固定值。
  getRuntimeMainLoopModel: () => 'test-model',
}))

// ── 夹具 ────────────────────────────────────────────────────────────────────

const PTL_TEXT = 'Prompt is too long: 137500 tokens > 135000 maximum'
const MEDIA_DETAILS = 'image exceeds 5 MB maximum'

function ptlError(text = PTL_TEXT): AssistantMessage {
  // isPromptTooLongMessage 只看正文前缀 + isApiErrorMessage。
  return apiErrorAssistant(text, { errorDetails: text })
}

function mediaError(text = 'Image size error'): AssistantMessage {
  // isMediaSizeErrorMessage 只看 errorDetails（每种媒体错误正文不同）。
  return apiErrorAssistant(text, { errorDetails: MEDIA_DETAILS })
}

function compactResult(summary = 'SUMMARY', preTokens = 1000) {
  return {
    boundaryMarker: createCompactBoundaryMessage('auto', preTokens),
    summaryMessages: [
      createUserMessage({ content: summary, isCompactSummary: true }),
    ],
    attachments: [],
    hookResults: [],
  }
}

function deps(callModel: QueryDeps['callModel']): QueryDeps {
  return {
    callModel,
    microcompact: async (messages: Message[]) => ({ messages }),
    autocompact: async () => ({ wasCompacted: false }),
    uuid: () => '00000000-0000-4000-8000-000000000000',
  }
}

/** 一条带 usage 的历史轮次——`tokenCountWithEstimation` 用它作为“压缩前”口径。 */
function history(inputTokens: number): Message[] {
  return [userText('earlier question'), assistantText('older reply', inputTokens)]
}

async function runQuery(params: {
  messages: Message[]
  callModel: QueryDeps['callModel']
  querySource?: Parameters<typeof query>[0]['querySource']
  abortController?: AbortController
}) {
  const toolUseContext = createTestToolUseContext({
    ...(params.abortController && { abortController: params.abortController }),
    messages: params.messages,
  })
  return collectQuery(
    query({
      messages: params.messages,
      systemPrompt: [] as never,
      userContext: {},
      systemContext: {},
      canUseTool: async () => ({ behavior: 'allow', updatedInput: {} }),
      toolUseContext,
      querySource: params.querySource ?? 'repl_main_thread',
      deps: deps(params.callModel),
    }),
  )
}

beforeEach(() => {
  h.autoCompactEnabled = true
  h.compactImpl = null
  h.compactCalls = 0
  h.stopFailureTexts = []
})

// ── PTL（prompt too long）───────────────────────────────────────────────────

describe('query loop: prompt-too-long 恢复', () => {
  it('扣留 413 → 溢出压缩有进展 → 重试后正常结束（completed）', async () => {
    h.compactImpl = async () => compactResult()
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield ptlError() })(),
      () => (async function* () { yield assistantText('answer after compact') })(),
    ])

    const result = await runQuery({ messages: history(150_000), callModel })

    expect(result.terminal).toEqual({ reason: 'completed' })
    // 413 被扣留：调用方只看见最终答案，看不见中间那条错误。
    expect(result.surfacedApiErrors).toEqual([])
    expect(h.compactCalls).toBe(1)
    expect(calls).toHaveLength(2)
    // 重试请求必须装的是压缩后的消息（边界标记在最前）。
    expect(calls[1]![0]).toMatchObject({ type: 'system', subtype: 'compact_boundary' })
    expect(result.yielded).toEqual(
      expect.arrayContaining([expect.objectContaining({ type: 'assistant' })]),
    )
  })

  it('压缩没有 token 进展 → 不接受压缩结果，露出原始 413 并结束 prompt_too_long', async () => {
    // 摘要比原上下文还大：`overflowRecovery` 的硬门槛是不接受“没变小”的结果。
    h.compactImpl = async () => compactResult('x'.repeat(200_000))
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield ptlError() })(),
    ])

    const result = await runQuery({ messages: [userText('hi')], callModel })

    expect(result.terminal).toEqual({ reason: 'prompt_too_long' })
    expect(result.surfacedApiErrors).toEqual([PTL_TEXT])
    expect(h.compactCalls).toBe(1)
    expect(calls).toHaveLength(1) // 只有原始请求，没有重试
    expect(h.stopFailureTexts).toEqual([PTL_TEXT])
  })

  it('压缩抛错 → 露出原始 413 并结束 prompt_too_long', async () => {
    h.compactImpl = async () => {
      throw new Error('summary request failed')
    }
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield ptlError() })(),
    ])

    const result = await runQuery({ messages: history(150_000), callModel })

    expect(result.terminal).toEqual({ reason: 'prompt_too_long' })
    expect(result.surfacedApiErrors).toEqual([PTL_TEXT])
    expect(calls).toHaveLength(1)
  })

  it('压缩成功后又 413 → hasAttempted 生效，不再压缩（单轮只救一次）', async () => {
    h.compactImpl = async () => compactResult()
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield ptlError() })(),
      () => (async function* () { yield ptlError() })(),
    ])

    const result = await runQuery({ messages: history(150_000), callModel })

    expect(result.terminal).toEqual({ reason: 'prompt_too_long' })
    expect(h.compactCalls).toBe(1)
    expect(calls).toHaveLength(2) // 第二次请求发出过，但没有第三次
    expect(result.surfacedApiErrors).toEqual([PTL_TEXT])
  })

  it('auto-compact 关闭时 413 不扣留（立即露出），但仍尝试一次溢出压缩（现状锁定）', async () => {
    // 现状：扣留条件带 isAutoCompactEnabled()，恢复条件不带，两者不一致。
    // 这里锁定行为，避免清理 stub 时无意改变语义；是否统一口径见计划文档 TODO。
    h.autoCompactEnabled = false
    h.compactImpl = async () => compactResult()
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield ptlError() })(),
      () => (async function* () { yield assistantText('ok after compact') })(),
    ])

    const result = await runQuery({ messages: history(150_000), callModel })

    expect(result.surfacedApiErrors).toEqual([PTL_TEXT])
    expect(result.terminal).toEqual({ reason: 'completed' })
    expect(calls).toHaveLength(2)
  })

  it('超过 blocking limit → 不发请求，直接合成 PTL 错误并结束 blocking_limit', async () => {
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield assistantText('never reached') })(),
    ])

    // 硬上限高度依赖 adapter/外部配置；用产品提供的测试 override 钉住。
    const previous = process.env.CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE
    process.env.CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE = '1000'
    try {
      const result = await runQuery({ messages: history(500_000), callModel })

      expect(result.terminal).toEqual({ reason: 'blocking_limit' })
      expect(calls).toHaveLength(0)
      expect(result.surfacedApiErrors[0]).toContain('Prompt is too long')
    } finally {
      if (previous === undefined) delete process.env.CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE
      else process.env.CLAUDE_CODE_BLOCKING_LIMIT_OVERRIDE = previous
    }
  })
})

// ── 媒体超限（strip-retry）─────────────────────────────────────────────────

describe('query loop: 媒体超限 strip-retry', () => {
  it('扣留媒体 413 → 剥离图片 → 系统警告 → 重试成功（completed）', async () => {
    const messages = [userWithMedia('look at this')]
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield mediaError() })(),
      () => (async function* () { yield assistantText('described without image') })(),
    ])

    const result = await runQuery({ messages, callModel })

    expect(result.terminal).toEqual({ reason: 'completed' })
    expect(result.surfacedApiErrors).toEqual([])
    expect(h.compactCalls).toBe(0) // 媒体恢复不走摘要压缩
    expect(result.systemMessages.some(text => text.includes('1 image/document block(s) removed'))).toBe(true)
    expect(calls).toHaveLength(2)
    expect(countMediaBlocks(calls[1]!)).toBe(0)
    // 文本保留，只掉媒体块。
    expect(JSON.stringify(calls[1])).toContain('look at this')
  })

  it('PDF(document) 与 tool_result 内嵌媒体同样被剥离', async () => {
    const messages = [userWithMedia('pdf', 'document'), toolResultWithMedia('tool output')]
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield mediaError() })(),
      () => (async function* () { yield assistantText('ok') })(),
    ])

    const result = await runQuery({ messages, callModel })

    expect(result.terminal).toEqual({ reason: 'completed' })
    expect(result.systemMessages.some(text => text.includes('2 image/document block(s) removed'))).toBe(true)
    expect(countMediaBlocks(calls[1]!)).toBe(0)
  })

  it('剥离后再次被拒（已无媒体可剥）→ 露出错误并结束 image_error', async () => {
    const messages = [userWithMedia('look at this')]
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield mediaError() })(),
      () => (async function* () { yield mediaError() })(),
    ])

    const result = await runQuery({ messages, callModel })

    expect(result.terminal).toEqual({ reason: 'image_error' })
    expect(result.surfacedApiErrors).toHaveLength(1)
    expect(h.stopFailureTexts).toHaveLength(1)
    expect(calls).toHaveLength(2)
    expect(countMediaBlocks(calls[1]!)).toBe(0) // 只剥一次，不反复剥
  })

  it('本轮没有媒体时媒体错误不扣留，也不执行剥离（现状锁定）', async () => {
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () { yield mediaError() })(),
    ])

    const result = await runQuery({ messages: [userText('pure text turn')], callModel })

    expect(result.surfacedApiErrors).toHaveLength(1)
    expect(result.terminal).toEqual({ reason: 'image_error' })
    expect(result.systemMessages.some(text => text.includes('removed'))).toBe(false)
    expect(calls).toHaveLength(1)
  })

  it('恢复前被取消 → aborted_streaming，不发生剥离重试', async () => {
    const abortController = new AbortController()
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () {
        yield mediaError()
        abortController.abort()
      })(),
    ])

    const result = await runQuery({
      messages: [userWithMedia('look at this')],
      callModel,
      abortController,
    })

    expect(result.terminal).toEqual({ reason: 'aborted_streaming' })
    expect(calls).toHaveLength(1)
    expect(result.systemMessages.some(text => text.includes('removed'))).toBe(false)
  })
})

// ── 其他 API 错误 ──────────────────────────────────────────────────────────

describe('query loop: 不可恢复的 API 错误', () => {
  it('普通 400 不扣留、不重试，直接露出（terminal completed 现状锁定）', async () => {
    const { callModel, calls } = scriptedCallModel([
      () => (async function* () {
        yield apiErrorAssistant('Bad request: invalid model parameter')
      })(),
    ])

    const result = await runQuery({ messages: [userText('hi')], callModel })

    expect(result.surfacedApiErrors).toEqual(['Bad request: invalid model parameter'])
    // 现状：非媒体类 API 错误走 `isApiErrorMessage` 分支返回 completed（不是 error）。
    // 这条断言的作用是让“改口径”必须显式改测试，而不是悄悄发生。
    expect(result.terminal).toEqual({ reason: 'completed' })
    expect(calls).toHaveLength(1)
    expect(h.stopFailureTexts).toHaveLength(1)
  })
})
