# rpt-dump.ps1 - open a Crystal Reports 8 .rpt and write its structure as JSON to stdout.
# Run with 32-bit PowerShell:
#   C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe -NoProfile -ExecutionPolicy Bypass -File rpt-dump.ps1 <path.rpt>
# SAFETY: view only. Never reads SQLQueryString, never previews, exports, reads records or
# tests connectivity (those connect to the database and can show pop-up dialogs). Never saves.
param([Parameter(Mandatory = $true)][string]$Path)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

. (Join-Path $PSScriptRoot 'rpt-common.ps1')

$out = [ordered]@{ ok = $true; path = $Path }
try {
    if (-not (Test-Path -LiteralPath $Path)) { throw "File not found: $Path" }
    $out.sha256 = Get-Sha256 $Path   # the editor refuses to save when the file changed since
    $app = New-Object -ComObject CrystalRuntime.Application
    # 1 = open read-only use (crOpenReportByTempCopy)
    $r = $app.OpenReport($Path, 1)
    $out.report = Dump-Report $r $false
} catch {
    $out = [ordered]@{ ok = $false; path = $Path; error = "$_" }
} finally {
    $r = $null; $app = $null
    [GC]::Collect(); [GC]::WaitForPendingFinalizers()
}

$out | ConvertTo-Json -Depth 30 -Compress
