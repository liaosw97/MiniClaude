// tests/helpers/features.ts
//
// 显式打开实验特性的逃生通道。
//
// `tests/setup.ts` 把 bun:bundle 的 `feature()` 一律 mock 成 false，因此
// 「测试全绿」不能证明任何 feature-开启路径可用（计划 §3.2 / 附录 A 第 3 步）。
// 需要验证开关路径时：
//
//   await withFeatures(['HISTORY_SNIP'], async () => { ... })
//
// 用例结束后必定恢复原实现，避免把「恒 true」泄漏到后续用例。
import { vi } from 'vitest'

export async function withFeatures<T>(
  names: readonly string[],
  fn: () => T | Promise<T>,
): Promise<T> {
  const { feature } = await import('bun:bundle')
  const mocked = vi.mocked(feature)
  const previous = mocked.getMockImplementation()
  mocked.mockImplementation((name: string) => names.includes(name))
  try {
    return await fn()
  } finally {
    mocked.mockImplementation(previous ?? (() => false))
  }
}
