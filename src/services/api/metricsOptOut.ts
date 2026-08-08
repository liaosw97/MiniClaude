// Stub file — metrics opt-out removed (Anthropic cloud-only feature)

type MetricsStatus = {
  enabled: boolean
  hasError: boolean
}

export async function checkMetricsEnabled(): Promise<MetricsStatus> {
  return { enabled: true, hasError: false }
}
