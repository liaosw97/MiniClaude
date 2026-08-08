// tests/utils/sedValidation.test.ts
// 覆盖第 34 轮 sedValidation 判别修复（isLinePrintingCommand 的 ValidationResult 判别）
// isLinePrintingCommand 内部标注 "@internal Exported for testing"
import { describe, it, expect } from 'vitest'
import { isLinePrintingCommand } from '../../src/tools/BashTool/sedValidation'

describe('isLinePrintingCommand（sed -n 打印模式）', () => {
  it('sed -n 打印单行 → true', () => {
    expect(isLinePrintingCommand('sed -n 1p file.txt', ['1p'])).toBe(true)
  })

  it('sed -n 打印范围 → true', () => {
    expect(isLinePrintingCommand('sed -n 1,5p file.txt', ['1,5p'])).toBe(true)
  })

  it('分号分隔的多个打印命令 → true', () => {
    expect(isLinePrintingCommand("sed -n '1p;2p;3p' file.txt", ['1p;2p;3p'])).toBe(true)
  })

  it('组合标志 -nE → true（字符级校验）', () => {
    expect(isLinePrintingCommand('sed -nE 1p file.txt', ['1p'])).toBe(true)
  })

  it('替换命令（s///）不是打印 → false', () => {
    expect(isLinePrintingCommand("sed 's/a/b/' file.txt", ['s/a/b/'])).toBe(false)
  })

  it('缺少 -n 标志 → false', () => {
    expect(isLinePrintingCommand('sed 1p file.txt', ['1p'])).toBe(false)
  })

  it('无表达式 → false', () => {
    expect(isLinePrintingCommand('sed -n file.txt', [])).toBe(false)
  })

  it('非 sed 命令 → false', () => {
    expect(isLinePrintingCommand('grep foo file.txt', ['1p'])).toBe(false)
  })

  it('危险标志（-i 原地编辑）→ false', () => {
    expect(isLinePrintingCommand("sed -i -n 1p file.txt", ['1p'])).toBe(false)
  })
})
