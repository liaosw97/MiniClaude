$files = @(
  'src\types\message.ts',
  'src\types\tools.ts',
  'src\constants\querySource.ts',
  'src\types\utils.ts',
  'src\types\statusLine.ts',
  'src\types\fileSuggestion.ts',
  'src\types\messageQueueTypes.ts',
  'src\types\notebook.ts',
  'src\utils\protectedNamespace.ts',
  'src\commands\agents-platform\index.ts'
)

foreach ($f in $files) {
  Write-Host ("{0} {1}" -f (Test-Path $f), $f)
}