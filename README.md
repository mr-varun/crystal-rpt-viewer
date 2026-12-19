# Crystal RPT Viewer

A VS Code extension to view, edit and search Crystal Reports 8 `.rpt` files.

| Tab | Shows |
|---|---|
| Preview | Click **Run preview**: Crystal runs the report with real data from its database (through the report's ODBC data source, read only) and exports HTML, shown here with pictures. Only on a click. Temp files in `%TEMP%\crystal-rpt-viewer` are deleted when the tab closes (left-overs after 1 hour, at the next start). |
| Layout | Each section (Report Header, Page Header, Details…) with its fields, text, lines and boxes at their real place. Hover an object for full details. Zoom 50–200 %. |
| Details | File info, database tables (as stored), table links, record selection formula, formulas, parameters, groups, sort fields, all objects per section |
| Find | One filterable list of every field, text and formula |
| Edit | Change the record selection formula, formulas, text objects and table locations, then **Save to report**. See Safety. |
| Subreport: … | Same as Layout + Details, one tab per subreport |

## Commands

| Command | Does |
|---|---|
| **Crystal RPT: Search in reports…** (also: right-click a folder) | Reads every `.rpt` in the folder and its subfolders, then finds tables, fields, formulas, selection formulas and text. For example "which reports use table X". Click a report to open it. |
| **Crystal RPT: Open in Crystal Designer** (also: button on the page, right-click a `.rpt`) | Opens the report in `crw32.exe`. Other install place: setting `crystalRpt.designerPath`. |
| **Crystal RPT: Reload report** | Reads the file again |

## Needs

- Windows, with the **32-bit Crystal Reports 8 runtime** (`CrystalRuntime.Application`, `craxdrt.dll`).
- No npm packages, no build step.

## Safety

The `.rpt` is only written by **Save to report** in the Edit tab. Everything else opens it as a temp copy.

- Design view (`helper\rpt-dump.ps1`) never connects: it never previews, exports or reads records,
  and never reads `SQLQueryString` or field `Value`s (those connect and can show pop-up dialogs).
- Preview (`helper\rpt-preview.ps1`) connects, read only, and only when you click. Crystal 8 has no PDF export
  ("Missing or out-of-date export DLL"), so it exports HTML 3.2. If Crystal shows a dialog, the helper is stopped after 2 minutes.

- Edit (`helper\rpt-edit.ps1`) never connects. After you confirm, it checks the formulas, saves to a temp file, opens that
  file again and compares it with the original. Only if nothing else changed does it replace the report. The old file stays as
  `<name>.rpt.<date-time>.bak`. It refuses if the file was changed by another program in the meantime.
- Edit limits: a changed text object gets one font (mixed fonts or a field inside the text: use the Crystal Designer); no
  Unicode-only characters (Crystal 8 can't store them); subreports are view only; closing the tab loses unsaved changes.
- Search (`helper\rpt-index.ps1`) never connects and never saves.

## How it works

`extension.js` runs `helper\rpt-dump.ps1` in **32-bit** PowerShell
(`C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe`). The helper opens the report through the
Crystal runtime and prints JSON. `media\viewer.js` draws the page from that JSON.

Test the helper alone:

```
C:\Windows\SysWOW64\WindowsPowerShell\v1.0\powershell.exe -NoProfile -ExecutionPolicy Bypass -File helper\rpt-dump.ps1 "C:\path\report.rpt"
```

## Install (local, no packaging)

Link this folder into the VS Code extensions folder, then restart VS Code:

```
mklink /J "%USERPROFILE%\.vscode\extensions\varun.crystal-rpt-viewer-0.1.0" "D:\04_PERSONAL\crystal-rpt-viewer"
```

Open any `.rpt` file. To see the raw file instead: right-click the tab → **Reopen Editor With… → Text Editor**.
Command **Crystal RPT: Reload report** (or the Reload button) reads the file again.

To remove: delete the junction `%USERPROFILE%\.vscode\extensions\varun.crystal-rpt-viewer-0.1.0` and restart VS Code.

## Licence

MIT, see `LICENSE`.
