// tests/utils/filePersistence/filePersistence.test.ts
// 覆盖第 33 轮 filePersistence result.success === true 判别修复的宿主
import { describe, it, expect } from 'vitest'
import { isFilePersistenceEnabled } from '../../../src/utils/filePersistence/filePersistence'

describe('filePersistence', () => {
  it('isFilePersistenceEnabled 默认 false（FILE_PERSISTENCE feature 关闭）', () => {
    // 外部构建 feature 未启用 → 不触发任何持久化路径
    expect(isFilePersistenceEnabled()).toBe(false)
  })
})
