# rpt-dump.ps1 - open a Crystal Reports 8 .rpt and write its structure as JSON to stdout.
# Run with 32-bit PowerShell:
#   C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe -NoProfile -ExecutionPolicy Bypass -File rpt-dump.ps1 <path.rpt>
# SAFETY: view only. Never reads SQLQueryString, never previews, exports, reads records or
# tests connectivity (those connect to the database and can show pop-up dialogs). Never saves.
param([Parameter(Mandatory = $true)][string]$Path)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function G($obj, [string]$prop) {
    try { return $obj.$prop } catch { return $null }
}

# Font objects are IFontDisp: read them by late binding.
function FontText($o) {
    try {
        $fo = $o.Font
        if ($null -eq $fo) { return $null }
        $t = [System.__ComObject]
        $n = $t.InvokeMember('Name', 'GetProperty', $null, $fo, $null)
        $z = $t.InvokeMember('Size', 'GetProperty', $null, $fo, $null)
        $b = $t.InvokeMember('Bold', 'GetProperty', $null, $fo, $null)
        $i = $t.InvokeMember('Italic', 'GetProperty', $null, $fo, $null)
        $u = $t.InvokeMember('Underline', 'GetProperty', $null, $fo, $null)
        $x = "$n $z"
        if ($b) { $x += ' bold' }; if ($i) { $x += ' italic' }; if ($u) { $x += ' underline' }
        return $x
    } catch { return $null }
}

$KindNames = @{
    1 = 'field'; 2 = 'text'; 3 = 'line'; 4 = 'box'; 5 = 'subreport'
    6 = 'ole'; 7 = 'chart'; 8 = 'crosstab'; 9 = 'blob'; 10 = 'map'; 11 = 'olap'
}
$AreaKindNames = @{
    1 = 'Report Header'; 2 = 'Page Header'; 3 = 'Group Header'; 4 = 'Details'
    5 = 'Group Footer'; 7 = 'Page Footer'; 8 = 'Report Footer'
}

function Dump-Object($o) {
    $kind = G $o 'Kind'
    $d = [ordered]@{
        kind     = if ($KindNames.ContainsKey([int]$kind)) { $KindNames[[int]$kind] } else { "kind$kind" }
        name     = G $o 'Name'
        left     = G $o 'Left'
        top      = G $o 'Top'
        width    = G $o 'Width'
        height   = G $o 'Height'
        suppress = G $o 'Suppress'
    }
    switch ([int]$kind) {
        1 {
            $f = G $o 'Field'
            # Never read Value / NextValue / PreviousValue: they may read data.
            if ($f) { $d.field = G $f 'Name'; $d.fieldKind = G $f 'Kind' }
            $d.font = FontText $o
            $d.align = G $o 'HorAlignment'
        }
        2 {
            $d.text = G $o 'Text'
            $d.font = FontText $o
            $d.align = G $o 'HorAlignment'
        }
        3 { $d.right = G $o 'Right'; $d.bottom = G $o 'Bottom' }
        4 { $d.right = G $o 'Right'; $d.bottom = G $o 'Bottom' }
        5 { $d.subreport = G $o 'SubreportName' }
        9 { $f = G $o 'Field'; if ($f) { $d.field = G $f 'Name' } }   # picture (blob) field
    }
    return $d
}

function Dump-Report($r, [bool]$isSub) {
    try { $r.EnableParameterPrompting = $false } catch {}
    $rep = [ordered]@{}
    if (-not $isSub) {
        $rep.title    = G $r 'ReportTitle'
        $rep.subject  = G $r 'ReportSubject'
        $rep.author   = G $r 'ReportAuthor'
        $rep.comments = G $r 'ReportComments'
        $rep.paperOrientation = G $r 'PaperOrientation'
        $rep.paperSize = G $r 'PaperSize'
    }

    $tables = @()
    try {
        foreach ($t in $r.Database.Tables) {
            $tables += [ordered]@{
                name     = G $t 'Name'
                location = G $t 'Location'
                dll      = G $t 'DllName'
                server   = G $t 'LogOnServerName'
                database = G $t 'LogOnDatabaseName'
                user     = G $t 'LogOnUserID'
            }
        }
    } catch { $tables += [ordered]@{ error = "$_" } }
    $rep.tables = $tables

    $links = @()
    try {
        foreach ($l in $r.Database.Links) {
            if ($null -eq (G $l 'SourceTable')) { continue }
            $links += [ordered]@{
                from = G (G $l 'SourceTable') 'Name'
                to   = G (G $l 'DestinationTable') 'Name'
                fromFields = @(foreach ($f in (G $l 'SourceFields')) { G $f 'Name' })
                toFields   = @(foreach ($f in (G $l 'DestinationFields')) { G $f 'Name' })
            }
        }
    } catch {}
    $rep.links = $links

    $rep.recordSelection = G $r 'RecordSelectionFormula'
    $rep.groupSelection  = G $r 'GroupSelectionFormula'

    $rep.formulas = @(foreach ($f in (G $r 'FormulaFields')) {
        [ordered]@{ name = G $f 'FormulaFieldName'; text = G $f 'Text' }
    })

    $rep.parameters = @(foreach ($p in (G $r 'ParameterFields')) {
        [ordered]@{
            name   = G $p 'ParameterFieldName'
            prompt = G $p 'Prompt'
            type   = G $p 'ValueType'
        }
    })

    $rep.groups = @(foreach ($a in (G $r 'Areas')) {
        $k = G $a 'Kind'
        if ([int]$k -eq 3) {
            $gf = G $a 'GroupConditionField'
            [ordered]@{ area = G $a 'Name'; field = G $gf 'Name'; condition = G $a 'GroupCondition' }
        }
    })

    $rep.sorts = @(foreach ($s in (G $r 'RecordSortFields')) {
        [ordered]@{ field = G (G $s 'Field') 'Name'; direction = G $s 'SortDirection' }
    })

    $sections = @()
    $subNames = @()
    $groupNo = 0
    foreach ($a in (G $r 'Areas')) {
        $ak = [int](G $a 'Kind')
        $area = if ($AreaKindNames.ContainsKey($ak)) { $AreaKindNames[$ak] } else { "Area kind $ak" }
        if ($ak -eq 3) { $groupNo++; $area = "Group Header #$groupNo" }
        if ($ak -eq 5) { $area = "Group Footer" }
        foreach ($s in (G $a 'Sections')) {
            $objs = @()
            foreach ($o in (G $s 'ReportObjects')) {
                $d = Dump-Object $o
                if ($d.kind -eq 'subreport' -and $d.subreport) { $subNames += $d.subreport }
                $objs += $d
            }
            $sections += [ordered]@{
                area     = $area
                name     = G $s 'Name'
                height   = G $s 'Height'
                suppress = G $s 'Suppress'
                objects  = $objs
            }
        }
    }
    $rep.sections = $sections

    if (-not $isSub) {
        $subs = @()
        foreach ($n in ($subNames | Select-Object -Unique)) {
            try {
                $sr = $r.OpenSubreport($n)
                $sd = Dump-Report $sr $true
                $sd.name = $n
                $subs += $sd
            } catch { $subs += [ordered]@{ name = $n; error = "$_" } }
        }
        $rep.subreports = $subs
    }
    return $rep
}

$out = [ordered]@{ ok = $true; path = $Path }
try {
    if (-not (Test-Path -LiteralPath $Path)) { throw "File not found: $Path" }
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
