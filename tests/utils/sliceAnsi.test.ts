// tests/utils/sliceAnsi.test.ts
// 覆盖第 33 轮 sliceAnsi 的 ControlCode 收窄修复（token.type === 'char'）
import { describe, it, expect } from 'vitest'
import sliceAnsi from '../../src/utils/sliceAnsi'

const RED = '\u001b[31m'
const RESET = '\u001b[0m'

describe('sliceAnsi', () => {
  it('纯文本按显示宽度切片', () => {
    expect(sliceAnsi('hello world', 0, 5)).toBe('hello')
    expect(sliceAnsi('hello world', 6)).toBe('world')
  })

  it('保留切片内 ANSI 颜色代码并生成 undo 序列', () => {
    const s = `${RED}red text${RESET} plain`
    const sliced = sliceAnsi(s, 0, 3)
    // 红色代码必须保留在输出中，且以 undo 代码结束（关闭颜色）
    expect(sliced).toContain(RED)
    expect(sliced).toMatch(/\u001b\[[0-9;]*m$/)
    // 去掉 ANSI 后是前 3 个字符
    const bare = sliced.replace(/\u001b\[[0-9;]*m/g, '')
    expect(bare).toBe('red')
  })

  it('从中间切出时，颜色代码被重新应用到切片', () => {
    const s = `${RED}abcdef${RESET}`
    // 切片 "cd"（中间），应包含红色代码包裹
    const sliced = sliceAnsi(s, 2, 4)
    expect(sliced).toContain(RED)
    expect(sliced.replace(/\u001b\[[0-9;]*m/g, '')).toBe('cd')
  })

  it('零宽组合字符不截断切片（Devanagari 组合标记）', () => {
    // भ + ा = 1 个显示单元；end=1 必须包含 ा
    const s = '\u092d\u093e' // भा
    expect(sliceAnsi(s, 0, 1)).toBe('\u092d\u093e')
  })

  it('空切片（start===end）返回空串（即使起始是零宽字符）', () => {
    expect(sliceAnsi('\u200d', 0, 0)).toBe('')
    expect(sliceAnsi('abc', 1, 1)).toBe('')
  })

  it('全宽字符（CJK）按 2 个显示单元计宽', () => {
    expect(sliceAnsi('中文abc', 0, 2)).toBe('中')
    expect(sliceAnsi('中文abc', 2, 4)).toBe('文')
  })

  it('osc8 超链接序列被正确保留', () => {
    const osc8 =
      '\u001b]8;;https://example.com\u0007link\u001b]8;;\u0007'
    const sliced = sliceAnsi(osc8, 0, 4)
    expect(sliced).toContain('https://example.com')
    expect(sliced.replace(/\u001b\][^\u0007]*\u0007/g, '')).toContain('link')
  })
})
