/**
 * Protected-namespace detection for telemetry.
 *
 * `isInProtectedNamespace()` (envUtils.ts) require()s this module only when
 * `USER_TYPE === 'ant'` (build-time --define'd). The check identifies
 * k8s/COO-style production environments where auto-mode usage should be
 * measured separately. Keep this module side-effect free: it is DCE'd out of
 * external builds entirely.
 */

/**
 * Returns true when the current environment is a protected namespace
 * (k8s/COO-managed production pod) rather than an unprotected homespace or
 * laptop/local-dev environment.
 */
export function checkProtectedNamespace(): boolean {
    const { env } = process;
    // k8s/COO signals
    if (env.COO_NAMESPACE || env.KUBERNETES_SERVICE_HOST || env.K8S_NAMESPACE) {
        return true;
    }
    // Managed provider routing (host-managed env vars) implies a managed pod
    if (env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST === '1') {
        return true;
    }
    return false;
}
