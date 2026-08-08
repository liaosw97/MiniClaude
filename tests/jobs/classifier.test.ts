// tests/jobs/classifier.test.ts
// 覆盖第 30 轮 classifier stub 导出（classifyAndWriteState）
import { describe, it, expect } from 'vitest'
import { runClassifier, classifyAndWriteState } from '../../src/jobs/classifier'

describe('jobs/classifier（stub，ant-only 功能移除）', () => {
  it('runClassifier 返回 null 不抛错', async () => {
    expect(await runClassifier()).toBeNull()
  })

  it('classifyAndWriteState 返回 null 不抛错', async () => {
    expect(await classifyAndWriteState({}, [])).toBeNull()
  })
})
