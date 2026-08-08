// Stub file - settingsSync functionality removed

export async function redownloadUserSettings(): Promise<boolean> {
  // No-op: settings sync removed. Callers gate on the boolean to decide
  // whether to fire settingsChangeDetector.notifyChange — nothing was
  // actually re-pulled, so report false.
  return false
}

export async function downloadUserSettings(): Promise<void> {
  // No-op: settings sync removed
}

export async function uploadUserSettingsInBackground(): Promise<void> {
  // No-op: settings sync removed
}
