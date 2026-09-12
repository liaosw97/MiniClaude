<#
.SYNOPSIS
  剥离 src 下 .tsx 文件末行的内联 base64 sourceMappingURL 注释。

.DESCRIPTION
  这些 `//# sourceMappingURL=data:application/json;charset=utf-8;base64,...` 行是
  "从 source map 还原上游源码树"这一流水线留下的产物指纹,对 esbuild 打包、
  本地调试与 extract-from-sourcemap.mjs 均无影响,删除属纯清理。

  安全约束(硬编码,不可通过参数放开):
    - 仅处理 -Root 目录下的 *.tsx;
    - 永久排除 node_modules / dist / coverage / .extracted;
    - 仅当该注释是文件"最后一行非空行"时才删除,避免误伤源代码中混入的内容;
    - 保留原始换行符(CRLF/LF)与 UTF-8 BOM,不做全文件重排,确保 diff 最小化。

  默认 dry-run,只报告不写入。确认无误后追加 -Apply 才会真正落盘。

.EXAMPLE
  pwsh -File scripts/tools/strip-inline-sourcemaps.ps1
  # dry-run:输出命中统计与清单

.EXAMPLE
  pwsh -File scripts/tools/strip-inline-sourcemaps.ps1 -Apply
  # 实际删除
#>
[CmdletBinding()]
param(
  # 留空则默认取脚本所在仓库的 src 目录
  [string]$Root = '',

  [switch]$Apply,

  # 输出命中的完整文件清单(dry-run 时默认只打印前 20 条)
  [switch]$FullList
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# $PSScriptRoot 在 param() 默认值中可能尚未绑定,故在脚本体内解析
if ([string]::IsNullOrWhiteSpace($Root)) {
  $repoRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
  $Root = Join-Path $repoRoot 'src'
}

$excludeSegments = @('node_modules', 'dist', 'coverage', '.extracted')
$marker = 'sourceMappingURL=data:application/json'
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)

function Get-EndOfLine {
  param([string]$Text)
  # 以 CRLF 出现次数为准,避免 LF 被误判
  $crlf = ([regex]::Matches($Text, "`r`n")).Count
  $lf = ([regex]::Matches($Text, "`n")).Count
  if ($crlf -gt 0 -and $crlf -ge ($lf - $crlf)) { return "`r`n" }
  return "`n"
}

function Test-HasBom {
  param([byte[]]$Bytes)
  return ($Bytes.Length -ge 3 -and $Bytes[0] -eq 0xEF -and $Bytes[1] -eq 0xBB -and $Bytes[2] -eq 0xBF)
}

function Test-Excluded {
  param([string]$Path)
  foreach ($seg in $excludeSegments) {
    if ($Path -match "[\\/]$([regex]::Escape($seg))[\\/]") { return $true }
  }
  return $false
}

if (-not (Test-Path -LiteralPath $Root)) {
  throw "Root not found: $Root"
}

Write-Host "Root         : $Root"
Write-Host "Mode         : $(if ($Apply) { 'APPLY (will modify files)' } else { 'DRY-RUN (no writes)' })"
Write-Host ''

$files = Get-ChildItem -LiteralPath $Root -Recurse -File -Filter '*.tsx' |
  Where-Object { -not (Test-Excluded $_.FullName) }

$scanned = 0
$matchedFiles = 0
$matchedLines = 0
$lastLineStripped = 0
$bytesRemoved = 0
$eolSummary = @{}
$cleanList = New-Object System.Collections.Generic.List[string]
$offenderList = New-Object System.Collections.Generic.List[string]

foreach ($file in $files) {
  $scanned++
  $bytes = [System.IO.File]::ReadAllBytes($file.FullName)
  $hasBom = Test-HasBom -Bytes $bytes
  $text = [System.IO.File]::ReadAllText($file.FullName)

  if ($text.IndexOf($marker, [StringComparison]::Ordinal) -lt 0) { continue }

  $matchedFiles++
  $lines = [System.IO.File]::ReadAllLines($file.FullName)
  $hitIndexes = @()
  for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i].IndexOf($marker, [StringComparison]::Ordinal) -ge 0) { $hitIndexes += $i }
  }
  $matchedLines += $hitIndexes.Count

  # 最后一行非空行的下标
  $lastNonEmpty = -1
  for ($i = $lines.Count - 1; $i -ge 0; $i--) {
    if ($lines[$i].Trim().Length -gt 0) { $lastNonEmpty = $i; break }
  }

  $isLastLineHit = ($hitIndexes.Count -ge 1) -and ($hitIndexes[-1] -eq $lastNonEmpty) -and
                   ($lines[$lastNonEmpty].TrimStart().StartsWith('//#'))

  if (-not $isLastLineHit) {
    # 命中但不在末行(源码中混入了内联 map),不自动处理,交由人工判断
    $detail = $hitIndexes | ForEach-Object { "L$($_ + 1)" }
    $offenderList.Add("$($file.FullName)  hits=$($hitIndexes.Count)  $($detail -join ',')")
    continue
  }

  $eol = Get-EndOfLine -Text $text
  $key = if ($eol -eq "`r`n") { 'CRLF' } else { 'LF' }
  if ($eolSummary.ContainsKey($key)) { $eolSummary[$key] = $eolSummary[$key] + 1 }
  else { $eolSummary[$key] = 1 }

  $removedLine = $lines[$lastNonEmpty]
  $newLines = if ($lastNonEmpty -gt 0) { $lines[0..($lastNonEmpty - 1)] } else { @() }
  $newText = (($newLines -join $eol) + $eol)

  $bytesRemoved += [System.Text.Encoding]::UTF8.GetByteCount($removedLine)
  $lastLineStripped++
  $cleanList.Add($file.FullName)

  if ($Apply) {
    $enc = if ($hasBom) { New-Object System.Text.UTF8Encoding($true) } else { $utf8NoBom }
    [System.IO.File]::WriteAllText($file.FullName, $newText, $enc)
  }
}

Write-Host '=== Summary ==='
Write-Host ("Root             : {0}" -f $Root)
Write-Host ("Scanned .tsx     : {0}" -f $scanned)
Write-Host ("Files matched    : {0}" -f $matchedFiles)
Write-Host ("Lines matched    : {0}" -f $matchedLines)
Write-Host ("Last-line strip  : {0}" -f $lastLineStripped)
Write-Host ("Offenders (skip) : {0}" -f $offenderList.Count)
Write-Host ("Bytes removed    : {0} ({1:N2} MB)" -f $bytesRemoved, ($bytesRemoved / 1MB))
Write-Host ("EOL summary      : {0}" -f (($eolSummary.GetEnumerator() | Sort-Object Name |
  ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ' '))
Write-Host ''

if ($offenderList.Count -gt 0) {
  Write-Host '=== Offenders (hit but NOT trailing line; untouched) ==='
  $offenderList | ForEach-Object { Write-Host "  $_" }
  Write-Host ''
}

Write-Host ('=== {0} files {1} ===' -f ($(if ($Apply) { 'written' } else { 'would be stripped' })), $cleanList.Count)
if ($FullList) {
  $cleanList | ForEach-Object { Write-Host "  $_" }
} else {
  $cleanList | Select-Object -First 20 | ForEach-Object { Write-Host "  $_" }
  if ($cleanList.Count -gt 20) { Write-Host ("  ... and {0} more (use -FullList)" -f ($cleanList.Count - 20)) }
}

if (-not $Apply) {
  Write-Host ''
  Write-Host 'DRY-RUN only. Re-run with -Apply to modify files.'
}
