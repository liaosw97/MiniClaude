export const DEFAULT_GRANT_FLAGS = {
  accessibility: false,
  screenRecording: false,
}

export type CoordinateMode = 'screen' | 'viewport'
export type CuSubGates = Record<string, boolean>
export type Logger = {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}
export type InstalledApp = {
  name: string
  bundleId: string
  path?: string
}

export type ComputerUseHostAdapter = {
  executor: {
    capabilities: {
      hostBundleId: string
      [key: string]: unknown
    }
    listInstalledApps(): Promise<InstalledApp[]>
  }
  isDisabled(): boolean
}
export type CuPermissionRequest = Record<string, unknown>
export type CuPermissionResponse = Record<string, unknown>
