// tests/utils/cliHighlight.test.ts
import { describe, it, expect } from 'vitest'
import { getCliHighlightPromise } from '../../src/utils/cliHighlight'

describe('cliHighlight（highlight.js 加载适配）', () => {
  it('highlight.js 可加载且 getLanguage 经 default 导出可用（第 35 轮修复点）', async () => {
    const cli = await getCliHighlightPromise()
    expect(cli).not.toBeNull()
  })

  it('supportsLanguage 对已知语言返回 true', async () => {
    const cli = await getCliHighlightPromise()
    expect(cli!.supportsLanguage('typescript')).toBe(true)
    expect(cli!.supportsLanguage('python')).toBe(true)
  })

  it('highlight 返回包含代码片段的 HTML 字符串', async () => {
    const cli = await getCliHighlightPromise()
    const html = cli!.highlight('const x = 1', { language: 'typescript' })
    expect(html).toContain('const x = 1')
  })
})
