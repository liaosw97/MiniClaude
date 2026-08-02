import os
import re

ROOT = r"D:\Code\AI\ClaudeCode\MiniClaude"
SRC = os.path.join(ROOT, "src")

patterns = [
    "keybindings/types", "Spinner/types", "components/mcp/types", "wizard/types",
    "services/lsp/types", "secureStorage/types", "services/tips/types",
    "new-agent-creation/types", "commands/plugin/types", "plugin/unifiedTypes",
    "sdkUtilityTypes", "controlTypes", "FeedbackSurvey/utils", "LocalWorkflowTask",
    "cli/handlers/ant", "UserGitHubWebhookMessage", "SnipBoundaryMessage",
    "settingsTypes.generated", "assistant/index", "assistant/gate", "services/voice",
    "ssh/createSSHSession", "ssh/SSHSessionManager", "jobs/classifier",
    "query/transitions", "utils/taskSummary", "sessionTranscript",
    "memoryShapeTelemetry", "eventLoopStallDetector", "sdkHeapDumpMonitor",
    "sessionDataUploader", "ccshareResume", "cli/up", "cli/rollback",
    "reactiveCompact", "initReplBridge", "Transport.js", "SecureStorage",
    "viewport/keybindings", "install-github-app/types", "MemorySurvey",
    "useFrustrationDetection", "useAntOrgWarningNotification", "WebBrowserPanel",
    "ReviewArtifactTool", "WorkflowTool", "MonitorTool", "ui/option",
    "teleport/environmentSelection", "permissions/ReviewArtifactPermissionRequest",
    "WorkflowPermissionRequest", "MonitorPermissionRequest", "sessionDiscovery",
    "paste-event", "resize-event", "cursor.js", "styles/viewer",
]

import_lines = []

for dirpath, dirnames, filenames in os.walk(SRC):
    if "node_modules" in dirpath:
        continue
    for fn in filenames:
        if not (fn.endswith(".ts") or fn.endswith(".tsx")):
            continue
        full = os.path.join(dirpath, fn)
        try:
            with open(full, "r", encoding="utf-8", errors="replace") as f:
                lines = f.readlines()
        except Exception:
            continue
        for i, line in enumerate(lines):
            if re.search(r"import .* from ['\"]", line):
                for p in patterns:
                    if p in line:
                        rel = os.path.relpath(full, SRC).replace("\\", "/")
                        import_lines.append(f"{rel}:{i+1}: {line.strip()}")
                        break

for l in sorted(set(import_lines)):
    print(l)