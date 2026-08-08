// tests/services/api/referral.test.ts
// 覆盖第 33 轮 referral stub 签名重建（formatCreditAmount 加参）
import { describe, it, expect } from 'vitest'
import {
  formatCreditAmount,
  getCachedReferrerReward,
  getCachedRemainingPasses,
} from '../../../src/services/api/referral'

describe('referral（stub，云服务功能移除）', () => {
  it('formatCreditAmount 返回 null（无金额可格式化）', () => {
    expect(formatCreditAmount(100)).toBeNull()
    expect(formatCreditAmount({ amount: 5 })).toBeNull()
  })

  it('getCachedReferrerReward 返回 null', () => {
    expect(getCachedReferrerReward()).toBeNull()
  })

  it('getCachedRemainingPasses 返回 0', () => {
    expect(getCachedRemainingPasses()).toBe(0)
  })
})
