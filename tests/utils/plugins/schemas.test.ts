import { describe, expect, it } from 'vitest'
import {
  PluginMarketplaceSchema,
  PluginSourceSchema,
} from '../../../src/utils/plugins/schemas.js'

describe('PluginSourceSchema command sources', () => {
  it('accepts command sources and applies safe defaults', () => {
    const result = PluginSourceSchema().safeParse({
      source: 'command',
      command: 'xcrun agent plugin path --plugin-format claude',
    })

    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data).toEqual({
        source: 'command',
        command: 'xcrun agent plugin path --plugin-format claude',
        timeout: 60,
        mode: 'copy',
      })
    }
  })

  it.each([
    ['', 'empty command'],
    ['echo    /tmp/plugin', 'four consecutive spaces'],
    ['echo /tmp/插件', 'non-ASCII command'],
  ])('rejects %s (%s)', command => {
    expect(
      PluginSourceSchema().safeParse({ source: 'command', command }).success,
    ).toBe(false)
  })
})

describe('PluginMarketplaceSchema plugin isolation', () => {
  it('keeps valid entries when another entry has an unsupported source', () => {
    const result = PluginMarketplaceSchema().safeParse({
      name: 'test-marketplace',
      owner: { name: 'Test' },
      plugins: [
        {
          name: 'valid-plugin',
          source: './plugins/valid-plugin',
        },
        {
          name: 'future-plugin',
          source: { source: 'future-source', value: 'ignored' },
        },
      ],
    })

    expect(result.success).toBe(true)
    if (result.success) {
      expect(result.data.plugins.map(plugin => plugin.name)).toEqual([
        'valid-plugin',
      ])
    }
  })
})
