// tests/utils/execFileNoThrowPortable.test.ts
import { describe, it, expect } from 'vitest'
import { execSyncWithDefaults_DEPRECATED } from '../../src/utils/execFileNoThrowPortable'

describe('execSyncWithDefaults_DEPRECATED（execaSync 兼容层）', () => {
  it('执行简单命令并返回 stdout', () => {
    const out = execSyncWithDefaults_DEPRECATED('echo hello-from-test')
    expect(out).toBe('hello-from-test')
  })

  it('失败命令返回 null（不抛错）', () => {
    const out = execSyncWithDefaults_DEPRECATED('exit 3')
    expect(out).toBeNull()
  })

  it('带 options 调用（stdio 数组）正常执行', () => {
    const out = execSyncWithDefaults_DEPRECATED('echo with-options', {
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    expect(out).toBe('with-options')
  })
})
