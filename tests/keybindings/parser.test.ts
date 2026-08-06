import { describe, it, expect } from 'vitest'
import {
  parseKeystroke,
  parseChord,
  keystrokeToString,
  chordToString,
  parseBindings,
} from '../../src/keybindings/parser.js'
import type { KeybindingBlock } from '../../src/keybindings/types.js'

describe('keybindings/parser (MiniClaude 重建类型后)', () => {
  describe('parseKeystroke', () => {
    it('解析单键', () => {
      expect(parseKeystroke('t')).toEqual({
        key: 't',
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
        super: false,
      })
    })

    it('解析修饰键组合', () => {
      expect(parseKeystroke('ctrl+shift+k')).toEqual({
        key: 'k',
        ctrl: true,
        alt: false,
        shift: true,
        meta: false,
        super: false,
      })
    })

    it('支持 control/opt/command/win 别名', () => {
      expect(parseKeystroke('control+option+command+w')).toEqual({
        key: 'w',
        ctrl: true,
        alt: true,
        shift: false,
        meta: false,
        super: true,
      })
      expect(parseKeystroke('win+l')).toEqual({
        key: 'l',
        ctrl: false,
        alt: false,
        shift: false,
        meta: false,
        super: true,
      })
    })

    it('将 esc/return 映射为可读名称', () => {
      expect(parseKeystroke('esc').key).toBe('escape')
      expect(parseKeystroke('return').key).toBe('enter')
    })
  })

  describe('parseChord', () => {
    it('解析单个按键', () => {
      const chord = parseChord('ctrl+k')
      expect(chord).toHaveLength(1)
      expect(chord[0]?.key).toBe('k')
      expect(chord[0]?.ctrl).toBe(true)
    })

    it('解析组合键序列（空格分隔）', () => {
      const chord = parseChord('ctrl+k ctrl+s')
      expect(chord).toHaveLength(2)
      expect(chord[0]?.key).toBe('k')
      expect(chord[1]?.key).toBe('s')
    })

    it('空格键作为独立绑定而非分隔符', () => {
      const chord = parseChord(' ')
      expect(chord).toHaveLength(1)
      expect(chord[0]?.key).toBe(' ')
    })
  })

  describe('keystrokeToString / chordToString', () => {
    it('往返：toString 输出可再次解析', () => {
      const original = parseKeystroke('ctrl+shift+k')
      const str = keystrokeToString(original)
      const reparsed = parseKeystroke(str)
      expect(reparsed).toEqual(original)
    })

    it('super 显示为 cmd', () => {
      const str = keystrokeToString(parseKeystroke('super+p'))
      expect(str).toContain('cmd')
    })

    it('chordToString 用空格连接', () => {
      expect(chordToString(parseChord('ctrl+k ctrl+s'))).toBe('ctrl+k ctrl+s')
    })
  })

  describe('parseBindings（对象映射 → ParsedBinding[]）', () => {
    it('将 KeybindingBlock 的对象映射展开为扁平 ParsedBinding', () => {
      const blocks: KeybindingBlock[] = [
        {
          context: 'Global',
          bindings: {
            'ctrl+c': 'app:interrupt',
            'ctrl+d': 'app:exit',
          },
        },
        {
          context: 'Chat',
          bindings: {
            'ctrl+k': 'chat:clear',
          },
        },
      ]
      const result = parseBindings(blocks)
      expect(result).toHaveLength(3)
      expect(result[0]).toEqual({
        chord: [expect.objectContaining({ key: 'c', ctrl: true })],
        action: 'app:interrupt',
        context: 'Global',
      })
      expect(result[2]).toEqual(
        expect.objectContaining({
          action: 'chat:clear',
          context: 'Chat',
        }),
      )
    })

    it('支持 null 解除绑定', () => {
      const blocks: KeybindingBlock[] = [
        {
          context: 'Global',
          bindings: { 'ctrl+t': null },
        },
      ]
      const result = parseBindings(blocks)
      expect(result[0]?.action).toBeNull()
    })

    it('空绑定块返回空数组', () => {
      expect(parseBindings([])).toEqual([])
    })
  })
})
