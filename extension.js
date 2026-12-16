// Crystal RPT Viewer - custom editor for Crystal Reports 8 .rpt files. Never saves the .rpt.
// Design view: helper\rpt-dump.ps1 (no database). Preview: helper\rpt-preview.ps1, only on a click
// (reads the report's database, read only). Both run in 32-bit PowerShell and print JSON.
'use strict';

const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const PS32 = path.join(process.env.SystemRoot || 'C:\\Windows',
  'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const TIMEOUT_MS = 60000;
const PREVIEW_TIMEOUT_MS = 120000;
// Preview HTML + images hold bank data: kept in one temp folder, deleted after use.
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

class RptEditorProvider {
  constructor(context) {
    this.context = context;
    this.helper = path.join(context.extensionPath, 'helper', 'rpt-dump.ps1');
    this.previewHelper = path.join(context.extensionPath, 'helper', 'rpt-preview.ps1');
    this.active = null;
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
    const state = { busy: false, dir: null };

    const load = async () => {
      panel.webview.html = this.page(panel.webview, null, document.uri.fsPath);
      const data = await runHelper(this.helper, [document.uri.fsPath], TIMEOUT_MS);
      panel.webview.html = this.page(panel.webview, data, document.uri.fsPath);
    };

    const entry = { panel, load };
    this.active = entry;
    panel.onDidChangeViewState(() => { if (panel.active) this.active = entry; });
    panel.onDidDispose(() => {
      if (this.active === entry) this.active = null;
      removeDir(state.dir);
    });
    panel.webview.onDidReceiveMessage((m) => {
      if (m && m.type === 'reload') load();
      if (m && m.type === 'preview') this.preview(panel, document.uri.fsPath, state);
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
    })
  );
}

function deactivate() {}

module.exports = { activate, deactivate };
