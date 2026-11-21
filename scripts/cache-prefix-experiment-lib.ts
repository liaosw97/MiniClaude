import { createHash } from 'node:crypto'

export type TokenPricing = {
  currency: string
  inputPerMillion: number
  outputPerMillion: number
  cacheReadPerMillion: number
  /** 未单独报价时传 0，结果会明确标记写入成本未计入。 */
  cacheWritePerMillion?: number
}

export const DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION = {
  peak: {
    currency: 'CNY',
    inputPerMillion: 0.5,
    outputPerMillion: 2,
    cacheReadPerMillion: 0.01,
  },
  offPeak: {
    currency: 'CNY',
    inputPerMillion: 0.25,
    outputPerMillion: 1,
    cacheReadPerMillion: 0.005,
  },
} satisfies Record<'peak' | 'offPeak', TokenPricing>

export function parsePricingConfig(value: unknown): Record<'peak' | 'offPeak', TokenPricing> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Pricing config must be an object with peak and offPeak entries.')
  }
  const config = value as Record<string, unknown>
  const parsePeriod = (period: 'peak' | 'offPeak'): TokenPricing => {
    const entry = config[period]
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Pricing config is missing the ${period} entry.`)
    }
    const fields = entry as Record<string, unknown>
    if (typeof fields.currency !== 'string' || !fields.currency.trim()) {
      throw new Error(`Pricing config ${period}.currency must be a non-empty string.`)
    }
    for (const key of ['inputPerMillion', 'outputPerMillion', 'cacheReadPerMillion'] as const) {
      if (typeof fields[key] !== 'number' || !Number.isFinite(fields[key]) || fields[key] < 0) {
        throw new Error(`Pricing config ${period}.${key} must be a finite non-negative number.`)
      }
    }
    if (fields.cacheWritePerMillion !== undefined &&
      (typeof fields.cacheWritePerMillion !== 'number' || !Number.isFinite(fields.cacheWritePerMillion) || fields.cacheWritePerMillion < 0)) {
      throw new Error(`Pricing config ${period}.cacheWritePerMillion must be a finite non-negative number.`)
    }
    return {
      currency: fields.currency,
      inputPerMillion: fields.inputPerMillion as number,
      outputPerMillion: fields.outputPerMillion as number,
      cacheReadPerMillion: fields.cacheReadPerMillion as number,
      ...(fields.cacheWritePerMillion === undefined ? {} : { cacheWritePerMillion: fields.cacheWritePerMillion as number }),
    }
  }
  return { peak: parsePeriod('peak'), offPeak: parsePeriod('offPeak') }
}

export type EstimatedUsageCost = {
  currency: string
  estimatedCost: number
  cacheWriteCostIncluded: boolean
}

export function estimateUsageCost(usage: unknown, pricing: TokenPricing): EstimatedUsageCost | null {
  if (!usage || typeof usage !== 'object' || Array.isArray(usage)) return null
  const fields = usage as Record<string, unknown>
  const prompt = fields.prompt_tokens
  const completion = fields.completion_tokens
  const hit = fields.prompt_cache_hit_tokens ??
    (fields.prompt_tokens_details && typeof fields.prompt_tokens_details === 'object'
      ? (fields.prompt_tokens_details as Record<string, unknown>).cached_tokens
      : undefined) ?? fields.cached_tokens
  const miss = fields.prompt_cache_miss_tokens
  const cacheWrite = fields.prompt_cache_write_tokens ?? fields.cache_creation_input_tokens
  if (![prompt, completion, hit, miss].every(value => typeof value === 'number' && Number.isFinite(value) && value >= 0)) {
    return null
  }
  if ((hit as number) + (miss as number) !== prompt) return null
  const writeTokens = typeof cacheWrite === 'number' && Number.isFinite(cacheWrite) && cacheWrite >= 0
    ? cacheWrite
    : 0
  if (writeTokens > 0 && pricing.cacheWritePerMillion === undefined) return null
  const million = 1_000_000
  const estimatedCost =
    ((miss as number) * pricing.inputPerMillion +
      (hit as number) * pricing.cacheReadPerMillion +
      (completion as number) * pricing.outputPerMillion +
      writeTokens * (pricing.cacheWritePerMillion ?? 0)) / million
  return {
    currency: pricing.currency,
    estimatedCost,
    cacheWriteCostIncluded: pricing.cacheWritePerMillion !== undefined,
  }
}

export type ExperimentCase = {
  name: string
  body: Record<string, unknown>
}

function createBaseMessages(seed = 'shared') {
  const prefix = `Cache experiment run marker ${seed}. `
  const longStableText = (prefix + 'Stable cache-prefix measurement text. ').repeat(700)
  return [
    { role: 'system', content: 'You are a cache measurement assistant.' },
    { role: 'user', content: `Read this test material and reply with the single word OK:\n${longStableText}` },
  ]
}

const baseTools = [{
  type: 'function',
  function: {
    name: 'measurement_tool',
    description: 'A deterministic measurement tool.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
}]

function body(
  model: string,
  messages: Array<{ role: string; content: string }> ,
  tools = baseTools,
): Record<string, unknown> {
  return {
    model,
    messages,
    tools,
    max_tokens: 8,
    stream: false,
  }
}

export function buildExperimentCases(model: string, seed = 'shared'): ExperimentCase[] {
  const baseMessages = createBaseMessages(seed)
  const baseUserText = baseMessages[1].content
  const appendOnlyMessages = [
    ...baseMessages,
    { role: 'assistant', content: 'OK.' },
    { role: 'user', content: 'Reply with the single word OK again.' },
  ]
  const earlyChanged = [...baseMessages]
  earlyChanged[1] = {
    ...baseMessages[1],
    content: baseUserText.replace('Stable cache-prefix measurement text.', 'Changed cache-prefix measurement text.'),
  }
  const lateChanged = [...baseMessages]
  const lateIndex = baseUserText.lastIndexOf('Stable cache-prefix measurement text.')
  lateChanged[1] = {
    ...baseMessages[1],
    content: `${baseUserText.slice(0, lateIndex)}Changed cache-prefix measurement text.${baseUserText.slice(lateIndex + 'Stable cache-prefix measurement text.'.length)}`,
  }
  const changedTools = [{
    ...baseTools[0],
    function: { ...baseTools[0].function, description: 'A changed deterministic measurement tool.' },
  }]
  return [
    { name: 'same-request-1', body: body(model, baseMessages) },
    { name: 'same-request-2', body: body(model, baseMessages) },
    { name: 'append-only', body: body(model, appendOnlyMessages) },
    { name: 'prefix-early-change', body: body(model, earlyChanged) },
    { name: 'prefix-late-change', body: body(model, lateChanged) },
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
