# Collect all import statements for missing modules
$targets = @{
  'FeedbackSurvey\utils.js' = @('src\components\FeedbackSurvey')
  'keybindings\types.js' = @('src\keybindings', 'src')
  'Spinner\types.js' = @('src\components\Spinner')
  'entrypoints\sdk\controlTypes.js' = @('src')
  'entrypoints\sdk\sdkUtilityTypes.js' = @('src')
  'cli\handlers\ant.js' = @('src')
  'tasks\LocalWorkflowTask\LocalWorkflowTask.js' = @('src')
  'components\messages\UserGitHubWebhookMessage.js' = @('src')
  'components\messages\SnipBoundaryMessage.js' = @('src')
}

# Alternative: use the tsc error file to list all import lines that failed
$errFile = Join-Path (Join-Path $env:TEMP 'miniclaude') 'tsc-errors.txt'
$errorLines = Get-Content $errFile | Where-Object { $_ -match 'error TS2307' }

$patterns = @('FeedbackSurvey\\utils','keybindings\\types','Spinner\\types','controlTypes','sdkUtilityTypes','handlers\\ant','LocalWorkflowTask','UserGitHubWebhookMessage','SnipBoundaryMessage')
Write-Host '=== ALL TS2307 LINES (full list for context) ==='
foreach ($line in $errorLines) {
  Write-Host $line
}