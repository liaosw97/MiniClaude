$outDir = Join-Path $env:TEMP 'miniclaude'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$errFile = Join-Path $outDir 'tsc-errors.txt'

Write-Host 'Running tsc --noEmit (this may take a while)...'
npx tsc --noEmit 2>&1 | Out-File $errFile -Encoding utf8

$lines = Get-Content $errFile
$errorLines = $lines | Where-Object { $_ -match 'error TS' }
$total = $errorLines.Count
Write-Host "TOTAL ERROR TS: $total"

# Group by error code (e.g. TS2307)
$codes = $errorLines | ForEach-Object {
  if ($_ -match 'error (TS\d+)') { $matches[1] }
}
$codes | Group-Object | Sort-Object Count -Descending | Select-Object -First 20 | ForEach-Object {
  Write-Host ("{0}  {1}" -f $_.Count, $_.Name)
}

# Group by file (top 15 files with most errors)
Write-Host '--- TOP FILES BY ERROR COUNT ---'
$files = $errorLines | ForEach-Object {
  if ($_ -match '^([^\(]+)\(') { $matches[1] }
}
$files | Group-Object | Sort-Object Count -Descending | Select-Object -First 15 | ForEach-Object {
  Write-Host ("{0}  {1}" -f $_.Count, $_.Name)
}