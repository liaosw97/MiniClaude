// tests/docs/plan-anchors.test.ts
//
// 文档锚点回归：docs/2026-11-01-cache-prefix-optimization-plan.md 里引用的
// `路径#符号` 必须仍然存在。行号会随提交漂移，符号锚点不会——重命名/删除符号时
// 这个用例会红，提醒同步文档（计划 §10 A4）。
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const DOC_PATH = 'docs/2026-11-01-cache-prefix-optimization-plan.md'
const ROOT = process.cwd()

/** 去掉围栏代码块：里面的 ``` 会破坏行内代码配对 */
function stripFencedCode(text: string): string {
  const lines: string[] = []
  let inFence = false
  for (const line of text.split(/\r?\n/)) {
    if (line.trimStart().startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (!inFence) lines.push(line)
  }
  return lines.join('\n')
}

type Anchor = { file: string; symbol: string; raw: string }

function collectAnchors(text: string): Anchor[] {
  const anchors: Anchor[] = []
  for (const match of stripFencedCode(text).matchAll(/`([^`\n]+)`/g)) {
    const span = (match[1] ?? '').trim()
    const parsed = /^((?:src|scripts|tests|docs)\/[\w./-]+)#([\w$.]+)$/.exec(span)
    if (!parsed) continue
    anchors.push({ file: parsed[1]!, symbol: parsed[2]!, raw: span })
  }
  return anchors
}

describe('缓存方案文档的代码锚点', () => {
  const doc = readFileSync(resolve(ROOT, DOC_PATH), 'utf8')
  const anchors = collectAnchors(doc)

  it('在文档里找到了锚点（防止解析失效导致空跑）', () => {
    expect(anchors.length).toBeGreaterThan(30)
  })

  it('每个 `路径#符号` 的文件都存在且包含该符号', () => {
    const missingFiles: string[] = []
    const missingSymbols: string[] = []

    for (const anchor of anchors) {
      const absolute = resolve(ROOT, anchor.file)
      if (!existsSync(absolute)) {
        missingFiles.push(anchor.raw)
        continue
      }
      if (!readFileSync(absolute, 'utf8').includes(anchor.symbol)) {
        missingSymbols.push(anchor.raw)
      }
    }

    expect(missingFiles, `文档引用了不存在的文件：\n${missingFiles.join('\n')}`).toEqual([])
    expect(missingSymbols, `文档引用的符号已不存在：\n${missingSymbols.join('\n')}`).toEqual([])
  })
})
