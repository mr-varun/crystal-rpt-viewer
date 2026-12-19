# rpt-index.ps1 - read many .rpt files for the search page. Prints one JSON line per report.
# Run with 32-bit PowerShell: ... -File rpt-index.ps1 <list.txt>   (UTF-8, one full path per line)
# SAFETY: view only, like rpt-dump.ps1: never connects to a database, never saves.
param([Parameter(Mandatory = $true)][string]$ListFile)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
. (Join-Path $PSScriptRoot 'rpt-common.ps1')

# items: [kind, where, name, value]
function Index-Report($r, [string]$prefix) {
    foreach ($t in $r.Database.Tables) { , @('table', "${prefix}Database", (G $t 'Name'), (G $t 'Location')) }
    foreach ($f in $r.FormulaFields) { , @('formula', "${prefix}Formulas", ('@' + (G $f 'FormulaFieldName')), (G $f 'Text')) }
    $sel = G $r 'RecordSelectionFormula'
    if ($sel) { , @('selection', "${prefix}Record selection", '', $sel) }
    $subs = @()
    foreach ($s in $r.Sections) {
        $sn = $prefix + (G $s 'Name')
        foreach ($o in $s.ReportObjects) {
            switch ([int](G $o 'Kind')) {
                1 { , @('field', $sn, (G $o 'Name'), (G (G $o 'Field') 'Name')) }
                2 { , @('text', $sn, (G $o 'Name'), (G $o 'Text')) }
                5 { $subs += G $o 'SubreportName' }
                9 { , @('field', $sn, (G $o 'Name'), (G (G $o 'Field') 'Name')) }
            }
        }
    }
    foreach ($n in ($subs | Select-Object -Unique)) { Index-Report ($r.OpenSubreport($n)) "subreport ${n}: " }
}

$app = New-Object -ComObject CrystalRuntime.Application
foreach ($p in [System.IO.File]::ReadAllLines($ListFile, [System.Text.Encoding]::UTF8)) {
    if (-not $p) { continue }
    try {
        $r = $app.OpenReport($p, 1)
        $line = [ordered]@{ ok = $true; path = $p; title = G $r 'ReportTitle'; items = @(Index-Report $r '') }
    } catch { $line = [ordered]@{ ok = $false; path = $p; error = $_.Exception.Message } }
    $r = $null
    [Console]::Out.WriteLine(($line | ConvertTo-Json -Depth 5 -Compress))
    [Console]::Out.Flush()
}
