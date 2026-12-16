// Crystal RPT Viewer - view-only custom editor for Crystal Reports 8 .rpt files.
// Runs helper\rpt-dump.ps1 in 32-bit PowerShell and shows the JSON it returns.
'use strict';

const vscode = require('vscode');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const PS32 = path.join(process.env.SystemRoot || 'C:\\Windows',
  'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const TIMEOUT_MS = 60000;

function dumpReport(helper, file) {
  return new Promise((resolve) => {
    execFile(PS32,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, file],
      { timeout: TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err && !stdout) {
          const why = err.killed ? `timed out after ${TIMEOUT_MS / 1000} s` : err.message;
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

class RptEditorProvider {
  constructor(context) {
    this.context = context;
    this.helper = path.join(context.extensionPath, 'helper', 'rpt-dump.ps1');
    this.active = null;
  }

  openCustomDocument(uri) {
    return { uri, dispose() {} };
  }

  async resolveCustomEditor(document, panel) {
    const media = vscode.Uri.joinPath(this.context.extensionUri, 'media');
    panel.webview.options = { enableScripts: true, localResourceRoots: [media] };

    const load = async () => {
      panel.webview.html = this.page(panel.webview, null, document.uri.fsPath);
      const data = await dumpReport(this.helper, document.uri.fsPath);
      panel.webview.html = this.page(panel.webview, data, document.uri.fsPath);
    };

    const entry = { panel, load };
    this.active = entry;
    panel.onDidChangeViewState(() => { if (panel.active) this.active = entry; });
    panel.onDidDispose(() => { if (this.active === entry) this.active = null; });
    panel.webview.onDidReceiveMessage((m) => { if (m && m.type === 'reload') load(); });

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
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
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
