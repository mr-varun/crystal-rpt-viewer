// Search across many .rpt files: helper\rpt-index.ps1 reads them (view only, no database),
// a few at the same time. Results stay in memory and are read again only when a file changes.
'use strict';

const vscode = require('vscode');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const readline = require('readline');

const PS32 = path.join(process.env.SystemRoot || 'C:\\Windows',
  'SysWOW64', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const WORKERS = 4;
const IDLE_MS = 60000; // no answer for this long = one report hangs: skip it
const cache = new Map(); // path -> { stamp, rec }

async function findReports(dir, stop) {
  const out = [];
  const todo = [dir];
  while (todo.length && !stop.on) {
    const d = todo.pop();
    let items;
    try { items = await fs.promises.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const i of items) {
      const p = path.join(d, i.name);
      if (i.isDirectory()) { if (i.name !== 'node_modules' && i.name !== '.git') todo.push(p); }
      else if (/\.rpt$/i.test(i.name)) {
        try { const s = await fs.promises.stat(p); out.push({ path: p, stamp: `${s.mtimeMs}-${s.size}` }); } catch { /* gone */ }
      }
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

// Run one helper over the files. Resolves with the number of reports it answered for.
function runIndex(script, files, stop, onRecord) {
  return new Promise((resolve) => {
    const list = path.join(os.tmpdir(), `crystal-rpt-list-${crypto.randomBytes(8).toString('hex')}.txt`);
    fs.writeFileSync(list, files.map((f) => f.path).join('\r\n'), 'utf8');
    const p = spawn(PS32, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, list],
      { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let done = 0, why = '', timer;
    const kill = () => p.kill();
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => { why = `no answer after ${IDLE_MS / 1000} s`; kill(); }, IDLE_MS); };
    arm();
    stop.kills.add(kill);
    p.stderr.on('data', (d) => { if (why.length < 500) why += d; });
    p.on('error', (e) => { why = e.message; });
    const lines = readline.createInterface({ input: p.stdout });
    lines.on('line', (l) => {
      let rec;
      try { rec = JSON.parse(l.replace(/^\uFEFF/, '')); } catch { return; }
      arm();
      if (files[done]) onRecord(files[done], rec);
      done++;
    });
    let finished = false;
    const end = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      stop.kills.delete(kill);
      fs.rm(list, { force: true }, () => {});
      resolve({ done, why });
    };
    lines.on('close', end);
  });
}

async function indexAll(script, files, stop, onRecord) {
  const parts = Array.from({ length: Math.min(WORKERS, files.length) }, () => []);
  files.forEach((f, i) => parts[i % parts.length].push(f));
  await Promise.all(parts.map(async (part) => {
    let rest = part;
    while (rest.length && !stop.on) {
      const { done, why } = await runIndex(script, rest, stop, onRecord);
      if (stop.on || done >= rest.length) return;
      // the helper stopped on this report: note it and go on with the others
      onRecord(rest[done], { ok: false, path: rest[done].path, error: `Could not be read: ${why || 'helper stopped'}` });
      rest = rest.slice(done + 1);
    }
  }));
}

async function openSearch(context, uri) {
  let dir = uri && uri.fsPath;
  if (!dir) {
    const first = vscode.workspace.workspaceFolders && vscode.workspace.workspaceFolders[0];
    const pick = await vscode.window.showOpenDialog({
      canSelectFolders: true, canSelectFiles: false, openLabel: 'Search in this folder', defaultUri: first && first.uri
    });
    if (!pick || !pick.length) return;
    dir = pick[0].fsPath;
  }
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  const panel = vscode.window.createWebviewPanel('crystalRpt.search', `Reports: ${path.basename(dir)}`, vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [media] });
  const web = panel.webview;
  const nonce = crypto.randomBytes(16).toString('base64');
  let stop = null;
  const halt = () => { if (stop) { stop.on = true; for (const k of stop.kills) k(); } };
  panel.onDidDispose(halt);

  const run = async () => {
    halt();
    const mine = stop = { on: false, kills: new Set() };
    const send = (m) => { if (!mine.on) web.postMessage(m); };
    send({ type: 'start', dir });
    try {
      const files = await findReports(dir, mine);
      if (mine.on) return;
      let batch = [], sent = 0, last = 0;
      const flush = (force) => {
        if (!batch.length || (!force && Date.now() - last < 300)) return;
        last = Date.now(); sent += batch.length;
        send({ type: 'records', records: batch, done: sent, total: files.length });
        batch = [];
      };
      const todo = [];
      for (const f of files) {
        const c = cache.get(f.path);
        if (c && c.stamp === f.stamp) batch.push(c.rec); else todo.push(f);
      }
      flush(true);
      await indexAll(path.join(context.extensionPath, 'helper', 'rpt-index.ps1'), todo, mine, (f, rec) => {
        if (mine.on) return;
        if (rec.ok) cache.set(f.path, { stamp: f.stamp, rec });
        batch.push(rec);
        flush(false);
      });
      flush(true);
      send({ type: 'end', total: files.length });
    } catch (e) {
      send({ type: 'fail', error: String(e && e.message || e) });
    }
  };

  web.onDidReceiveMessage((m) => {
    if (!m) return;
    if (m.type === 'ready' || m.type === 'reload') run();
    if (m.type === 'open') vscode.commands.executeCommand('vscode.openWith', vscode.Uri.file(m.path), 'crystalRpt.viewer');
  });
  web.html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${web.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${web.asWebviewUri(vscode.Uri.joinPath(media, 'viewer.css'))}">
<title>Search in reports</title></head>
<body><div id="app"></div>
<script nonce="${nonce}" src="${web.asWebviewUri(vscode.Uri.joinPath(media, 'search.js'))}"></script>
</body></html>`;
}

module.exports = { openSearch, findReports, indexAll };
