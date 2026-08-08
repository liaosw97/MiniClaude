// Stub file - Assistant command has been removed

import type { FC } from 'react'

export const NewInstallWizard = null as unknown as FC<{
  defaultDir: string
  onInstalled: (dir: string) => void
  onCancel: () => void
  onError: (message: string) => void
}>

export const computeDefaultInstallDir = async (): Promise<string> => ''

export default {
  type: 'local-jsx' as const,
  name: 'assistant',
  description: 'Assistant command (removed)',
  source: 'builtin' as const,
  async render() {
    return null
  },
}
