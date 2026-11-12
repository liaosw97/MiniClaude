import { createHash } from 'node:crypto'

export type ExperimentCase = {
  name: string
  body: Record<string, unknown>
}

const baseMessages = [
  { role: 'system', content: 'You are a cache measurement assistant.' },
  { role: 'user', content: 'Reply with the single word OK.' },
]

const baseTools = [{
  type: 'function',
  function: {
    name: 'measurement_tool',
    description: 'A deterministic measurement tool.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
}]

function body(model: string, messages = baseMessages, tools = baseTools): Record<string, unknown> {
  return {
    model,
    messages,
    tools,
    max_tokens: 8,
    stream: false,
  }
}

export function buildExperimentCases(model: string): ExperimentCase[] {
  const appendOnlyMessages = [
    ...baseMessages,
    { role: 'assistant', content: 'OK.' },
    { role: 'user', content: 'Reply with the single word OK again.' },
  ]
  const changedTools = [{
    ...baseTools[0],
    function: { ...baseTools[0].function, description: 'A changed deterministic measurement tool.' },
  }]
  return [
    { name: 'same-request-1', body: body(model) },
    { name: 'same-request-2', body: body(model) },
    { name: 'append-only', body: body(model, appendOnlyMessages) },
    {
      name: 'system-changed',
      body: body(model, [
        { ...baseMessages[0], content: 'You are a changed cache measurement assistant.' },
        baseMessages[1],
      ]),
    },
    { name: 'tools-changed', body: body(model, baseMessages, changedTools) },
  ]
}

function hashText(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16)
}

function flattenNumbers(value: unknown, prefix = '', output: Record<string, number> = {}): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return output
  for (const [key, child] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key
    if (typeof child === 'number' && Number.isFinite(child)) output[path] = child
    else flattenNumbers(child, path, output)
  }
  return output
}

export function summarizeUsage(usage: unknown): Record<string, number> {
  return flattenNumbers(usage)
}

export function summarizeResponse(status: number, body: unknown, elapsedMs: number): Record<string, unknown> {
  const error = body && typeof body === 'object' ? (body as Record<string, unknown>).error : undefined
  const message = error && typeof error === 'object'
    ? (error as Record<string, unknown>).message
    : undefined
  const text = typeof message === 'string' ? message : ''
  return {
    status,
    elapsedMs,
    errorMessageLength: text.length,
    ...(text ? { errorMessageHash: hashText(text) } : {}),
    usage: body && typeof body === 'object'
      ? summarizeUsage((body as Record<string, unknown>).usage)
      : {},
  }
}
