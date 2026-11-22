// tests/services/api/provider-error-classify.test.ts
//
// 真实样本驱动的 provider 错误分类回归（计划文档 §6.2）。
//
// 样本来自 `tests/fixtures/provider-errors/`，由
// `scripts/probe-provider-errors.ts` 对真实网关采集，未经手工编辑。
// 这里断言的是「用实测事实固定下来的判定边界」，不是构造出来的理想报文：
//
// - 403 + code=model_not_allowed → 模型权限问题（message 是中文，措辞不可依赖）
// - 1/2/10/50/150 张图片 → 同一段 400 文案，且 1 张就失败
//   ⇒ 模型能力拒绝媒体，**不是** media_size。归成 media_size 会让媒体恢复
//     删掉用户图片再重试，比不恢复更糟。
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { classifyProviderError } from 'src/services/api/protocol/error-classify'
import { normalizeContextLengthMessage } from 'src/services/api/openai-fetch-adapter'

interface ProviderErrorFixture {
  scenario: string
  scenarioKind: string
  status: number
  outcome: 'rejected' | 'accepted' | 'network_error'
  parsedError: {
    type?: string | null
    code?: string | null
    message?: string | null
  } | null
  rawText: string
}

const FIXTURE_DIR = 'tests/fixtures/provider-errors'

function loadFixtures(): Array<ProviderErrorFixture & { file: string }> {
  return readdirSync(FIXTURE_DIR)
    .filter(name => name.endsWith('.json'))
    .map(name => ({
      ...(JSON.parse(
        readFileSync(join(FIXTURE_DIR, name), 'utf8'),
      ) as ProviderErrorFixture),
      file: name,
    }))
}

function classifyFixture(fixture: ProviderErrorFixture) {
  return classifyProviderError({
    code: fixture.parsedError?.code,
    message: fixture.parsedError?.message ?? '',
  })
}

function byScenario(fixtures: Array<ProviderErrorFixture & { file: string }>, name: string) {
  const found = fixtures.find(fixture => fixture.scenario === name)
  if (!found) throw new Error(`缺少探针样本 ${name}（先跑 bun run probe:provider-errors）`)
  return found
}

const fixtures = loadFixtures()

describe('classifyProviderError（真实网关样本）', () => {
  it('样本齐全（否则下面的断言会静默空跑）', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(7)
  })

  it('403 + code=model_not_allowed → model_not_allowed（不依赖中文文案）', () => {
    const fixture = byScenario(fixtures, 'control_invalid_model')
    expect(fixture.status).toBe(403)
    expect(fixture.parsedError?.code).toBe('model_not_allowed')
    // 文案是中文：任何按英文措辞匹配的规则在这里都拿不到结果。
    expect(fixture.parsedError?.message).toContain('令牌无权访问模型')
    expect(classifyFixture(fixture)).toBe('model_not_allowed')
  })

  it('图片梯度场景全部 → other（能力拒绝，不是 media_size / context_length）', () => {
    const ladder = [
      'single_image',
      'images_2',
      'images_10',
      'images_50',
      'many_images',
    ].map(name => byScenario(fixtures, name))

    for (const fixture of ladder) {
      expect(fixture.status).toBe(400)
      expect(classifyFixture(fixture)).toBe('other')
      // 显式反向断言：这是「不得扩进媒体词表」的护栏，比只写 other 更难被误改。
      expect(classifyFixture(fixture)).not.toBe('media_size')
      expect(classifyFixture(fixture)).not.toBe('context_length')
    }

    // 1 张就失败 → 数量无关；各档文案逐字相同 → 数量信息无法从错误中恢复。
    const messages = new Set(ladder.map(fixture => fixture.parsedError?.message))
    expect(messages.size).toBe(1)
  })

  it('1.0M 估算 token 被接受 → 该样本本身不构成 context_length 证据', () => {
    const fixture = byScenario(fixtures, 'context_length')
    expect(fixture.outcome).toBe('accepted')
    expect(fixture.status).toBe(200)
    expect(fixture.parsedError).toBeNull()
    // 没有错误报文可分类：只看 status 无法产出语义类别。
    expect(classifyFixture(fixture)).toBe('other')
  })

  it('2.0M 估算 token 被拒 → 真实超长样本经归一化后是 PTL', () => {
    const fixture = byScenario(fixtures, 'context_length_x2')
    expect(fixture.status).toBe(400)
    // `code` 是无信息的 "400"，唯一可用信号是文案；文案是中英繁三语嵌套的。
    expect(fixture.parsedError?.code).toBe('400')
    expect(fixture.parsedError?.message).toContain('exceeds the model limit')
    expect(fixture.parsedError?.message).toContain('超过了模型上限')

    const normalized = normalizeContextLengthMessage(
      fixture.parsedError?.message ?? '',
      { status: fixture.status, code: fixture.parsedError?.code },
    )
    // errors.ts 只认这个句式（大小写不敏感）→ 压缩/PTL 专用处理才会触发。
    expect(normalized).toMatch(/^prompt is too long/i)
    // 文案不带数字 → gap 不可解析，调用方降级为逐组压缩（不报错）。
    expect(normalized).not.toMatch(/\d+ tokens > \d+ tokens/)
    expect(classifyProviderError({ message: normalized })).toBe(
      'context_length',
    )
  })

  it('媒体能力拒绝不得被当成超长（否则会反复压缩却降不下来）', () => {
    for (const name of ['single_image', 'images_2', 'many_images']) {
      const fixture = byScenario(fixtures, name)
      const normalized = normalizeContextLengthMessage(
        fixture.parsedError?.message ?? '',
        { status: fixture.status, code: fixture.parsedError?.code },
      )
      expect(normalized).not.toMatch(/prompt is too long/i)
      expect(classifyProviderError({ message: normalized })).toBe('other')
    }
  })

  it('Anthropic 侧媒体尺寸措辞仍归 media_size（已确认的旧路径不回退）', () => {
    expect(
      classifyProviderError({ message: 'image exceeds 5 MB maximum: 6000000 bytes' }),
    ).toBe('media_size')
    expect(
      classifyProviderError({ message: 'image dimensions exceed many-image limit' }),
    ).toBe('media_size')
    expect(
      classifyProviderError({ message: 'maximum of 100 PDF pages' }),
    ).toBe('media_size')
  })

  it('上游 code 优先于文案（context_length_exceeded）', () => {
    expect(
      classifyProviderError({ code: 'context_length_exceeded', message: '400 bad' }),
    ).toBe('context_length')
    // 归一化后的文案（shim 产出）在缺 code 时也要能识别。
    expect(
      classifyProviderError({ message: 'prompt is too long: 137500 tokens > 135000' }),
    ).toBe('context_length')
    // 必须带数字才算 PTL 文案；单纯出现 prompt is too long 也按 PTL 处理，
    // 与 errors.ts 既有的 toLowerCase().includes() 判定保持一致。
    expect(classifyProviderError({ message: 'Prompt is too long' })).toBe(
      'context_length',
    )
  })

  it('未知错误 → other', () => {
    expect(classifyProviderError({ message: 'something broke', code: 400 })).toBe(
      'other',
    )
    expect(classifyProviderError({ message: '' })).toBe('other')
  })
})
