$errFile = Join-Path (Join-Path $env:TEMP 'miniclaude') 'tsc-errors.txt'
$errorLines = Get-Content $errFile | Where-Object { $_ -match 'error TS2307' }

# Show full lines for the most important missing modules
$patterns = @('\.\/types\.js','\.\.\/types\.js','\.\.\/\.\.\/types\.js','handlers\/ant\.js','controlTypes\.js','LocalWorkflowTask','UserGitHubWebhookMessage','SnipBoundaryMessage','unifiedTypes','sdkUtilityTypes','\.\/utils\.js')
foreach ($p in $patterns) {
  Write-Host "=== FULL LINES matching: $p ==="
  $errorLines | Where-Object { $_ -match $p } | Select-Object -First 15 | ForEach-Object { Write-Host $_ }
  Write-Host ''
}