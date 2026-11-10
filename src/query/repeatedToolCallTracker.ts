import type { Message } from '../types/message.js'
import { createUserMessage } from '../utils/messages.js'

const FIRST_REMINDER_THRESHOLD = 3
const DETAILED_REMINDER_THRESHOLD = 5
const REMINDER_THRESHOLDS = new Set([FIRST_REMINDER_THRESHOLD, DETAILED_REMINDER_THRESHOLD, 8])
const ARGUMENT_PREVIEW_LIMIT = 400

interface CallChain {
  key: string
  count: number
}

function canonicalize(value: unknown, ancestors = new Set<object>()): string {
  if (value === null || typeof value !== 'object') {
    try {
      const serialized = JSON.stringify(value)
      return serialized === undefined ? `${typeof value}:${String(value)}` : serialized
    } catch {
      return `${typeof value}:${String(value)}`
    }
  }
  if (ancestors.has(value)) return '[Circular]'
  ancestors.add(value)
  try {
    if (Array.isArray(value)) {
      return `[${value.map(item => canonicalize(item, ancestors)).join(',')}]`
    }
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).sort().map(key =>
      `${JSON.stringify(key)}:${canonicalize(record[key], ancestors)}`,
    ).join(',')}}`
  } finally {
    ancestors.delete(value)
  }
}

function preview(canonical: string): string {
  if (canonical.length <= ARGUMENT_PREVIEW_LIMIT) return canonical
  return `${canonical.slice(0, ARGUMENT_PREVIEW_LIMIT)}… (${canonical.length - ARGUMENT_PREVIEW_LIMIT} more characters)`
}

export function addReminderToRequest(messages: Message[], reminder: string): Message[] {
  return [
    ...messages,
    createUserMessage({
      content: `<system-reminder>\n${reminder}\n</system-reminder>`,
      isMeta: true,
    }),
  ]
}

export function observeToolCallBatch(
  tracker: RepeatedToolCallTracker,
  calls: readonly { name: string; input: unknown }[],
): string | undefined {
  let reminder: string | undefined
  for (const call of calls) {
    const next = tracker.observe(call.name, call.input)
    if (next !== undefined) reminder = next
  }
  return reminder
}

/** Query-local detector; create a fresh instance for each user query. */
export class RepeatedToolCallTracker {
  private chain: CallChain | undefined

  observe(toolName: string, input: unknown): string | undefined {
    const args = canonicalize(input)
    const key = `${toolName}\u0000${args}`
    const count = this.chain?.key === key ? this.chain.count + 1 : 1
    this.chain = { key, count }
    if (!REMINDER_THRESHOLDS.has(count)) return undefined
    if (count === FIRST_REMINDER_THRESHOLD) {
      return 'You are repeating the exact same tool call with identical arguments. Carefully analyze the previous result; if the task is not complete, try a different approach or different arguments instead of repeating the call.'
    }
    return `Repeated tool call detected:\n- tool: ${toolName}\n- consecutive_calls: ${count}\n- arguments: ${preview(args)}\nThe repeated calls are not making progress. Do not call this tool with these exact arguments again. Inspect the latest result and choose a different action, different arguments, or finish the task if enough evidence has been gathered.`
  }
}
