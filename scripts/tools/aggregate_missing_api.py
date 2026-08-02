import os
import re
from collections import defaultdict

ROOT = r"D:\Code\AI\ClaudeCode\MiniClaude"
SRC = os.path.join(ROOT, "src")

# Full list of known-missing modules (from UPDATES.md second wave + TS2307 scan)
missing = {
    "src/keybindings/types.ts",
    "src/components/Spinner/types.ts",
    "src/components/mcp/types.ts",
    "src/components/wizard/types.ts",
    "src/services/lsp/types.ts",
    "src/utils/secureStorage/types.ts",
    "src/services/tips/types.ts",
    "src/components/agents/new-agent-creation/types.ts",
    "src/commands/plugin/types.ts",
    "src/commands/plugin/unifiedTypes.ts",
    "src/entrypoints/sdk/controlTypes.ts",
    "src/entrypoints/sdk/sdkUtilityTypes.ts",
    "src/components/FeedbackSurvey/utils.ts",
    "src/components/messages/UserGitHubWebhookMessage.tsx",
    "src/components/messages/SnipBoundaryMessage.tsx",
    "src/tasks/LocalWorkflowTask/LocalWorkflowTask.ts",
    "src/tasks/MonitorMcpTask/MonitorMcpTask.ts",
    "src/cli/handlers/ant.ts",
    "src/cli/up.ts",
    "src/cli/rollback.ts",
    "src/cli/print.ts",  # exists? check
    "src/cli/transports/Transport.ts",
    "src/assistant/index.ts",
    "src/assistant/gate.ts",
    "src/assistant/sessionDiscovery.ts",
    "src/services/voice.ts",
    "src/ssh/createSSHSession.ts",
    "src/ssh/SSHSessionManager.ts",
    "src/jobs/classifier.ts",
    "src/query/transitions.ts",
    "src/utils/taskSummary.ts",
    "src/services/sessionTranscript/sessionTranscript.ts",
    "src/memdir/memoryShapeTelemetry.ts",
    "src/utils/teleport/environmentSelection.ts",
    "src/services/compact/reactiveCompact.ts",
    "src/bridge/initReplBridge.ts",
    "src/components/permissions/PermissionRequest.tsx",  # exists? check
    "src/unifiedTypes.ts",
    "src/types.ts",
    "src/skills/bundled/claudeApiContent.ts",
    "src/components/ui/option.ts",
    "src/commands/install-github-app/types.ts",
    "src/utils/eventLoopStallDetector.ts",
    "src/utils/sdkHeapDumpMonitor.ts",
    "src/utils/sessionDataUploader.ts",
    "src/utils/ccshareResume.ts",
    "src/hooks/notifs/useAntOrgWarningNotification.ts",
    "src/components/FeedbackSurvey/useFrustrationDetection.ts",
    "src/tools/WebBrowserTool/WebBrowserPanel.tsx",
    "src/services/trace/viewer/src/viewer/styles/viewer.ts",
}

# Only keep those that actually don't exist
missing_files = {}
for m in missing:
    p = os.path.join(ROOT, m.replace("/", os.sep))
    if not os.path.exists(p):
        missing_files[m] = p

EXT_CANDIDATES = [".ts", ".tsx", ".d.ts", ".js", ".mjs", ".cjs"]


def resolve_target(import_from: str, importer_dir: str) -> str | None:
    """Resolve an import specifier to an absolute path candidate."""
    spec = import_from
    if spec.startswith("src/"):
        cand = os.path.join(ROOT, *spec.split("/"))
        return cand
    if spec.startswith("./") or spec.startswith("../"):
        cand = os.path.normpath(os.path.join(importer_dir, spec))
        return cand
    # bare package or alias - not resolvable locally
    return None


# importers: dict missing_rel_path -> set of (member, importer)
importers = defaultdict(lambda: defaultdict(set))  # missing -> member -> {importer}


def collect_from_line(line, importer, importer_dir, known_missing_paths):
    m = re.search(
        r"import\s+(?:type\s+)?(?:([\w$]+)\s*,?\s*)?(?:\{([^}]+)\})?\s*from\s*['\"]([^'\"]+)['\"]",
        line,
    )
    if not m:
        return
    default_name = m.group(1)
    named = m.group(2)
    spec = m.group(3)
    cand = resolve_target(spec, importer_dir)
    if cand is None:
        return
    base_cand = cand
    # Normalize: strip .js/.mjs/.cjs extension (TS imports often use .js suffix
    # to resolve to .ts source files)
    for ext in [".js", ".mjs", ".cjs"]:
        if base_cand.endswith(ext):
            base_cand = base_cand[: -len(ext)]
            break
    for ext in EXT_CANDIDATES:
        full = (
            base_cand if base_cand.endswith(ext) else base_cand + ext
        )
        if os.path.exists(full):
            return  # target exists, not missing
    # check against known missing (relative to ROOT)
    for missing_rel in known_missing_paths:
        missing_abs = os.path.join(ROOT, missing_rel.replace("/", os.sep))
        for ext in EXT_CANDIDATES:
            if base_cand + ext == missing_abs:
                if default_name:
                    importers[missing_rel][f"default:{default_name}"].add(importer)
                if named:
                    for member in named.split(","):
                        member = member.strip().split(" as ")[-1].strip()
                        if member:
                            importers[missing_rel][member].add(importer)
                return


known_missing_rel = list(missing_files.keys())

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
        rel = os.path.relpath(full, ROOT).replace("\\", "/")
        if rel in known_missing_rel:
            continue
        for i, line in enumerate(lines):
            if "import" in line and "from" in line:
                collect_from_line(line, rel, dirpath, known_missing_rel)

for missing_rel in sorted(importers.keys()):
    print(f"\n=== {missing_rel} ===")
    for member in sorted(importers[missing_rel].keys()):
        sources = sorted(importers[missing_rel][member])
        print(f"  {member}   ({len(sources)} 处: {', '.join(sources[:3])})")