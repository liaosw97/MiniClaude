export const CCR_TERMS_URL = ''
export async function launchUltraplan(opts?: {
  blurb?: string
  seedPlan?: string
  getAppState?: () => unknown
  setAppState?: (f: (prev: unknown) => unknown) => void
  signal?: AbortSignal
  disconnectedBridge?: boolean
  onSessionReady?: (url: string) => void
}): Promise<string> { return '' }
export async function stopUltraplan() {}
export default {
  type: 'local-jsx',
  name: 'ultraplan',
  description: '',
  load: () =>
    Promise.resolve({
      call: async () => null,
    }),
} satisfies import("../commands.js").Command
