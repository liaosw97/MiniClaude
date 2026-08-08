// tests/utils/generators.test.ts
import { describe, it, expect } from 'vitest'
import { all } from '../../src/utils/generators'

async function* seq(values: number[], delayMs = 0): AsyncGenerator<number, void> {
  for (const v of values) {
    if (delayMs) await new Promise(r => setTimeout(r, delayMs))
    yield v
  }
}

async function collect(g: AsyncGenerator<number, void>): Promise<number[]> {
  const out: number[] = []
  for await (const v of g) out.push(v)
  return out
}

describe('all() 并发执行生成器', () => {
  it('合并所有生成器的输出（保序由消费方决定，这里验证值齐全）', async () => {
    const values = await collect(all([seq([1, 2]), seq([3, 4])]))
    expect(values.slice().sort()).toEqual([1, 2, 3, 4])
  })

  it('空输入立即结束', async () => {
    expect(await collect(all([]))).toEqual([])
  })

  it('并发上限：delay 长时，短序列先完成且不被 cap 卡死', async () => {
    // 两个序列，第一个慢；cap=1 时也应收敛全部值
    const slow = seq([1], 30)
    const fast = seq([2, 3], 5)
    const values = await collect(all([slow, fast], 1))
    expect(values.slice().sort()).toEqual([1, 2, 3])
  })

  it('生成器产出 undefined 时跳过（A | void 兼容）', async () => {
    async function* withVoid(): AsyncGenerator<number | void, void> {
      yield undefined as unknown as number
      yield 42
    }
    const values = await collect(all([withVoid() as AsyncGenerator<number, void>]))
    expect(values).toEqual([42])
  })
})
