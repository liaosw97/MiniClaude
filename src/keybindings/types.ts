/**
 * Keybinding type definitions.
 *
 * NOTE: MiniClaude 本地改造版 —— 与上游恢复版不同：
 * - `KeybindingBlock.bindings` 为**对象映射**（`Record<string, string | null>`），上游为数组
 * - `ParsedBinding` 含 `chord`（组合键序列）+ `context`，上游为 `keys`
 * - `ParsedKeystroke` 含 `super` 修饰键
 * 此文件按本地消费者用法重建（defaultBindings / parser / resolver / validate / template 等）。
 */

export type KeybindingContextName = string
export type KeybindingAction = string

export type ParsedKeystroke = {
  key?: string
  ctrl?: boolean
  alt?: boolean
  shift?: boolean
  meta?: boolean
  super?: boolean
}

/** 组合键序列（如 "ctrl+k ctrl+s" 解析为两个 ParsedKeystroke） */
export type Chord = ParsedKeystroke[]

export type KeybindingBlock = {
  context?: KeybindingContextName
  /** 对象映射：快捷键字符串 → action（null 表示解除绑定） */
  bindings: Record<string, KeybindingAction | null>
}

export type ParsedBinding = {
  chord: Chord
  action: KeybindingAction | null
  context: KeybindingContextName
}
