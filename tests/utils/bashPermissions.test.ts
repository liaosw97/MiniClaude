// tests/utils/bashPermissions.test.ts
// 覆盖第 34 轮 bashPermissions 判别修复所在的前缀提取逻辑
import { describe, it, expect, afterAll } from 'vitest'
import {
  getSimpleCommandPrefix,
  getFirstWordPrefix,
} from '../../src/tools/BashTool/bashPermissions'

const REAL_USER_TYPE = process.env.USER_TYPE
afterAll(() => {
  if (REAL_USER_TYPE === undefined) delete process.env.USER_TYPE
  else process.env.USER_TYPE = REAL_USER_TYPE
})

describe('getSimpleCommandPrefix', () => {
  it('识别子命令前缀', () => {
    expect(getSimpleCommandPrefix('npm run build')).toBe('npm run')
    expect(getSimpleCommandPrefix('git commit -m "x"')).toBe('git commit')
  })

  it('安全 env 前缀被跳过', () => {
    expect(getSimpleCommandPrefix('NODE_ENV=prod npm run build')).toBe('npm run')
  })

  it('非安全 env 前缀返回 null（规则永远无法匹配）', () => {
    process.env.USER_TYPE = 'external'
    expect(getSimpleCommandPrefix('MY_VAR=val npm run build')).toBeNull()
  })

  it('标志/文件名/数字不是子命令', () => {
    expect(getSimpleCommandPrefix('ls -la')).toBeNull()
    expect(getSimpleCommandPrefix('cat file.txt')).toBeNull()
    expect(getSimpleCommandPrefix('chmod 755 file')).toBeNull()
  })

  it('单 token 命令返回 null', () => {
    expect(getSimpleCommandPrefix('python3')).toBeNull()
  })

  it('空输入返回 null', () => {
    expect(getSimpleCommandPrefix('   ')).toBeNull()
  })
})

describe('getFirstWordPrefix', () => {
  it('提取第一个单词（UI 可编辑起点）', () => {
    process.env.USER_TYPE = 'external'
    expect(getFirstWordPrefix('python3 file.py')).toBe('python3')
    expect(getFirstWordPrefix('git status')).toBe('git')
  })

  it('安全 env 前缀被跳过', () => {
    process.env.USER_TYPE = 'external'
    expect(getFirstWordPrefix('NODE_ENV=prod npm run build')).toBe('npm')
  })

  it('非安全 env 前缀返回 null', () => {
    process.env.USER_TYPE = 'external'
    expect(getFirstWordPrefix('MY_VAR=val npm run')).toBeNull()
  })

  it('空输入返回 null', () => {
    process.env.USER_TYPE = 'external'
    expect(getFirstWordPrefix('')).toBeNull()
  })
})
