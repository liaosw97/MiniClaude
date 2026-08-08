// Ink's custom host elements — compiled JSX emits them for the reconciler's
// custom DOM (src/ink/dom.ts). @types/react only ships HTML/SVG intrinsics.
// This file MUST be a module (top-level export) so `declare module 'react'`
// performs augmentation (merging) instead of replacing the module.
export {}

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'ink-text': {
        children?: React.ReactNode
        style?: unknown
        textStyles?: unknown
      }
      'ink-link': {
        href?: string
        children?: React.ReactNode
      }
      'ink-raw-ansi': {
        rawText?: string
        rawWidth?: number
        rawHeight?: number
      }
      'ink-box': {
        children?: React.ReactNode
        style?: unknown
        ref?: unknown
        stickyScroll?: boolean
        [key: string]: unknown
      }
    }
  }
}
