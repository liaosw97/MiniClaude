// Stub file - Auto-update functionality has been removed

import * as React from 'react'

export type AutoUpdaterResult = {
  hasUpdate: boolean
  latestVersion: string | null
  currentVersion: string
  isInstalling: boolean
  installError: string | null
  notifications?: string[]
}

type Props = {
  isUpdating: boolean
  onChangeIsUpdating: (isUpdating: boolean) => void
  onAutoUpdaterResult: (autoUpdaterResult: AutoUpdaterResult) => void
  autoUpdaterResult: AutoUpdaterResult | null
  showSuccessMessage: boolean
  verbose: boolean
  onUpdateResult?: (result: AutoUpdaterResult) => void
}

export function AutoUpdaterWrapper(_props: Props): React.ReactNode {
  // Auto-update functionality has been removed
  return null
}
