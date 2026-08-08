export const DEFAULT_GRANT_FLAGS = {
  accessibility: false,
  screenRecording: false,
}

export type CoordinateMode = 'screen' | 'viewport' | 'pixels'
export type CuSubGates = {
  pixelValidation: boolean
  clipboardPasteMultiline: boolean
  mouseAnimation: boolean
  hideBeforeAction: boolean
  autoTargetDisplay: boolean
  clipboardGuard: boolean
  [key: string]: boolean | string
}
export type Logger = {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}
export type InstalledApp = {
  name?: string
  bundleId?: string
  path?: string
}

export type ComputerUseHostAdapter = {
  serverName: string
  logger: Logger
  executor: {
    capabilities: {
      hostBundleId: string
      [key: string]: unknown
    }
    listInstalledApps(): Promise<InstalledApp[]>
  }
  ensureOsPermissions(): Promise<
    | { granted: true }
    | { granted: false; accessibility: boolean; screenRecording: boolean }
  >
  isDisabled(): boolean
  getSubGates(): CuSubGates
  getAutoUnhideEnabled(): boolean
  cropRawPatch(): unknown
}
export type CuPermissionRequest = Record<string, unknown>
export type CuPermissionResponse = Record<string, unknown>
