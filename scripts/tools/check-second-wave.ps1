# Check directories around missing files
Write-Host '=== src/commands/plugin dir ==='
if (Test-Path 'src\commands\plugin') { Get-ChildItem 'src\commands\plugin' -Name } else { Write-Host 'DIR MISSING' }

Write-Host ''
Write-Host '=== src/components/agents/new-agent-creation dir ==='
if (Test-Path 'src\components\agents\new-agent-creation') { Get-ChildItem 'src\components\agents\new-agent-creation' -Name } else { Write-Host 'DIR MISSING' }

Write-Host ''
Write-Host '=== src/components/FeedbackSurvey dir ==='
if (Test-Path 'src\components\FeedbackSurvey') { Get-ChildItem 'src\components\FeedbackSurvey' -Name } else { Write-Host 'DIR MISSING' }

Write-Host ''
Write-Host '=== src/components/messages dir ==='
if (Test-Path 'src\components\messages') { Get-ChildItem 'src\components\messages' -Name } else { Write-Host 'DIR MISSING' }

Write-Host ''
Write-Host '=== src/tasks dir ==='
if (Test-Path 'src\tasks') { Get-ChildItem 'src\tasks' -Name } else { Write-Host 'DIR MISSING' }

Write-Host ''
Write-Host '=== Missing npm deps in package.json? ==='
$pkg = Get-Content 'package.json' -Raw | ConvertFrom-Json
foreach ($d in @('@ant/computer-use-mcp','@opentelemetry/api','image-processor-napi')) {
  $inDeps = $pkg.dependencies.PSObject.Properties.Name -contains $d
  $inDev = $pkg.devDependencies.PSObject.Properties.Name -contains $d
  Write-Host ("{0}: dependencies={1} devDependencies={2}" -f $d, $inDeps, $inDev)
}