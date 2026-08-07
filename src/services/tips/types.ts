import type { ThemeName } from '../../utils/theme.js'

export type Tip = Record<string, unknown> & {
  id: string
  content: (context: { theme: ThemeName }) => Promise<string>
  cooldownSessions: number
  isRelevant?: (context: TipContext) => boolean | Promise<boolean>
}
export type TipContext = Record<string, unknown>
