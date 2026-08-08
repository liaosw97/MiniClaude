export type ViewState =
  | { type: 'menu' }
  | { type: 'discover-plugins'; targetPlugin?: string }
  | { type: 'manage-plugins'; targetPlugin?: string; targetMarketplace?: string; action?: string }
  | { type: 'manage-marketplaces'; targetMarketplace?: string; action?: string }
  | { type: 'marketplace-menu' }
  | { type: 'marketplace-list' }
  | { type: 'add-marketplace'; initialValue?: string }
  | { type: 'browse-marketplace'; targetMarketplace?: string; targetPlugin?: string }
  | { type: 'help' }
  | { type: 'validate'; path: string }

export type PluginSettingsProps = Record<string, unknown>
