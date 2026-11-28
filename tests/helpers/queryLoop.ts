/**
 * Query-loop test harness.
 *
 * The query loop (`src/query.ts`) had no end-to-end tests: every recovery path
 * (prompt-too-long compaction, media strip-retry, max-output-tokens) was only
 * covered at the module level. This harness supplies the two things that made
 * an e2e test impractical before:
 *
 *  1. a minimal `ToolUseContext` built from the real `getDefaultAppState()`,
 *  2. message fixtures that go through the REAL `utils/messages.ts` creators and
 *     the REAL `services/api/errors.ts` classifiers, so a test cannot pass by
 *     agreeing with a fake classifier.
 *
 * `query()` takes `deps` (QueryDeps) so tests inject `callModel` /
 * `microcompact` / `autocompact` instead of mocking module internals.
 */
import type { BetaUsage as Usage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import { type AppState } from '../../src/state/AppStateStore.js'
import type { ToolUseContext } from '../../src/Tool.js'
import type { AssistantMessage, Message } from '../../src/types/message.js'
import { FileStateCache } from '../../src/utils/fileStateCache.js'
import {
  createAssistantAPIErrorMessage,
  createAssistantMessage,
  createUserMessage,
} from '../../src/utils/messages.js'
import type { QueryDeps } from '../../src/query/deps.js'
import type { CanUseToolFn } from '../../src/hooks/useCanUseTool.js'

export function makeUsage(inputTokens: number, outputTokens = 1): Usage {
  return {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: 0,
    server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
    service_tier: null,
    cache_creation: {
      ephemeral_1h_input_tokens: 0,
      ephemeral_5m_input_tokens: 0,
    },
    inference_geo: null,
    iterations: null,
    speed: null,
  }
}

/** A normal assistant turn. `usage.input_tokens` is what autocompact/overflow measure. */
export function assistantText(text: string, inputTokens = 1000): AssistantMessage {
  const message = createAssistantMessage({
    content: text,
    usage: makeUsage(inputTokens),
  })
  // `getTokenUsage` ignores messages whose model is SYNTHETIC_MODEL (the creator's
  // default) — a real assistant turn always carries the request model.
  ;(message.message as { model: string }).model = 'test-model'
  return message
}

/** An API-error assistant turn, exactly as `claude.ts` synthesizes it. */
export function apiErrorAssistant(
  text: string,
  options: { apiError?: AssistantMessage['apiError']; errorDetails?: string } = {},
): AssistantMessage {
  return createAssistantAPIErrorMessage({
    content: text,
    error: 'invalid_request',
    ...options,
  })
}

export function userText(text: string): Message {
  return createUserMessage({ content: text })
}

/** A user message carrying media blocks — what a screenshot/PDF attach produces. */
export function userWithMedia(text: string, media: 'image' | 'document' = 'image'): Message {
  return createUserMessage({
    content: [
      { type: 'text', text },
      ...(media === 'image'
        ? [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png' as const, data: 'AAAA' } }]
        : [{ type: 'document' as const, source: { type: 'base64' as const, media_type: 'application/pdf' as const, data: 'AAAA' }, title: 'spec.pdf' }]),
    ],
  })
}

/** Media nested inside a tool_result — the other scope `stripImagesFromMessages` reaches. */
export function toolResultWithMedia(text: string, toolUseId = 'toolu_1'): Message {
  return createUserMessage({
    content: [
      {
        type: 'tool_result',
        tool_use_id: toolUseId,
        content: [
          { type: 'text', text },
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
        ],
      },
    ],
  })
}

export const canUseToolAlways: CanUseToolFn = async () => ({
  behavior: 'allow',
  updatedInput: {},
}) as never

/**
 * Minimal but real-shaped `AppState`.
 *
 * `getDefaultAppState()` is NOT usable here: it lazily `require('../utils/teammate.js')`,
 * and that `.js` specifier does not resolve under vitest. The loop only reads the fields
 * below, so they are spelled out instead of pulling the whole default state.
 */
function testAppState(): AppState {
  return {
    toolPermissionContext: {
      mode: 'default',
      additionalWorkingDirectories: new Map(),
    },
    fastMode: false,
    mcp: { tools: [], clients: [] },
    effortValue: undefined,
    advisorModel: undefined,
  } as unknown as AppState
}

/**
 * Minimal `ToolUseContext` the loop can run against.
 */
export function createTestToolUseContext(
  overrides: Partial<ToolUseContext> = {},
): ToolUseContext {
  const appState = testAppState()
  return {
    options: {
      commands: [],
      debug: false,
      mainLoopModel: 'test-model',
      tools: [],
      verbose: false,
      thinkingConfig: { type: 'disabled' },
      mcpClients: [],
      mcpResources: {},
      isNonInteractiveSession: true,
      agentDefinitions: { activeAgents: [], allAgents: [] },
    },
    abortController: new AbortController(),
    readFileState: new FileStateCache(100, 10 * 1024 * 1024),
    getAppState: () => appState,
    setAppState: () => {},
    setInProgressToolUseIDs: () => {},
    setResponseLength: () => {},
    updateFileHistoryState: () => {},
    updateAttributionState: () => {},
    messages: [],
    ...overrides,
  }
}

export type CallModelArgs = { messages: Message[] } & Record<string, unknown>

/**
 * Scripted `deps.callModel`: one step per model call, in order. The step
 * receives the request messages the loop actually built, so a test can assert
 * on what the retry iteration would have sent on the wire.
 */
export function scriptedCallModel(
  steps: Array<(call: { index: number; messages: Message[] }) => AsyncIterable<Message>>,
): { callModel: QueryDeps['callModel']; calls: Message[][] } {
  const calls: Message[][] = []
  const callModel = (async function* (params: CallModelArgs) {
    const index = calls.length
    calls.push(params.messages)
    const step = steps[index] ?? steps.at(-1)
    if (!step) throw new Error(`unexpected model call #${index}`)
    for await (const message of step({ index, messages: params.messages })) {
      yield message
    }
  }) as unknown as QueryDeps['callModel']
  return { callModel, calls }
}

type Collected<T> = {
  terminal: T
  /** Every message yielded to the caller (assistant/user/system/attachment/stream). */
  yielded: Message[]
  /** Only the assistant API-error messages the caller saw. */
  surfacedApiErrors: string[]
  /** System messages (`warning` / info), for the media strip notice. */
  systemMessages: string[]
}

/** Drain a query generator, splitting yielded values into messages vs stream events. */
export async function collectQuery<T>(
  generator: AsyncGenerator<unknown, T>,
): Promise<Collected<T>> {
  const yielded: Message[] = []
  let next = await generator.next()
  while (!next.done) {
    const value = next.value as Message | { type: string }
    if (value && typeof value === 'object' && 'message' in value) {
      yielded.push(value as Message)
    } else if (
      value &&
      typeof value === 'object' &&
      ['system', 'attachment', 'user', 'assistant'].includes((value as Message).type as string)
    ) {
      yielded.push(value as Message)
    }
    next = await generator.next()
  }
  const surfacedApiErrors = yielded
    .filter((message): message is AssistantMessage =>
      message.type === 'assistant' && !!message.isApiErrorMessage,
    )
    .map(message =>
      message.message.content
        .filter(block => block.type === 'text')
        .map(block => (block as { text: string }).text)
        .join(''),
    )
  return {
    terminal: next.value as T,
    yielded,
    surfacedApiErrors,
    systemMessages: yielded
      .filter(message => message.type === 'system')
      .map(message => (message as { content?: string }).content ?? ''),
  }
}
