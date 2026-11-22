// tests/probe-provider-errors.test.ts
//
// provider 错误样本探针（计划文档 §6.2）：这里只测纯函数与归档不变式，
// 不联网。核心断言：请求正文永不进入 fixture；场景规模符合窗口配置；
// 错误信封能从各家形状里抠出来。
import { describe, expect, it } from 'vitest'
import {
  buildProbeScenarios,
  crc32,
  extractErrorEnvelope,
  formatProbeReport,
  longText,
  normalizeModelName,
  oversizedPngBase64,
  judgePreflight,
  parseProbeArgs,
  selectProviderTarget,
  selectScenarios,
  summarizeProbeResponse,
  type ProbeRecord,
  type ProviderTarget,
} from '../scripts/probe-provider-errors'

const SETTINGS = {
  providers: {
    gw: {
      type: 'openai-compatible',
      model: 'deepseek-v4.1-flash[1m]',
      env: {
        ANTHROPIC_BASE_URL: 'https://gw.example/v1/',
        ANTHROPIC_AUTH_TOKEN: 'sk-secret-value',
      },
      adapterConfig: { contextWindow: 1000 },
    },
    'gw-claude': {
      type: 'anthropic',
      model: 'claude-like',
      env: {
        ANTHROPIC_BASE_URL: 'https://gw.example',
        ANTHROPIC_API_KEY: 'sk-other',
      },
    },
  },
}

describe('parseProbeArgs', () => {
  it('defaults to dry-run and never sends without --yes', () => {
    const config = parseProbeArgs([])
    expect(config.dryRun).toBe(true)
    expect(config.provider).toBe('keketoken')
    expect(config.exceedTokens).toBe(8000)
  })

  it('only leaves dry-run when --yes is present', () => {
    expect(parseProbeArgs(['--yes']).dryRun).toBe(false)
    expect(parseProbeArgs(['--provider', 'gw', '--all']).all).toBe(true)
    expect(parseProbeArgs(['--scenario', 'many_images']).scenarios).toEqual([
      'many_images',
    ])
    expect(
      parseProbeArgs([
        '--scenario',
        'single_image',
        '--scenario',
        'images_10',
      ]).scenarios,
    ).toEqual(['single_image', 'images_10'])
  })
})

describe('selectProviderTarget', () => {
  it('reads endpoint, token and model from provider.env and strips alias suffix', () => {
    const target = selectProviderTarget(SETTINGS, 'gw')
    expect(target).toMatchObject({
      protocol: 'openai-compatible',
      baseUrl: 'https://gw.example/v1',
      token: 'sk-secret-value',
      model: 'deepseek-v4.1-flash',
      contextWindow: 1000,
      tokenSource: 'env.ANTHROPIC_AUTH_TOKEN',
    })
  })

  it('honours anthropic protocol and API key fallback', () => {
    const target = selectProviderTarget(SETTINGS, 'gw-claude')
    expect(target.protocol).toBe('anthropic')
    expect(target.tokenSource).toBe('env.ANTHROPIC_API_KEY')
  })

  it('allows protocol/model overrides and reports unknown providers', () => {
    expect(
      selectProviderTarget(SETTINGS, 'gw', { protocol: 'anthropic', model: 'm' })
        .model,
    ).toBe('m')
    expect(() => selectProviderTarget(SETTINGS, 'nope')).toThrow(/没有 provider/)
    expect(() => selectProviderTarget({}, 'gw')).toThrow(/没有 providers 段/)
  })

  it('normalizeModelName only strips a trailing bracket suffix', () => {
    expect(normalizeModelName('deepseek-v4.1-flash[1m]')).toBe(
      'deepseek-v4.1-flash',
    )
    expect(normalizeModelName('glm-5.3-flash')).toBe('glm-5.3-flash')
  })
})

describe('buildProbeScenarios', () => {
  const target: ProviderTarget = {
    provider: 'gw',
    protocol: 'openai-compatible',
    baseUrl: 'https://gw.example/v1',
    token: 'sk-secret',
    model: 'm',
    contextWindow: 1000,
    tokenSource: 'env.ANTHROPIC_AUTH_TOKEN',
  }

  it('builds one scenario per failure mode and sizes the overflow to the window', () => {
    const scenarios = buildProbeScenarios(target, {
      exceedTokens: 100,
      manyImageCount: 3,
    })
    expect(scenarios.map(scenario => scenario.name)).toEqual([
      'control_invalid_model',
      'context_length',
      'many_images',
      'single_image',
      'images_2',
      'images_10',
      'images_50',
      'context_length_x2',
      'oversized_image',
    ])

    const overflow = scenarios.find(s => s.name === 'context_length')!
    // 1100 tokens → 4400 chars of prompt text.
    const content = (overflow.body.messages as Array<{ content: string }>)[0]!
      .content
    expect(content.length).toBe(4400)

    // 两倍窗口场景用于逼网关真报“超长”。
    const doubled = scenarios.find(s => s.name === 'context_length_x2')!
    expect(
      (doubled.body.messages as Array<{ content: string }>)[0]!.content.length,
    ).toBe(8000)

    const images = scenarios.find(s => s.name === 'many_images')!
    const parts = (images.body.messages as Array<{ content: unknown[] }>)[0]!
      .content
    expect(parts).toHaveLength(4) // text + 3 images

    // 梯度场景：用来区分「不支持图片」与「数量超限」。
    const single = scenarios.find(s => s.name === 'single_image')!
    expect(
      (single.body.messages as Array<{ content: unknown[] }>)[0]!.content,
    ).toHaveLength(2)
    const ten = scenarios.find(s => s.name === 'images_10')!
    expect(
      (ten.body.messages as Array<{ content: unknown[] }>)[0]!.content,
    ).toHaveLength(11)
  })

  it('uses anthropic image blocks on the anthropic protocol', () => {
    const scenarios = buildProbeScenarios(
      { ...target, protocol: 'anthropic' },
      { exceedTokens: 10, manyImageCount: 1 },
    )
    const control = scenarios.find(s => s.name === 'control_invalid_model')!
    expect(control.body.stream).toBe(false)
    const many = scenarios.find(s => s.name === 'many_images')!
    const parts = (many.body.messages as Array<{ content: unknown[] }>)[0]!
      .content[1] as { type: string; source: { type: string } }
    expect(parts.type).toBe('image')
    expect(parts.source.type).toBe('base64')
  })

  it('defaults the excluded exploratory scenario out, --all brings it back', () => {
    const scenarios = buildProbeScenarios(target, {
      exceedTokens: 10,
      manyImageCount: 1,
    })
    expect(
      selectScenarios(scenarios, { scenarios: undefined, all: false }).map(
        scenario => scenario.name,
      ),
    ).toEqual([
      'control_invalid_model',
      'context_length',
      'many_images',
      'single_image',
    ])
    expect(
      selectScenarios(scenarios, { scenarios: undefined, all: true }),
    ).toHaveLength(9)
  })

  it('filters by name and returns nothing for an unknown name', () => {
    expect(
      buildProbeScenarios(target, {
        exceedTokens: 10,
        manyImageCount: 1,
        nameFilter: ['many_images'],
      }).map(scenario => scenario.name),
    ).toEqual(['many_images'])
    expect(
      buildProbeScenarios(target, {
        exceedTokens: 10,
        manyImageCount: 1,
        nameFilter: ['nope'],
      }),
    ).toEqual([])
  })

  it('longText produces roughly the requested token count in 4-char units', () => {
    expect(longText(10).length).toBe(40)
    expect(longText(0)).toBe('')
  })
})

describe('oversizedPngBase64', () => {
  it('emits a PNG signature with a valid IHDR CRC', () => {
    const png = Buffer.from(oversizedPngBase64(20000, 20000), 'base64')
    expect([...png.subarray(0, 8)]).toEqual([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ])
    expect(png.readUInt32BE(8)).toBe(13) // IHDR length
    expect(png.subarray(12, 16).toString('latin1')).toBe('IHDR')
    expect(png.readUInt32BE(16)).toBe(20000)
    expect(png.readUInt32BE(20)).toBe(20000)
    const body = png.subarray(12, 16 + 13)
    expect(png.readUInt32BE(16 + 13)).toBe(crc32(new Uint8Array(body)))
  })

  it('crc32 matches the standard known vector', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926)
  })
})

describe('judgePreflight', () => {
  // 真实捕获（2026-11-23，keketoken）：不存在的模型 → 403 但令牌有效。
  const REAL_MODEL_NOT_ALLOWED = {
    status: 403,
    parsedError: {
      type: 'access_denied',
      code: 'model_not_allowed',
      message: '令牌无权访问模型 deepseek-v4.1-flash__probe_nonexistent',
    },
    rawText:
      '{"error":{"message":"令牌无权访问模型 deepseek-v4.1-flash__probe_nonexistent","type":"access_denied","param":null,"code":"model_not_allowed"}}',
  }

  it('treats the real gateway 403 model_not_allowed as preflight ok', () => {
    expect(judgePreflight(REAL_MODEL_NOT_ALLOWED)).toBe('ok')
  })

  it('flags credential failures from status 401 or key/token codes', () => {
    expect(judgePreflight({ status: 401, parsedError: null, rawText: '' })).toBe(
      'auth_failed',
    )
    expect(
      judgePreflight({
        status: 403,
        parsedError: { code: 'invalid_api_key', message: 'bad key' },
        rawText: '',
      }),
    ).toBe('auth_failed')
    expect(
      judgePreflight({
        status: 401,
        parsedError: { type: 'authentication_error', message: 'nope' },
        rawText: '',
      }),
    ).toBe('auth_failed')
  })

  it('flags Chinese credential wording and does not confuse it with model permission', () => {
    expect(
      judgePreflight({
        status: 400,
        parsedError: { message: '令牌无效' },
        rawText: '',
      }),
    ).toBe('auth_failed')
    expect(
      judgePreflight({
        status: 400,
        parsedError: { message: '请提供 API 密钥' },
        rawText: '',
      }),
    ).toBe('auth_failed')
    // 「无权访问」是权限，不是凭据。
    expect(
      judgePreflight({
        status: 403,
        parsedError: { message: '令牌无权访问该分组' },
        rawText: '',
      }),
    ).toBe('ok')
  })

  it('passes on network errors so the caller can report them separately', () => {
    expect(judgePreflight({ status: null, parsedError: null, rawText: '' })).toBe(
      'ok',
    )
  })
})

describe('summarizeProbeResponse', () => {
  it('flags rejections, extracts the envelope and redacts secrets', () => {
    const summary = summarizeProbeResponse({
      status: 400,
      rawText: JSON.stringify({
        error: {
          type: 'invalid_request_error',
          code: 'context_length_exceeded',
          message: 'too long',
        },
        echo: 'sk-abcdefghijklmnopqrstuvwxyz',
      }),
      headers: { 'content-type': 'application/json' },
    })
    expect(summary.outcome).toBe('rejected')
    expect(summary.parsedError).toMatchObject({
      type: 'invalid_request_error',
      code: 'context_length_exceeded',
    })
    expect(summary.rawText).not.toContain('sk-abcdefghijklmnopqrstuvwxyz')
  })

  it('treats 2xx as accepted and truncates oversized bodies', () => {
    const summary = summarizeProbeResponse({
      status: 200,
      rawText: 'x'.repeat(9000),
      headers: {},
    })
    expect(summary.outcome).toBe('accepted')
    expect(summary.rawText).toHaveLength(8192)
    expect(summary.rawTextTruncated).toBe(true)
  })

  it('handles non-JSON and flat error envelopes', () => {
    expect(extractErrorEnvelope('<html>502 Bad Gateway</html>')).toBeNull()
    expect(extractErrorEnvelope('')).toBeNull()
    expect(extractErrorEnvelope(JSON.stringify({ message: 'plain' }))).toEqual({
      type: undefined,
      code: undefined,
      message: 'plain',
    })
    expect(extractErrorEnvelope(JSON.stringify({ ok: true }))).toBeNull()
  })
})

describe('formatProbeReport', () => {
  it('never prints the token and points at the raw text for classification', () => {
    const target = selectProviderTarget(SETTINGS, 'gw')
    const record: ProbeRecord = {
      schemaVersion: 1,
      capturedAt: '2026-11-23T00:00:00.000Z',
      provider: 'gw',
      protocol: 'openai-compatible',
      endpointHost: 'gw.example',
      requestPath: '/chat/completions',
      model: 'm',
      scenario: 'context_length',
      scenarioKind: 'context_length',
      exploratory: false,
      note: '',
      requestShape: {
        messages: 1,
        contentTypes: ['text'],
        approxPromptTokens: 1,
        approxBytes: 1,
        bodySha256_8: 'deadbeef',
      },
      status: 400,
      outcome: 'rejected',
      elapsedMs: 10,
      responseHeaders: {},
      parsedError: { message: 'prompt is too long' },
      rawText: '{}',
      rawTextTruncated: false,
    }
    const report = formatProbeReport([record], target, 'tests/fixtures/x')
    expect(report).toContain('status=400')
    expect(report).toContain('prompt is too long')
    expect(report).not.toContain('sk-secret-value')
  })
})
