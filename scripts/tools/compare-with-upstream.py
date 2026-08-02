import os

UPSTREAM = r"D:\Code\AI\ClaudeCode\claude_code_src\src"
LOCAL = r"D:\Code\AI\ClaudeCode\MiniClaude\src"

# 第二波 + 第三波缺失文件（相对 src/ 路径，.ts/.tsx 不带 .js 后缀）
missing = [
    # 第二波（UPDATES.md 记录）
    "commands/plugin/types.ts",
    "commands/plugin/unifiedTypes.ts",
    "components/agents/new-agent-creation/types.ts",
    "components/FeedbackSurvey/utils.ts",
    "components/messages/UserGitHubWebhookMessage.tsx",
    "components/messages/SnipBoundaryMessage.tsx",
    "tasks/LocalWorkflowTask/LocalWorkflowTask.ts",
    "cli/handlers/ant.ts",
    "entrypoints/sdk/controlTypes.ts",
    "entrypoints/sdk/sdkUtilityTypes.ts",
    "keybindings/types.ts",
    "components/Spinner/types.ts",
    "components/mcp/types.ts",
    "unifiedTypes.ts",
    # 第三波（最新 TS2307 扫描）
    "cli/transports/Transport.ts",
    "services/compact/reactiveCompact.ts",
    "query/transitions.ts",
    "ssh/createSSHSession.ts",
    "ssh/SSHSessionManager.ts",
    "components/wizard/types.ts",
    "components/ui/option.ts",
    "commands/install-github-app/types.ts",
    "utils/teleport/environmentSelection.ts",
    "services/voice.ts",
    "services/lsp/types.ts",
    "services/tips/types.ts",
    "utils/secureStorage/types.ts",
    "assistant/sessionDiscovery.ts",
    "assistant/index.ts",
    "assistant/gate.ts",
    "bridge/initReplBridge.ts",
    "cli/up.ts",
    "cli/rollback.ts",
    "utils/eventLoopStallDetector.ts",
    "utils/sdkHeapDumpMonitor.ts",
    "utils/sessionDataUploader.ts",
    "utils/ccshareResume.ts",
    "utils/taskSummary.ts",
    "memdir/memoryShapeTelemetry.ts",
    "query/jobs/classifier.ts",
    "services/api/emptyUsage.ts",
    "services/api/logging.ts",
    "services/sessionTranscript/sessionTranscript.ts",
    "services/mcp/auth.ts",
    "services/mcp/utils.ts",
    "components/tasks/WorkflowDetailDialog.tsx",
    "components/tasks/MonitorMcpDetailDialog.tsx",
    "tasks/MonitorMcpTask/MonitorMcpTask.ts",
    "tools/ReviewArtifactTool/ReviewArtifactTool.ts",
    "tools/WorkflowTool/WorkflowTool.ts",
    "tools/MonitorTool/MonitorTool.ts",
    "tools/WebBrowserTool/WebBrowserTool.ts",
    "tools/WebBrowserTool/WebBrowserPanel.tsx",
    "tools/REPLTool/REPLTool.ts",
    "tools/SuggestBackgroundPRTool/SuggestBackgroundPRTool.ts",
    "tools/SleepTool/SleepTool.ts",
    "tools/PushNotificationTool/PushNotificationTool.ts",
    "tools/OverflowTestTool/OverflowTestTool.ts",
    "tools/CtxInspectTool/CtxInspectTool.ts",
    "tools/TerminalCaptureTool/TerminalCaptureTool.ts",
    "tools/SnipTool/SnipTool.ts",
    "components/permissions/ComputerUseApproval/ComputerUseApproval.tsx",
    "components/FeedbackSurvey/useFrustrationDetection.tsx",
    "hooks/notifs/useAntOrgWarningNotification.tsx",
    "utils/computerUse/executor.ts",
    "utils/computerUse/mcpServer.ts",
    "utils/computerUse/setup.ts",
    "utils/computerUse/wrapper.tsx",
    "utils/computerUse/gates.ts",
    "utils/computerUse/hostAdapter.ts",
    "utils/computerUse/inputLoader.ts",
    "utils/computerUse/swiftLoader.ts",
    "utils/claudeInChrome/package.ts",
    "utils/deepLink/protocolHandler.ts",
    "utils/config.ts",
    "utils/exportRenderer.tsx",
    "utils/plugins/lspPluginIntegration.ts",
    "utils/sessionFileAccessHooks.ts",
    "types/plugin.ts",
    "server/directConnectManager.ts",
    "components/WorkflowMultiselectDialog.tsx",
    "components/Message.tsx",
    "components/messages/UserTextMessage.tsx",
    "hooks/useSSHSession.ts",
    "hooks/useReplBridge.tsx",
    "hooks/useVoice.ts",
    "screens/REPL.tsx",
    "skills/mcpSkills.ts",
    "skills/bundled/claudeApiContent.ts",
    "ink/events/event-handlers.ts",
    "ink/frame.ts",
    "memdir/findRelevantMemories.ts",
    "services/trace/viewer/src/viewer/template.ts",
    "services/compact/compact.ts",
    "tasks/types.ts",
    "query/stopHooks.ts",
    "query.ts",
    "main.tsx",
]

print(f"{'local?':<6} {'upstream?':<9} path")
print("-" * 70)

all_have_upstream = True
for rel in missing:
    local_ts = os.path.join(LOCAL, rel)
    up_ts = os.path.join(UPSTREAM, rel)
    # 也支持 .tsx 与 .js 变体
    local_exists = os.path.exists(local_ts) or os.path.exists(local_ts[:-3] + ".tsx")
    up_exists = os.path.exists(up_ts) or os.path.exists(up_ts[:-3] + ".tsx") or os.path.exists(up_ts[:-3] + ".js")
    if not up_exists:
        all_have_upstream = False
    print(f"{'YES' if local_exists else 'NO' :<6} {'YES' if up_exists else 'NO' :<9} {rel}")

print("-" * 70)
print(f"ALL have upstream copy: {all_have_upstream}")