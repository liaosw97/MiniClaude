// Stub file - Reactive compact has been removed (ant-only feature)

import type { CompactionResult } from './compact.js'

export type ReactiveCompactOutcome = {
  ok: boolean
  reason: 'too_few_groups' | 'aborted' | 'exhausted' | 'error' | 'media_unstrippable'
  result?: CompactionResult
}

export async function runReactiveCompact<T>(messages: T): Promise<T> {
  return messages
}

export function isReactiveOnlyMode(): boolean {
  return false
}

export function isReactiveCompactEnabled(): boolean {
  return false
}

export function isWithheldPromptTooLong(_message: unknown): boolean {
  return false
}

export function isWithheldMediaSizeError(_message: unknown): boolean {
  return false
}

export async function reactiveCompactOnPromptTooLong(
  _messages: unknown,
  _cacheSafeParams: unknown,
  _options: unknown,
): Promise<ReactiveCompactOutcome> {
  return { ok: false, reason: 'exhausted' }
}

export async function tryReactiveCompact(
  _params: unknown,
): Promise<CompactionResult | undefined> {
  return undefined
}
