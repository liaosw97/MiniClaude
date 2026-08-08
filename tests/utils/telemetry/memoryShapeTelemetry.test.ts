// tests/utils/telemetry/memoryShapeTelemetry.test.ts
// 覆盖第 34 轮 memoryShapeTelemetry stub 导出（logMemoryRecallShape/logMemoryWriteShape）
import { describe, it, expect } from 'vitest'
import {
  recordMemoryShapeTelemetry,
  logMemoryRecallShape,
  logMemoryWriteShape,
} from '../../../src/memdir/memoryShapeTelemetry'

describe('memoryShapeTelemetry（stub）', () => {
  it('各函数调用不抛错（无操作实现）', () => {
    expect(() => recordMemoryShapeTelemetry()).not.toThrow()
    expect(() => logMemoryRecallShape([], [])).not.toThrow()
    expect(() => logMemoryWriteShape('Tool', {}, '/path', {})).not.toThrow()
  })
})
