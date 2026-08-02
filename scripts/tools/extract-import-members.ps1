# Extract all import lines referencing missing modules
$patterns = @('keybindings/types','Spinner/types','components/mcp/types','wizard/types','services/lsp/types','secureStorage/types','services/tips/types','new-agent-creation/types','commands/plugin/types','plugin/unifiedTypes','sdkUtilityTypes','controlTypes','FeedbackSurvey/utils','LocalWorkflowTask','cli/handlers/ant','UserGitHubWebhookMessage','SnipBoundaryMessage','settingsTypes.generated','assistant/index','assistant/gate','services/voice','ssh/createSSHSession','ssh/SSHSessionManager','jobs/classifier','query/transitions','utils/taskSummary','sessionTranscript','memoryShapeTelemetry','eventLoopStallDetector','sdkHeapDumpMonitor','sessionDataUploader','ccshareResume','cli/up','cli/rollback','reactiveCompact','initReplBridge','Transport.js','SecureStorage','viewport/keybindings')

$root = 'D:\Code\AI\ClaudeCode\MiniClaude'
$files = Get-ChildItem "$root\src" -Recurse -Include '*.ts','*.tsx' -File | Where-Object { $_.FullName -notmatch 'node_modules' }
foreach ($f in $files) {
  $lines = Get-Content $f.FullName
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $line = $lines[$i]
    if ($line -match "import .* from ['\"]") {
      foreach ($p in $patterns) {
        if ($line -match [regex]::Escape($p)) {
          $rel = $f.FullName.Replace("$root\", '')
          Write-Host ("{0}({1}): {2}" -f $rel, ($i + 1), $line.Trim())
          break
        }
      }
    }
  }
}