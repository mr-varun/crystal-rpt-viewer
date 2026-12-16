# rpt-preview.ps1 - run a Crystal Reports 8 .rpt against its database and export it to HTML.
# Run with 32-bit PowerShell:
#   C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe -NoProfile -ExecutionPolicy Bypass -File rpt-preview.ps1 <path.rpt> <outDir>
# This DOES connect to the report's database (read only, through its stored ODBC data source).
# It is only started when the user clicks Preview. It never saves the .rpt
# (OpenReport mode 1 = work on a temp copy). Prints JSON to stdout.
param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$OutDir
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

$out = [ordered]@{ ok = $true; path = $Path }
$t0 = Get-Date
try {
    if (-not (Test-Path -LiteralPath $Path)) { throw "File not found: $Path" }
    if (-not (Test-Path -LiteralPath $OutDir)) { New-Item -ItemType Directory -Path $OutDir | Out-Null }
    $app = New-Object -ComObject CrystalRuntime.Application
    $r = $app.OpenReport($Path, 1)
    try { $r.EnableParameterPrompting = $false } catch {}
    try { $r.DisplayProgressDialog = $false } catch {}
    try { $r.DiscardSavedData() } catch {}   # always use fresh data, not data saved in the file
    $html = Join-Path $OutDir 'report.htm'
    $o = $r.ExportOptions
    $o.DestinationType = 1        # crEDTDiskFile
    $o.FormatType = 24            # crEFTHTML32Standard (Crystal 8 has no PDF export)
    $o.DiskFileName = $html
    try { $o.HTMLFileName = $html } catch {}
    $r.Export($false)             # $false = no export dialog
    if (-not (Test-Path -LiteralPath $html)) { throw 'Crystal did not write the HTML file.' }
    $out.html = $html
    $out.files = @(Get-ChildItem -LiteralPath $OutDir -File | ForEach-Object { $_.Name })
} catch {
    $out = [ordered]@{ ok = $false; path = $Path; error = "$_" }
} finally {
    $r = $null; $app = $null
    [GC]::Collect(); [GC]::WaitForPendingFinalizers()
}
$out.seconds = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
$out | ConvertTo-Json -Depth 5 -Compress
