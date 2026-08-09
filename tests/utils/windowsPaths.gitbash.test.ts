import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { execSync_DEPRECATED as ExecSyncFn } from '../../src/utils/execSyncWrapper'

// findGitBashPath 使用 memoize，且内部通过 execSync 调用 where.exe / dir。
// 通过 mock execSyncWrapper 的 execSync_DEPRECATED 来模拟 Windows 环境。
vi.mock('../../src/utils/execSyncWrapper', () => ({
  execSync_DEPRECATED: vi.fn(),
}))

// getCwd 用于 where.exe 结果的"当前目录"安全过滤——固定返回值即可
vi.mock('../../src/utils/cwd', () => ({
  getCwd: () => 'C:\\Users\\test\\cwd',
}))

import { execSync_DEPRECATED } from '../../src/utils/execSyncWrapper'

const mockedExec = vi.mocked(execSync_DEPRECATED)

/** 每次动态 import 以绕过 memoize 缓存 */
async function freshFindGitBashPath(): Promise<(typeof import('../../src/utils/windowsPaths'))['findGitBashPath']> {
  vi.resetModules()
  const mod = await import('../../src/utils/windowsPaths')
  return mod.findGitBashPath
}

describe('findGitBashPath (mingw64 布局兼容)', () => {
  beforeEach(() => {
    mockedExec.mockReset()
    delete process.env.CLAUDE_CODE_GIT_BASH_PATH
  })

  afterEach(() => {
    delete process.env.CLAUDE_CODE_GIT_BASH_PATH
  })

  it('当 where.exe 返回 mingw64\\bin\\git.exe（首个）时应继续遍历 cmd\\git.exe 并找到 bash.exe', async () => {
    // 场景：Git for Windows 装在 D:\ProSoftWare\Git，PATH 中 mingw64\bin 在前。
    // where.exe git 返回：
    //   D:\ProSoftWare\Git\mingw64\bin\git.exe   <- 首个候选，直接推导不出 bash.exe
    //   D:\ProSoftWare\Git\cmd\git.exe           <- 继续尝试，能推导出 bash.exe
    mockedExec.mockImplementation((cmd: string) => {
      if (cmd.startsWith('where.exe')) {
        return 'D:\\ProSoftWare\\Git\\mingw64\\bin\\git.exe\r\nD:\\ProSoftWare\\Git\\cmd\\git.exe'
      }
      if (cmd.startsWith('dir ')) {
        const match = cmd.match(/^dir "(.+)"$/)
        const p = match ? match[1] : ''
        if (p === 'D:\\ProSoftWare\\Git\\bin\\bash.exe') {
          return ''
        }
        throw new Error(`dir failed: ${cmd}`)
      }
      return ''
    })

    const findGitBashPath = await freshFindGitBashPath()
    const result = findGitBashPath()
    expect(result).toBe('D:\\ProSoftWare\\Git\\bin\\bash.exe')
  })

  it('保持对标准布局的兼容：where.exe 返回 cmd\\git.exe 时正常工作', async () => {
    mockedExec.mockImplementation((cmd: string) => {
      if (cmd.startsWith('where.exe')) {
        return 'C:\\Program Files\\Git\\cmd\\git.exe'
      }
      if (cmd.startsWith('dir ')) {
        const match = cmd.match(/^dir "(.+)"$/)
        const p = match ? match[1] : ''
        if (p === 'C:\\Program Files\\Git\\bin\\bash.exe') {
          return ''
        }
        throw new Error(`dir failed: ${cmd}`)
      }
      return ''
    })

    const findGitBashPath = await freshFindGitBashPath()
    const result = findGitBashPath()
    expect(result).toBe('C:\\Program Files\\Git\\bin\\bash.exe')
  })
})
