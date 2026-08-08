// tests/utils/taskSummary.test.ts
// 覆盖第 30 轮 taskSummary stub 导出（ant-only 功能移除后行为）
import { describe, it, expect } from 'vitest'
import {
  summarizeTask,
  shouldGenerateTaskSummary,
  maybeGenerateTaskSummary,
} from '../../src/utils/taskSummary'

describe('taskSummary（stub，ant-only 功能移除）', () => {
  it('summarizeTask 返回空串', () => {
    expect(summarizeTask()).toBe('')
  })

  it('shouldGenerateTaskSummary 恒 false（外部构建不生成）', () => {
    expect(shouldGenerateTaskSummary()).toBe(false)
  })

  it('maybeGenerateTaskSummary 静默 resolve', async () => {
    await expect(maybeGenerateTaskSummary({})).resolves.toBeUndefined()
  })
})
