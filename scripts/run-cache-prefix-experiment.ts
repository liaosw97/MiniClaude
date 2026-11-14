import {
  buildExperimentCases,
  summarizeResponse,
  estimateUsageCost,
  DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION,
  type TokenPricing,
} from './cache-prefix-experiment-lib'

if (process.argv.includes('--reprice-cache-results')) {
  const paths = process.argv.slice(process.argv.indexOf('--reprice-cache-results') + 1)
  if (paths.length === 0) {
    console.error('Pass one or more sanitized experiment JSON paths after --reprice-cache-results.')
    process.exit(2)
  }
  const repriced = []
  for (const path of paths) {
    const source = await Bun.file(path).json() as Record<string, unknown>
    const cases = Array.isArray(source.cases) ? source.cases as Array<Record<string, unknown>> : []
    repriced.push({
      sourceFile: path,
      model: source.model,
      cases: cases.map(item => {
        const usage = item.usage
        return {
          name: item.name,
          providerCredit: usage && typeof usage === 'object'
            ? (usage as Record<string, unknown>).credit ?? null
            : null,
          peak: estimateUsageCost(usage, DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION.peak),
          offPeak: estimateUsageCost(usage, DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION.offPeak),
        }
      }),
    })
  }
  console.log(JSON.stringify(repriced, null, 2))
  process.exit(0)
}

const baseURL = process.env.OPENAI_COMPAT_BASE_URL?.replace(/\/$/, '')
const apiKey = process.env.OPENAI_COMPAT_API_KEY
const model = process.env.OPENAI_COMPAT_MODEL
const outputPath = process.env.CACHE_EXPERIMENT_OUTPUT ?? 'cache-prefix-experiment-results.json'
const delayMs = Number.parseInt(process.env.CACHE_EXPERIMENT_DELAY_MS ?? '500', 10)
const period = process.env.CACHE_EXPERIMENT_PERIOD === 'offPeak' ? 'offPeak' : 'peak'
const pricing: TokenPricing = DEEPSEEK_FLASH_PRICING_CNY_PER_MILLION[period]

function printUsage(): void {
  console.log(`P0 cache-prefix control experiment

Required environment:
  OPENAI_COMPAT_BASE_URL   OpenAI-compatible base URL, e.g. https://gateway.example/v1
  OPENAI_COMPAT_API_KEY    API key (never printed or persisted)
  OPENAI_COMPAT_MODEL      Provider model id

Optional environment:
  CACHE_EXPERIMENT_OUTPUT  Result JSON path (default: cache-prefix-experiment-results.json)
  CACHE_EXPERIMENT_DELAY_MS Delay between requests (default: 500)
  CACHE_EXPERIMENT_PERIOD  peak | offPeak (calculates configured CNY estimate)
`)
}

if (process.argv.includes('--help') || process.argv.includes('-h')) {
  printUsage()
  process.exit(0)
}

if (!baseURL || !apiKey || !model) {
  printUsage()
  process.exit(2)
}

const endpoint = `${baseURL}/chat/completions`
const runId = crypto.randomUUID()
const cases = buildExperimentCases(model, runId)
const results: Array<Record<string, unknown>> = []

for (const experimentCase of cases) {
  const started = performance.now()
  let status = 0
  let parsed: unknown
  let parseError = false

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify(experimentCase.body),
    })
    status = response.status
    const text = await response.text()
    try {
      parsed = text ? JSON.parse(text) : undefined
    } catch {
      parseError = true
      parsed = undefined
    }
  } catch (error) {
    const elapsedMs = Math.round(performance.now() - started)
    results.push({
      name: experimentCase.name,
      requestHash: await hashRequest(experimentCase.body),
      status: null,
      elapsedMs,
      networkError: error instanceof Error ? error.name : 'unknown',
    })
    continue
  }

  results.push({
    name: experimentCase.name,
    requestHash: await hashRequest(experimentCase.body),
    ...summarizeResponse(status, parsed, Math.round(performance.now() - started)),
    ...(parsed && typeof parsed === 'object'
      ? {
          estimatedCost: estimateUsageCost(
            (parsed as Record<string, unknown>).usage,
            pricing,
          ),
        }
      : { estimatedCost: null }),
    ...(parseError ? { responseParseError: true } : {}),
  })
  if (delayMs > 0 && experimentCase !== cases[cases.length - 1]) {
    await new Promise(resolve => setTimeout(resolve, delayMs))
  }
}

const output = {
  generatedAt: new Date().toISOString(),
  runId,
  endpointHost: new URL(endpoint).host,
  model,
  pricingPeriod: period,
  pricing: {
    currency: pricing.currency,
    inputPerMillion: pricing.inputPerMillion,
    outputPerMillion: pricing.outputPerMillion,
    cacheReadPerMillion: pricing.cacheReadPerMillion,
    cacheWritePerMillion: pricing.cacheWritePerMillion ?? null,
  },
  cases: results,
  notes: [
    'Each run uses a unique prompt marker to reduce accidental reuse of earlier experiment caches.',
    'Usage fields are provider-reported observations, not billing proof.',
    'estimatedCost is calculated from configured prices and usage; it is not a billed amount.',
    'Cache-write cost is omitted because no separate cache-write price was provided.',
    'Compare same-request-1 and same-request-2 before inferring repeat-hit behavior.',
    'Run this package across sessions/instances when testing TTL or affinity.',
  ],
}
await Bun.write(outputPath, JSON.stringify(output, null, 2) + '\n')
console.log(`Wrote ${results.length} redacted experiment results to ${outputPath}`)

async function hashRequest(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('').slice(0, 16)
}
