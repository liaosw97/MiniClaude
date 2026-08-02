$files = @(
  'src/keybindings/types.ts',
  'src/components/Spinner/types.ts',
  'src/components/mcp/types.ts',
  'src/commands/plugin/types.ts',
  'src/entrypoints/sdk/controlTypes.ts',
  'src/entrypoints/sdk/sdkUtilityTypes.ts',
  'src/components/FeedbackSurvey/utils.ts',
  'src/tasks/LocalWorkflowTask/LocalWorkflowTask.ts',
  'src/services/lsp/types.ts',
  'src/services/tips/types.ts',
  'src/utils/secureStorage/types.ts',
  'src/utils/secureStorage/index.ts',
  'src/query/transitions.ts',
  'src/ssh/createSSHSession.ts',
  'src/ssh/SSHSessionManager.ts',
  'src/components/wizard/types.ts',
  'src/components/agents/new-agent-creation/types.ts',
  'src/cli/handlers/ant.ts',
  'src/cli/transports/Transport.ts',
  'src/assistant/sessionDiscovery.ts',
  'src/components/ui/option.ts',
  'src/commands/install-github-app/types.ts',
  'src/utils/teleport/environmentSelection.ts',
  'src/services/voice.ts'
)

foreach ($f in $files) {
  $log = git log --all --oneline -- $f 2>$null | Select-Object -First 1
  if ($log) {
    Write-Host ("FOUND    {0}  <- {1}" -f $f, $log)
  } else {
    Write-Host ("NEVER    {0}" -f $f)
  }
}