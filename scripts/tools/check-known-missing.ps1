$candidates = @(
  'src\types.ts',
  'src\types\index.ts',
  'src\cli\handlers\ant.ts',
  'src\cli\handlers\ant.js',
  'src\entrypoints\sdk\controlTypes.ts',
  'src\keybindings\types.ts',
  'src\components\Spinner\types.ts',
  'src\tasks\LocalWorkflowTask\LocalWorkflowTask.ts',
  'src\tasks\LocalWorkflowTask\LocalWorkflowTask.js',
  'src\components\messages\UserGitHubWebhookMessage.ts',
  'src\components\messages\SnipBoundaryMessage.ts',
  'src\components\mcp\types.ts',
  'src\entrypoints\sdk\sdkUtilityTypes.ts',
  'src\unifiedTypes.ts',
  'src\utils\swarm\backends\types.ts',
  'src\types\message.ts',
  'src\types\tools.ts',
  'src\entrypoints\agentSdkTypes.ts'
)

Write-Host '=== Existence check ==='
foreach ($f in $candidates) {
  $exists = Test-Path $f
  $tag = if ($exists) { 'EXISTS ' } else { 'MISSING' }
  Write-Host ("{0}  {1}" -f $tag, $f)
}

Write-Host ''
Write-Host '=== src/types dir listing ==='
if (Test-Path 'src\types') {
  Get-ChildItem 'src\types' | Select-Object -ExpandProperty Name
}

Write-Host ''
Write-Host '=== src/entrypoints/sdk dir listing ==='
if (Test-Path 'src\entrypoints\sdk') {
  Get-ChildItem 'src\entrypoints\sdk' | Select-Object -ExpandProperty Name
}

Write-Host ''
Write-Host '=== src/cli/handlers dir listing (ant?) ==='
if (Test-Path 'src\cli\handlers') {
  Get-ChildItem 'src\cli\handlers' | Select-Object -ExpandProperty Name
}

Write-Host ''
Write-Host '=== src/tasks/LocalWorkflowTask dir? ==='
if (Test-Path 'src\tasks\LocalWorkflowTask') {
  Get-ChildItem 'src\tasks\LocalWorkflowTask' | Select-Object -ExpandProperty Name
} else {
  Write-Host 'DIR MISSING: src\tasks\LocalWorkflowTask'
}

Write-Host ''
Write-Host '=== npm deps check ==='
$deps = @('@ant/computer-use-mcp','@opentelemetry/api','image-processor-napi','@anthropic-ai/mcpb')
foreach ($d in $deps) {
  $p = Join-Path 'node_modules' ($d -replace '/', '\')
  $exists = Test-Path $p
  $tag = if ($exists) { 'EXISTS ' } else { 'MISSING' }
  Write-Host ("{0}  {1}" -f $tag, $d)
}