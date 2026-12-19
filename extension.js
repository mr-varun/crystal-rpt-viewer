// Crystal RPT Viewer - custom editor for Crystal Reports 8 .rpt files.
// Edit tab: helper\rpt-edit.ps1, the only code that writes a .rpt, always after a confirm and with a .bak.
// Design view: helper\rpt-dump.ps1 (no database). Preview: helper\rpt-preview.ps1, only on a click
// (reads the report's database, read only). Both run in 32-bit PowerShell and print JSON.
'use strict';

const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const { execFile, spawn } = require('child_process');
const { openSearch } = require('./search');

const PS32 = path.join(process.env.SystemRoot || 'C:\\Windows',
  'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const TIMEOUT_MS = 60000;
const PREVIEW_TIMEOUT_MS = 120000;
// Preview HTML + images hold bank data (edits hold report text): kept in one temp folder, deleted after use.
const PREVIEW_ROOT = path.join(os.tmpdir(), 'crystal-rpt-viewer');

function runHelper(script, args, timeoutMs) {
  const file = args[0];
  return new Promise((resolve) => {
    execFile(PS32,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
      { timeout: timeoutMs, windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err && !stdout) {
          const why = err.killed
            ? `timed out after ${timeoutMs / 1000} s (Crystal may have shown a dialog, for example a database error; it was closed)`
            : err.message;
          resolve({ ok: false, path: file, error: `Helper failed: ${why}\n${stderr || ''}` });
          return;
        }
        try {
          resolve(JSON.parse(stdout.replace(/^\uFEFF/, '')));
        } catch (e) {
          resolve({ ok: false, path: file, error: `Bad helper output: ${e.message}\n${stdout.slice(0, 500)}\n${stderr || ''}` });
        }
      });
  });
}

function removeDir(dir) {
  if (dir && dir.startsWith(PREVIEW_ROOT)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
}

// Remove preview folders left by a crash or a closed VS Code (older than 1 hour).
function cleanOldPreviews() {
  try {
    for (const name of fs.readdirSync(PREVIEW_ROOT)) {
      const dir = path.join(PREVIEW_ROOT, name);
      if (Date.now() - fs.statSync(dir).mtimeMs > 3600 * 1000) removeDir(dir);
    }
  } catch { /* folder missing: nothing to do */ }
}

function openDesigner(file) {
  const exe = vscode.workspace.getConfiguration('crystalRpt').get('designerPath');
  if (!exe || !fs.existsSync(exe)) {
    vscode.window.showErrorMessage(`Crystal designer not found: ${exe}. Set "crystalRpt.designerPath" in the settings.`);
    return;
  }
  const p = spawn(exe, [file], { detached: true, stdio: 'ignore' });
  p.on('error', (e) => vscode.window.showErrorMessage(`Could not start the Crystal designer: ${e.message}`));
  p.unref();
}

class RptEditorProvider {
  constructor(context) {
    this.context = context;
    this.helper = path.join(context.extensionPath, 'helper', 'rpt-dump.ps1');
    this.previewHelper = path.join(context.extensionPath, 'helper', 'rpt-preview.ps1');
    this.editHelper = path.join(context.extensionPath, 'helper', 'rpt-edit.ps1');
    this.active = null;
    this.entries = new Set();
  }

  async save(panel, file, state, m) {
    if (state.saving) return;
    state.saving = true;
    let dir = null;
    try {
      const n = m.changes.length;
      const yes = await vscode.window.showWarningMessage(
        `Save ${n} change${n === 1 ? '' : 's'} to ${path.basename(file)}?`,
        { modal: true, detail: 'The old file is kept next to it as a .bak copy.' }, 'Save');
      if (yes !== 'Save') { panel.webview.postMessage({ type: 'saved', ok: false, cancelled: true }); return; }
      dir = path.join(PREVIEW_ROOT, crypto.randomBytes(8).toString('hex'));
      fs.mkdirSync(dir, { recursive: true });
      const job = path.join(dir, 'changes.json');
      fs.writeFileSync(job, JSON.stringify({ sha256: m.sha256, changes: m.changes }), 'utf8');
      const res = await runHelper(this.editHelper, [file, job, dir], TIMEOUT_MS);
      if (!res.ok) { panel.webview.postMessage({ type: 'saved', ok: false, error: res.error }); return; }
      state.dirty = false;
      vscode.window.showInformationMessage(`Saved ${path.basename(file)}. Old file: ${path.basename(res.backup)}`);
      for (const e of this.entries) if (e.file.toLowerCase() === file.toLowerCase()) e.load();
    } catch (e) {
      panel.webview.postMessage({ type: 'saved', ok: false, error: String(e && e.message || e) });
    } finally {
      removeDir(dir);
      state.saving = false;
    }
  }

  async preview(panel, file, state) {
    if (state.busy) return;
    state.busy = true;
    removeDir(state.dir);
    const dir = path.join(PREVIEW_ROOT, crypto.randomBytes(8).toString('hex'));
    state.dir = dir;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const res = await runHelper(this.previewHelper, [file, dir], PREVIEW_TIMEOUT_MS);
      if (!res.ok) {
        removeDir(dir);
        panel.webview.postMessage({ type: 'preview', ok: false, error: res.error });
        return;
      }
      // Crystal 8 writes the HTML in the Windows ANSI code page.
      let html = fs.readFileSync(res.html, 'latin1');
      const files = new Map(fs.readdirSync(dir).map((n) => [n.toLowerCase(), n]));
      html = html.replace(/(\bsrc\s*=\s*)("([^"]*)"|'([^']*)'|([^\s>]+))/gi, (m, pre, _q, a, b, c) => {
        const name = files.get(String(a ?? b ?? c).toLowerCase());
        if (!name) return pre + '""';
        return pre + '"' + panel.webview.asWebviewUri(vscode.Uri.file(path.join(dir, name))) + '"';
      });
      panel.webview.postMessage({ type: 'preview', ok: true, html, seconds: res.seconds });
    } catch (e) {
      removeDir(dir);
      panel.webview.postMessage({ type: 'preview', ok: false, error: String(e && e.message || e) });
    } finally {
      state.busy = false;
    }
  }

  openCustomDocument(uri) {
    return { uri, dispose() {} };
  }

  async resolveCustomEditor(document, panel) {
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    panel.webview.options = { enableScripts: true, localResourceRoots: [media, vscode.Uri.file(PREVIEW_ROOT)] };
    const state = { busy: false, dir: null, saving: false, dirty: false };
    // Only real files can be edited (not, for example, the old version in a git diff).
    const canEdit = document.uri.scheme === 'file';

    const load = async () => {
      if (state.dirty) {
        const yes = await vscode.window.showWarningMessage('Reload and lose the changes that are not saved?', { modal: true }, 'Reload');
        if (yes !== 'Reload') return;
        state.dirty = false;
      }
      panel.webview.html = this.page(panel.webview, null, document.uri.fsPath);
      const data = await runHelper(this.helper, [document.uri.fsPath], TIMEOUT_MS);
      data.canEdit = canEdit;
      panel.webview.html = this.page(panel.webview, data, document.uri.fsPath);
    };

    const entry = { panel, load, file: document.uri.fsPath };
    this.entries.add(entry);
    this.active = entry;
    panel.onDidChangeViewState(() => { if (panel.active) this.active = entry; });
    panel.onDidDispose(() => {
      this.entries.delete(entry);
      if (this.active === entry) this.active = null;
      removeDir(state.dir);
    });
    panel.webview.onDidReceiveMessage((m) => {
      if (m && m.type === 'reload') load();
      if (m && m.type === 'preview') this.preview(panel, document.uri.fsPath, state);
      if (m && m.type === 'dirty') state.dirty = !!m.value;
      if (m && m.type === 'designer') openDesigner(document.uri.fsPath);
      if (m && m.type === 'save' && canEdit) this.save(panel, document.uri.fsPath, state, m);
    });

    await load();
  }

  page(webview, data, file) {
    const nonce = crypto.randomBytes(16).toString('base64');
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    const css = webview.asWebviewUri(vscode.Uri.joinPath(media, 'viewer.css'));
    const js = webview.asWebviewUri(vscode.Uri.joinPath(media, 'viewer.js'));
    // JSON inside <script>: escape "<" so the data can never close the tag.
    const json = JSON.stringify(data).replace(/</g, '\\u003c');
    const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${css}">
<title>${esc(path.basename(file))}</title></head>
<body>
<div id="app">${data ? '' : `<p class="loading">Reading ${esc(path.basename(file))} with the Crystal runtime…</p>`}</div>
<script id="rpt-data" type="application/json" nonce="${nonce}">${json}</script>
<script nonce="${nonce}" src="${js}"></script>
</body></html>`;
  }
}

function activate(context) {
  cleanOldPreviews();
  const provider = new RptEditorProvider(context);
  context.subscriptions.push(
    vscode.window.registerCustomEditorProvider('crystalRpt.viewer', provider, {
      webviewOptions: { retainContextWhenHidden: true },
      supportsMultipleEditorsPerDocument: true
    }),
    vscode.commands.registerCommand('crystalRpt.refresh', () => {
      if (provider.active) provider.active.load();
    }),
    vscode.commands.registerCommand('crystalRpt.openDesigner', (uri) => {
      const file = uri && uri.fsPath || provider.active && provider.active.file;
      if (file) openDesigner(file);
    }),
    vscode.commands.registerCommand('crystalRpt.search', (uri) => openSearch(context, uri))
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
