# rpt-edit.ps1 - apply text changes to a Crystal Reports 8 .rpt and save it. Prints JSON to stdout.
# Run with 32-bit PowerShell: ... -File rpt-edit.ps1 <path.rpt> <changes.json> <workDir>
# changes.json: { sha256, changes: [ { type: formula|text|selection|table, ..., old, value } ] }
# SAFETY: works on a temp copy; checks every formula; saves to <workDir>, opens that file again and
# compares it with the original. Only when nothing else changed does it replace the report, in one step,
# keeping the original as <name>.rpt.<date-time>.bak. Any problem = the report is not touched.
# Never connects to the database.
param(
    [Parameter(Mandatory = $true)][string]$Path,
    [Parameter(Mandatory = $true)][string]$ChangesFile,
    [Parameter(Mandatory = $true)][string]$WorkDir
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'rpt-common.ps1')

function Norm($s) { return ([string]$s).Replace("`r`n", "`n").Replace("`r", "`n") }
function Same($a, $b) { return (Norm $a) -ceq (Norm $b) }
function Get-Sections($r) { foreach ($a in $r.Areas) { foreach ($s in $a.Sections) { $s } } }
function Get-Formula($r, [string]$name) {
    foreach ($f in $r.FormulaFields) { if ($f.FormulaFieldName -ceq $name) { return $f } }
    throw "Formula @$name not found."
}
function Label($c) {
    switch ($c.type) {
        'formula'   { "Formula @$($c.name)" }
        'text'      { "Text $($c.name)" }
        'selection' { 'Record selection formula' }
        'table'     { "Table $($c.name)" }
        default     { "Unknown change '$($c.type)'" }
    }
}
# Where a change lives in the Dump-Report result: the object and the key.
function Get-Slot($d, $c) {
    switch ($c.type) {
        'formula'   { $h = @($d.formulas | Where-Object { $_.name -ceq $c.name })[0]; $k = 'text' }
        'text'      { $h = $d.sections[[int]$c.section].objects[[int]$c.object]; $k = 'text' }
        'selection' { $h = $d; $k = 'recordSelection' }
        'table'     { $h = $d.tables[[int]$c.index]; $k = 'location' }
        default     { throw (Label $c) }
    }
    if ($null -eq $h) { throw "$(Label $c): not found in the report." }
    if ($c.type -in 'text', 'table' -and $h.name -cne $c.name) { throw "$(Label $c): found '$($h.name)' in its place. Reload the report." }
    if ($c.type -eq 'text' -and $h.kind -ne 'text') { throw "$(Label $c): is not a text object." }
    return @{ h = $h; k = $k }
}

$out = [ordered]@{ ok = $true; path = $Path }
$side = $null
try {
    $Path = (Get-Item -LiteralPath $Path).FullName
    if ((Get-Item -LiteralPath $Path).IsReadOnly) { throw 'The report file is read-only.' }
    $job = [System.IO.File]::ReadAllText($ChangesFile, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
    $changes = @($job.changes)
    if ($changes.Count -eq 0) { throw 'No changes to save.' }
    $stale = 'The report file was changed by another program after it was opened here. Reload it first.'
    if ((Get-Sha256 $Path) -ne $job.sha256) { throw $stale }

    $app = New-Object -ComObject CrystalRuntime.Application
    $r = $app.OpenReport($Path, 1)
    $before = Dump-Report $r $false
    foreach ($c in $changes) {
        $slot = Get-Slot $before $c
        if (-not (Same $slot.h[$slot.k] $c.old)) { throw "$(Label $c): the old value does not match. Reload the report." }
    }

    # ---- apply: formulas first, because the selection formula may use them ----
    $errors = @()
    $order = @{ formula = 0; text = 1; selection = 2; table = 3 }
    foreach ($c in ($changes | Sort-Object { $order[$_.type] })) {
        $v = (Norm $c.value).Replace("`n", "`r`n")
        try {
            switch ($c.type) {
                'formula' {
                    $f = Get-Formula $r $c.name
                    $null = $f.Text
                    $r.FormulaSyntax = $r.LastGetFormulaSyntax   # keep Crystal or Basic syntax
                    $f.Text = $v
                }
                'text' { @((@(Get-Sections $r)[[int]$c.section]).ReportObjects)[[int]$c.object].SetText($v) }
                'selection' {
                    $null = $r.RecordSelectionFormula
                    $r.FormulaSyntax = $r.LastGetFormulaSyntax
                    $r.RecordSelectionFormula = $v
                }
                'table' {
                    if (-not $v.Trim()) { throw 'the location is empty.' }
                    @($r.Database.Tables)[[int]$c.index].Location = $v
                }
            }
        } catch { $errors += "$(Label $c): $($_.Exception.Message)" }
    }
    # Crystal stores a broken formula without complaint, so check each one.
    foreach ($c in ($changes | Where-Object { $_.type -eq 'formula' })) {
        $good = $false; $msg = ''
        (Get-Formula $r $c.name).Check([ref]$good, [ref]$msg)
        if (-not $good) { $errors += "$(Label $c): $msg" }
    }
    if ($errors.Count) { throw ($errors -join "`n") }

    # ---- save to the work folder, open again, compare ----
    $new = Join-Path $WorkDir 'new.rpt'
    $r.SaveAs($new, 2048)
    $r2 = $app.OpenReport($new, 1)
    $after = Dump-Report $r2 $false
    foreach ($c in $changes) {
        $sa = Get-Slot $after $c
        if (-not (Same $sa.h[$sa.k] $c.value)) {
            throw "$(Label $c): Crystal stored it differently (a character this old Crystal cannot keep?): $($sa.h[$sa.k])"
        }
        $sb = Get-Slot $before $c
        $sb.h[$sb.k] = $sa.h[$sa.k]
    }
    if (($before | ConvertTo-Json -Depth 30 -Compress) -cne ($after | ConvertTo-Json -Depth 30 -Compress)) {
        throw 'Saving would also change other parts of the report.'
    }

    # ---- replace the report, original becomes the backup ----
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
    $bak = "$Path.$stamp.bak"
    for ($i = 2; Test-Path -LiteralPath $bak; $i++) { $bak = "$Path.$stamp-$i.bak" }
    $side = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
    [System.IO.File]::Copy($new, $side)
    if ((Get-Sha256 $Path) -ne $job.sha256) { throw $stale }
    [System.IO.File]::Replace($side, $Path, $bak)
    $out.backup = $bak
    $out.count = $changes.Count
} catch {
    $out = [ordered]@{ ok = $false; path = $Path; error = $_.Exception.Message }
} finally {
    if ($side -and (Test-Path -LiteralPath $side)) { Remove-Item -LiteralPath $side -Force -ErrorAction SilentlyContinue }
    $r = $null; $r2 = $null; $app = $null
    [GC]::Collect(); [GC]::WaitForPendingFinalizers()
}
$out | ConvertTo-Json -Depth 5 -Compress
