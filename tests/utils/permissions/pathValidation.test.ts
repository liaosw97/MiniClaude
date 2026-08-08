// tests/utils/permissions/pathValidation.test.ts
// 覆盖第 34 轮 checkPathSafetyForAutoEdit 判别修复所在的路径校验体系
import { describe, it, expect } from 'vitest'
import { homedir } from 'os'
import {
  formatDirectoryList,
  getGlobBaseDirectory,
  expandTilde,
  isDangerousRemovalPath,
  validatePath,
} from '../../../src/utils/permissions/pathValidation'

// Windows 上 homedir() 读 USERPROFILE、Unix 读 HOME —— 不设环境变量，用真实值断言
const HOME = homedir().replace(/[\\/]+/g, '/')

describe('formatDirectoryList', () => {
  it('5 个以内全部列出', () => {
    expect(formatDirectoryList(['/a', '/b', '/c'])).toBe("'/a', '/b', '/c'")
  })

  it('超过 5 个省略为 "and N more"', () => {
    const out = formatDirectoryList(['/a', '/b', '/c', '/d', '/e', '/f', '/g'])
    expect(out).toContain("'/a', '/b', '/c', '/d', '/e'")
    expect(out).toContain('and 2 more')
  })

  it('空数组返回空串', () => {
    expect(formatDirectoryList([])).toBe('')
  })
})

describe('getGlobBaseDirectory', () => {
  it('无 glob 返回原路径', () => {
    expect(getGlobBaseDirectory('/a/b/c.txt')).toBe('/a/b/c.txt')
  })

  it('提取 glob 前的目录', () => {
    expect(getGlobBaseDirectory('/path/to/*.txt')).toBe('/path/to')
    expect(getGlobBaseDirectory('/path/[abc]/file')).toBe('/path')
  })

  it('windows 反斜杠分隔符', () => {
    expect(getGlobBaseDirectory('C:\\dir\\*.txt')).toBe('C:\\dir')
  })

  it('根目录 glob 返回 /', () => {
    expect(getGlobBaseDirectory('/*.txt')).toBe('/')
  })
})

describe('expandTilde', () => {
  it('~ 展开为 home', () => {
    expect(expandTilde('~').replace(/[\\/]+/g, '/')).toBe(HOME)
  })

  it('~/ 展开为 home + 路径', () => {
    expect(expandTilde('~/docs/file.txt').replace(/[\\/]+/g, '/')).toBe(`${HOME}/docs/file.txt`)
  })

  it('~user 不展开（安全：留给 shell 校验拒绝）', () => {
    expect(expandTilde('~root/.ssh/id_rsa')).toBe('~root/.ssh/id_rsa')
  })

  it('普通路径原样返回', () => {
    expect(expandTilde('/tmp/x')).toBe('/tmp/x')
  })
})

describe('isDangerousRemovalPath（rm 安全）', () => {
  it('通配符与根目录危险', () => {
    expect(isDangerousRemovalPath('*')).toBe(true)
    expect(isDangerousRemovalPath('/path/*')).toBe(true)
    expect(isDangerousRemovalPath('/')).toBe(true)
  })

  it('home 目录危险', () => {
    expect(isDangerousRemovalPath(HOME)).toBe(true)
  })

  it('根目录直接子目录危险，但更深路径安全', () => {
    expect(isDangerousRemovalPath('/usr')).toBe(true)
    expect(isDangerousRemovalPath('/tmp')).toBe(true)
    expect(isDangerousRemovalPath('/usr/local')).toBe(false)
    expect(isDangerousRemovalPath('/home/user/proj')).toBe(false)
  })

  it('windows 盘符根与直接子目录危险', () => {
    expect(isDangerousRemovalPath('C:\\')).toBe(true)
    expect(isDangerousRemovalPath('C:\\Windows')).toBe(true)
    // 深度路径安全（非盘符直接子目录、非 home）
    expect(isDangerousRemovalPath('C:\\Program Files\\App')).toBe(false)
  })
})

describe('validatePath 安全拒绝分支（在文件系统访问之前）', () => {
  const ctx = { mode: 'default' } as never

  it('拒绝 UNC 路径（凭据泄露）', () => {
    const r = validatePath('\\\\server\\share\\file', '/cwd', ctx, 'read')
    expect(r.allowed).toBe(false)
  })

  it('拒绝 ~ 变体（~user、~+、~-）', () => {
    for (const p of ['~root/.ssh/id_rsa', '~+/file', '~-']) {
      expect(validatePath(p, '/cwd', ctx, 'read').allowed).toBe(false)
    }
  })

  it('拒绝 shell 展开语法（$、%、=）', () => {
    expect(validatePath('$HOME/.bashrc', '/cwd', ctx, 'read').allowed).toBe(false)
    expect(validatePath('${VAR}/x', '/cwd', ctx, 'read').allowed).toBe(false)
    expect(validatePath('%TEMP%\\x', '/cwd', ctx, 'read').allowed).toBe(false)
    expect(validatePath('=rg', '/cwd', ctx, 'read').allowed).toBe(false)
  })

  it('write/create 拒绝 glob 模式', () => {
    expect(validatePath('/allowed/*.txt', '/cwd', ctx, 'write').allowed).toBe(false)
    expect(validatePath('/allowed/*.txt', '/cwd', ctx, 'create').allowed).toBe(false)
  })
})
