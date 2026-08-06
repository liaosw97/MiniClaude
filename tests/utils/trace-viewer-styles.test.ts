import { describe, it, expect } from 'vitest'
import { VIEWER_CSS } from '../../src/services/trace/viewer/src/viewer/styles/viewer.js'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const cssPath = join(
  __dirname,
  '../../src/services/trace/viewer/src/viewer/styles/viewer.css',
)

describe('trace viewer styles/viewer（本次新增模块）', () => {
  it('VIEWER_CSS 与 viewer.css 文件内容一致', () => {
    const cssContent = readFileSync(cssPath, 'utf-8')
    expect(VIEWER_CSS).toBe(cssContent)
  })

  it('CSS 包含关键样式规则', () => {
    expect(VIEWER_CSS).toContain('.sidebar')
    expect(VIEWER_CSS).toContain('.sidebar-item')
    expect(VIEWER_CSS.length).toBeGreaterThan(500)
  })
})
