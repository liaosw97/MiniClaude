// Generated module — exposes the viewer stylesheet as a string.
// Kept in sync with viewer.css (the build pipeline may regenerate this file).

import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

export const VIEWER_CSS: string = readFileSync(
  join(__dirname, 'viewer.css'),
  'utf-8',
)
