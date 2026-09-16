import { describe, it, expect } from 'vitest'
import { execa } from 'execa'
import { execFileNoThrowWithCwd } from '../../src/utils/execFileNoThrow'

/**
 * 回归测试：execa 9.x 把选项 `signal` 改名为 `cancelSignal`。
 * 传旧名会抛 "The \"signal\" option has been renamed to \"cancelSignal\""，
 * 使 2026-09-04 会话中 git ls-files 连续失败 121 次并退化到 ripgrep。
 */
describe('execFileNoThrowWithCwd / execa 选项名', () => {
  it('execa 9.x 对旧选项名 signal 会报错（锁定上游行为）', () => {
    const ac = new AbortController()
    // 注意：execa 对已改名选项是**同步抛出**，不是 rejected promise
    expect(() =>
      execa(process.execPath, ['-e', ''], {
        signal: ac.signal,
        reject: false,
      } as never),
    ).toThrow(/renamed to "cancelSignal"/)
  })

  it('execFileNoThrowWithCwd 传 abortSignal 时不再触发改名错误', async () => {
    const ac = new AbortController()
    const result = await execFileNoThrowWithCwd(
      process.execPath,
      ['-e', 'process.stdout.write("ok")'],
      { abortSignal: ac.signal, timeout: 10_000 },
    )
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('ok')
    expect(result.error).toBeUndefined()
  })

  it('abortSignal 已中止时请求会失败而不是静默成功', async () => {
    const ac = new AbortController()
    ac.abort()
    const result = await execFileNoThrowWithCwd(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 5000)'],
      { abortSignal: ac.signal, timeout: 10_000 },
    )
    expect(result.code).not.toBe(0)
  })

  it('始终 resolve，不抛异常（execa reject=false 语义）', async () => {
    const result = await execFileNoThrowWithCwd(
      process.execPath,
      ['-e', 'process.exit(3)'],
      { timeout: 10_000 },
    )
    expect(result.code).toBe(3)
  })
})
