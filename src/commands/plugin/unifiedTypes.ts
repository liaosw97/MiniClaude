export type UnifiedMarketplaceItem = Record<string, unknown>
export type UnifiedInstalledPlugin = Record<string, unknown>

/**
 * Unified installed item shape shared by ManagePlugins (plugin + child MCP +
 * standalone MCP + failed/flagged entries). Common fields are typed so the
 * list/grouping code in ManagePlugins typechecks; the index signature keeps
 * per-kind extras loose.
 */
export type UnifiedInstalledItem = {
  type: string
  id: string
  name: string
  scope: string
  description?: string
  indented?: boolean
  pendingToggle?: unknown
  status?: unknown
  marketplace?: string
  reason?: string
  text?: string
  flaggedAt?: unknown
  errors?: unknown[]
  client?: { name: string }
  plugin?: {
    name: string
    id?: string
    marketplace?: string
    [key: string]: unknown
  }
  [key: string]: unknown
}
