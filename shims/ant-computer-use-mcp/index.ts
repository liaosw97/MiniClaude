export const DEFAULT_GRANT_FLAGS = {
  accessibility: false,
  screenRecording: false,
}

export const API_RESIZE_PARAMS = {}

export function targetImageSize(
  width: number,
  height: number,
  _resizeParams?: unknown,
): [number, number] {
  return [width, height]
}

export function buildComputerUseTools(
  _capabilities: Record<string, unknown>,
  _coordinateMode: string,
  _installedAppNames?: string[],
) {
  return [] as Array<{ name: string }>
}

export function createComputerUseMcpServer(
  _adapter: unknown,
  _coordinateMode?: string,
) {
  return {
    async connect(_transport?: unknown) {},
    setRequestHandler(_schema?: unknown, _handler?: unknown) {},
    async close() {},
  }
}

export function bindSessionContext(
  _hostAdapter?: unknown,
  _coordinateMode?: unknown,
  _ctx?: unknown,
) {
  return async () => ({
    is_error: true,
    content: [
      {
        type: 'text',
        text: 'Computer use is unavailable in the restored development build.',
      },
    ],
  })
}

export type DisplayGeometry = Record<string, unknown>
export type FrontmostApp = Record<string, unknown>
export type InstalledApp = { name?: string; bundleId?: string }
export type ResolvePrepareCaptureResult = Record<string, unknown>
export type RunningApp = Record<string, unknown>
export type ScreenshotResult = Record<string, unknown>
export type ScreenshotDims = {
  width: number
  height: number
  displayWidth?: number
  displayHeight?: number
  displayId?: number
  originX?: number
  originY?: number
}
export type CuPermissionRequest = Record<string, unknown>
export type CuPermissionResponse = Record<string, unknown>
export type CuCallToolResult = {
  is_error?: boolean
  content?: Array<{
    type: string
    text?: string
    mimeType?: string
    data?: string
  }>
  telemetry?: Record<string, unknown>
}
export type ComputerUseSessionContext = Record<string, unknown>
export type ComputerExecutor = {
  capabilities: {
    hostBundleId: string
    [key: string]: unknown
  }
  listInstalledApps(): Promise<InstalledApp[]>
  [key: string]: unknown
}
