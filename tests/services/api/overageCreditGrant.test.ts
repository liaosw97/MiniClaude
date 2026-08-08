// tests/services/api/overageCreditGrant.test.ts
// 覆盖第 33 轮 formatGrantAmount stub 签名重建
import { describe, it, expect } from 'vitest'
import { formatGrantAmount } from '../../../src/services/api/overageCreditGrant'

describe('overageCreditGrant（stub，云服务功能移除）', () => {
  it('formatGrantAmount 返回 null（无 grant 信息展示）', () => {
    expect(formatGrantAmount({})).toBeNull()
  })
})
