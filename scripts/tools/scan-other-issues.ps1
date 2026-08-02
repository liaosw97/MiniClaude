Write-Host "=== 1. Missing npm deps ==="
foreach ($dep in @('node_modules/@ant/computer-use-mcp', 'node_modules/@opentelemetry/api', 'node_modules/image-processor-napi')) {
  Write-Host ("{0}  {1}" -f (Test-Path $dep), $dep)
}

Write-Host "`n=== 2. package.json deps (opentelemetry / ant / image) ==="
Select-String -Path package.json -Pattern 'opentelemetry|computer-use-mcp|image-processor' | ForEach-Object { $_.Line.Trim() }

Write-Host "`n=== 3. claudeApiContent.ts summary ==="
$content = Get-Content src\skills\bundled\claudeApiContent.ts -ErrorAction SilentlyContinue
Write-Host ("file exists: {0}, lines: {1}" -f ($null -ne $content), $content.Count)
if ($content) {
  $refs = $content | Select-String -Pattern "claude-api/"
  Write-Host ("claude-api/ refs: {0}" -f @($refs).Count)
  $refs | Select-Object -First 5 | ForEach-Object { Write-Host ("  L{0}: {1}" -f $_.LineNumber, $_.Line.Trim().Substring(0, [Math]::Min(120, $_.Line.Trim().Length))) }
}

Write-Host "`n=== 4. MCPTool UI.tsx sourcemap ==="
$ui = Get-Content src\tools\MCPTool\UI.tsx -ErrorAction SilentlyContinue
if ($ui) {
  $sm = $ui | Select-String -Pattern "sourceMappingURL"
  Write-Host ("sourceMappingURL occurrences: {0}" -f @($sm).Count)
  $sm | ForEach-Object { Write-Host ("  L{0}: {1}" -f $_.LineNumber, $_.Line.Trim().Substring(0, [Math]::Min(80, $_.Line.Trim().Length))) }
} else {
  Write-Host "UI.tsx not found"
}

Write-Host "`n=== 5. Main missing-file verification for second wave ==="
$missing = @(
  'src/commands/plugin/types.ts',
  'src/commands/plugin/unifiedTypes.ts',
  'src/components/agents/new-agent-creation/types.ts',
  'src/components/FeedbackSurvey/utils.ts',
  'src/components/messages/UserGitHubWebhookMessage.tsx',
  'src/components/messages/SnipBoundaryMessage.tsx',
  'src/tasks/LocalWorkflowTask/LocalWorkflowTask.ts',
  'src/cli/handlers/ant.ts',
  'src/entrypoints/sdk/controlTypes.ts',
  'src/entrypoints/sdk/sdkUtilityTypes.ts',
  'src/keybindings/types.ts',
  'src/components/Spinner/types.ts',
  'src/components/mcp/types.ts',
  'src/unifiedTypes.ts',
  'src/types.ts'
)
foreach ($f in $missing) {
  Write-Host ("{0}  {1}" -f (Test-Path $f), $f)
}