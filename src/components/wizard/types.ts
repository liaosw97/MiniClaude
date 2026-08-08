import type * as React from 'react'

export type WizardContextValue<T = Record<string, unknown>> = {
  currentStepIndex: number
  totalSteps: number
  wizardData: T
  setWizardData: React.Dispatch<React.SetStateAction<T>>
  updateWizardData: (updates: Partial<T>) => void
  goNext: () => void
  goBack: () => void
  goToStep: (step: number) => void
  cancel: () => void
  title?: string
  showStepCounter?: boolean
}

export type WizardProviderProps<T = Record<string, unknown>> = {
  steps: WizardStepComponent[]
  initialData?: T
  onComplete?: (data: T) => void
  onCancel?: () => void
  children?: React.ReactNode
  title?: string
  showStepCounter?: boolean
}

export type WizardStepComponent = React.ComponentType<Record<string, unknown>>
