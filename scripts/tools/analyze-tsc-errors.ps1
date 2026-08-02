$errFile = Join-Path (Join-Path $env:TEMP 'miniclaude') 'tsc-errors.txt'
if (-not (Test-Path $errFile)) {
  Write-Host 'Run count-tsc-errors.ps1 first'; exit 1
}

$errorLines = Get-Content $errFile | Where-Object { $_ -match 'error TS' }

Write-Host '=== TS2307 (module not found) - missing module names ==='
$mods = $errorLines | Where-Object { $_ -match 'error TS2307' } | ForEach-Object {
  if ($_ -match 'Cannot find module ''([^'']+)''') { $matches[1] }
}
$mods | Group-Object | Sort-Object Count -Descending | Select-Object -First 40 | ForEach-Object {
  Write-Host ("{0,4}  {1}" -f $_.Count, $_.Name)
}

Write-Host ''
Write-Host '=== TS2305 (no exported member) - module names ==='
$mods5 = $errorLines | Where-Object { $_ -match 'error TS2305' } | ForEach-Object {
  if ($_ -match 'Module ''([^'']+)''') { $matches[1] }
}
$mods5 | Group-Object | Sort-Object Count -Descending | Select-Object -First 25 | ForEach-Object {
  Write-Host ("{0,4}  {1}" -f $_.Count, $_.Name)
}

Write-Host ''
Write-Host '=== Files WITH missing modules (TS2307) - top 20 ==='
$srcFiles = $errorLines | Where-Object { $_ -match 'error TS2307' } | ForEach-Object {
  if ($_ -match '^([^\(]+)\(') { $matches[1] }
}
$srcFiles | Group-Object | Sort-Object Count -Descending | Select-Object -First 20 | ForEach-Object {
  Write-Host ("{0,4}  {1}" -f $_.Count, $_.Name)
}