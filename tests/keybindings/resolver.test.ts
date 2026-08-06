import { describe, it, expect } from 'vitest'
import { parseBindings, parseChord } from '../../src/keybindings/parser.js'
import { resolveKey } from '../../src/keybindings/resolver.js'
import type { Key } from '../../src/ink.js'
import type { KeybindingBlock } from '../../src/keybindings/types.js'

/** 构造一个 Ink Key 对象（匹配 getKeyName 的字段） */
function makeKey(overrides: Partial<Key> = {}): Key {
  return {
    escape: false,
    return: false,
    tab: false,
    backspace: false,
    delete: false,
    upArrow: false,
    downArrow: false,
    leftArrow: false,
    rightArrow: false,
    pageUp: false,
    pageDown: false,
    wheelUp: false,
    wheelDown: false,
    home: false,
    end: false,
    ctrl: false,
    meta: false,
    shift: false,
    alt: false,
    super: false,
    ...overrides,
  } as Key
}

const DEFAULT_BLOCKS: KeybindingBlock[] = [
  {
    context: 'Global',
    bindings: {
      'ctrl+c': 'app:interrupt',
      'ctrl+t': 'app:toggleTodos',
      'ctrl+t': null, // 后出现者覆盖（unbind）
    },
  },
  {
    context: 'Chat',
    bindings: {
      'ctrl+k': 'chat:clear',
    },
  },
]

describe('keybindings/resolver', () => {
  const bindings = parseBindings(DEFAULT_BLOCKS)

  it('匹配单键绑定并返回 action', () => {
    const result = resolveKey('c', makeKey({ ctrl: true }), ['Global'], bindings)
    expect(result).toEqual({ type: 'match', action: 'app:interrupt' })
  })

  it('上下文不匹配时返回 none', () => {
    const result = resolveKey('k', makeKey({ ctrl: true }), ['Global'], bindings)
    expect(result).toEqual({ type: 'none' })
  })

  it('匹配指定上下文的绑定', () => {
    const result = resolveKey('k', makeKey({ ctrl: true }), ['Chat'], bindings)
    expect(result).toEqual({ type: 'match', action: 'chat:clear' })
  })

  it('null 绑定（解除）返回 unbound', () => {
    const result = resolveKey('t', makeKey({ ctrl: true }), ['Global'], bindings)
    expect(result).toEqual({ type: 'unbound' })
  })

  it('未绑定按键返回 none', () => {
    const result = resolveKey('x', makeKey({ ctrl: true }), ['Global'], bindings)
    expect(result).toEqual({ type: 'none' })
  })

  it('无活动上下文时返回 none', () => {
    const result = resolveKey('c', makeKey({ ctrl: true }), [], bindings)
    expect(result).toEqual({ type: 'none' })
  })

  it('escape 键名映射（getKeyName）', () => {
    const escapeBindings = parseBindings([
      { context: 'Global', bindings: { escape: 'app:closeModal' } },
    ])
    const result = resolveKey('', makeKey({ escape: true }), ['Global'], escapeBindings)
    expect(result).toEqual({ type: 'match', action: 'app:closeModal' })
  })

  it('组合键（chord.length > 1）不参与单键解析', () => {
    const chordBindings = parseBindings([
      { context: 'Global', bindings: { 'ctrl+k ctrl+s': 'app:saveAll' } },
    ])
    const result = resolveKey('k', makeKey({ ctrl: true }), ['Global'], chordBindings)
    expect(result).toEqual({ type: 'none' })
  })
})
