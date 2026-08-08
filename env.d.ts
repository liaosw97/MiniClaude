declare const MACRO: {
  VERSION: string
  BUILD_TIME: string
  PACKAGE_URL?: string
  NATIVE_PACKAGE_URL?: string
  FEEDBACK_CHANNEL?: string
  ISSUES_EXPLAINER?: string
  VERSION_CHANGELOG?: string
  VIEWER_HTML?: string
  DASHBOARD_HTML?: string
}

declare module '*.node' {
  const value: unknown
  export default value
}

declare module '*.md' {
  const content: string
  export default content
}

/**
 * React Compiler runtime (`react/compiler-runtime`) — emitted by the
 * compiler into .tsx output (`import { c as _c } from 'react/compiler-runtime'`).
 * @types/react does not ship types for this subpath.
 */
declare module 'react/compiler-runtime' {
  /** useMemoCache-backed memoization cache (length = size). */
  export function c(size: number): any[]
}
