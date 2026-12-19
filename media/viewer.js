// Crystal RPT Viewer - page script. Builds the page from the JSON with DOM calls only
// (textContent, never innerHTML), so report text can't inject HTML.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const data = JSON.parse(document.getElementById('rpt-data').textContent);
  if (!data) return; // still loading

  const TWIP = 15; // 1440 twips per inch, 96 px per inch

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v;
      else if (k === 'text') e.textContent = v;
      else if (k === 'style') Object.assign(e.style, v);
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v);
    }
    for (const k of kids.flat()) if (k != null) e.append(k);
    return e;
  }
  const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]); // PowerShell may unwrap 1-item arrays

  // ---------- header ----------
  const fileName = data.path.split(/[\\/]/).pop();
  const header = el('div', { class: 'top' },
    el('h1', { text: fileName }),
    el('span', { class: 'path', text: data.path }),
    el('button', { text: 'Open in Crystal Designer', onclick: () => vscode.postMessage({ type: 'designer' }) }),
    el('button', { text: 'Reload', onclick: () => vscode.postMessage({ type: 'reload' }) }));
  app.append(header);

  if (!data.ok) {
    app.append(el('div', { class: 'error' }, el('b', { text: 'Could not read the report' }), el('pre', { text: data.error })));
    return;
  }
  const rep = data.report;

  // ---------- tabs ----------
  const tabsBar = el('div', { class: 'tabs' });
  const body = el('div', { class: 'tabbody' });
  app.append(tabsBar, body);
  const views = {};
  function tab(name, build) {
    const b = el('button', { class: 'tab', text: name, onclick: () => show(name) });
    tabsBar.append(b);
    views[name] = { b, build, node: null };
  }
  function show(name) {
    for (const [n, v] of Object.entries(views)) {
      v.b.classList.toggle('on', n === name);
      if (v.node) v.node.hidden = n !== name;
    }
    const v = views[name];
    if (!v.node) { v.node = v.build(); body.append(v.node); }
    const st = vscode.getState() || {}; st.tab = name; vscode.setState(st);
  }

  // ---------- layout ----------
  function parseFont(f) {
    if (!f) return null;
    const m = /^(.*?) ([\d.]+)( bold)?( italic)?( underline)?$/.exec(f);
    if (!m) return null;
    return { family: m[1], size: parseFloat(m[2]), bold: !!m[3], italic: !!m[4], underline: !!m[5] };
  }
  const ALIGN = { 1: 'left', 2: 'center', 3: 'right', 4: 'justify' };

  function objTitle(o) {
    const lines = [`${o.kind}: ${o.name}`];
    if (o.field) lines.push(o.field);
    if (o.text) lines.push(o.text);
    if (o.subreport) lines.push(`subreport: ${o.subreport}`);
    if (o.font) lines.push(o.font);
    lines.push(`left ${o.left}, top ${o.top}, width ${o.width}, height ${o.height} (twips)`);
    if (o.suppress) lines.push('suppressed');
    return lines.join('\n');
  }

  function drawObject(o, secH) {
    const s = {};
    let cls = 'obj ' + o.kind;
    if (o.suppress) cls += ' suppressed';
    if (o.kind === 'line') {
      const top = Math.min(o.top, o.bottom ?? o.top), bottom = Math.max(o.top, o.bottom ?? o.top);
      const right = o.right ?? (o.left + o.width);
      if (bottom - top < 30) { // horizontal
        Object.assign(s, { left: o.left / TWIP + 'px', top: top / TWIP + 'px', width: Math.max(1, (right - o.left) / TWIP) + 'px', height: '0' });
        cls += ' hline';
      } else { // vertical; may run past this section
        Object.assign(s, { left: o.left / TWIP + 'px', top: top / TWIP + 'px', height: Math.max(1, (Math.min(bottom, secH || bottom) - top) / TWIP) + 'px', width: '0' });
        cls += ' vline';
      }
      return el('div', { class: cls, style: s, title: objTitle(o) });
    }
    if (o.kind === 'box') {
      const right = o.right ?? (o.left + o.width), bottom = o.bottom ?? (o.top + o.height);
      Object.assign(s, { left: o.left / TWIP + 'px', top: o.top / TWIP + 'px', width: (right - o.left) / TWIP + 'px', height: (bottom - o.top) / TWIP + 'px' });
      return el('div', { class: cls, style: s, title: objTitle(o) });
    }
    Object.assign(s, { left: o.left / TWIP + 'px', top: o.top / TWIP + 'px', width: o.width / TWIP + 'px', height: o.height / TWIP + 'px' });
    const f = parseFont(o.font);
    if (f) {
      s.fontFamily = `"${f.family}", serif`;
      s.fontSize = f.size + 'pt';
      if (f.bold) s.fontWeight = 'bold';
      if (f.italic) s.fontStyle = 'italic';
      if (f.underline) s.textDecoration = 'underline';
    }
    if (ALIGN[o.align]) s.textAlign = ALIGN[o.align];
    let label = o.text;
    // short form in the layout: {table.column} -> {column}; full name is in the tooltip
    if (o.kind === 'field') label = (o.field || o.name).replace(/\{[^{}@?.]+\.([^{}]+)\}/g, '{$1}');
    if (o.kind === 'subreport') label = `[subreport: ${o.subreport}]`;
    if (o.kind === 'blob') label = '🖼 picture' + (o.field ? '\n' + o.field.replace(/\{[^{}@?.]+\.([^{}]+)\}/g, '{$1}') : '');
    if (label == null) label = `[${o.kind}]`;
    return el('div', { class: cls, style: s, title: objTitle(o), text: label });
  }

  function pageWidth(r) {
    let w = 0;
    for (const sec of arr(r.sections)) for (const o of arr(sec.objects)) {
      w = Math.max(w, (o.right ?? 0), o.left + (o.width || 0));
    }
    const paper = r.paperOrientation === 2 ? 15840 : 12240; // 11in / 8.5in
    return Math.max(w + 360, paper - 1440);
  }

  function buildLayout(r) {
    const wrap = el('div', { class: 'layout' });
    const st = vscode.getState() || {};
    let zoom = st.zoom || 1;
    const page = el('div', { class: 'page', style: { width: pageWidth(r) / TWIP + 'px' } });
    const zoomBar = el('div', { class: 'zoombar' }, el('span', { text: 'Zoom: ' }),
      [0.5, 0.75, 1, 1.25, 1.5, 2].map((z) => el('button', {
        text: Math.round(z * 100) + '%',
        onclick: () => { zoom = z; page.style.zoom = z; const s2 = vscode.getState() || {}; s2.zoom = z; vscode.setState(s2); }
      })),
      el('label', {}, el('input', { type: 'checkbox', onchange: (e) => wrap.classList.toggle('hidesup', e.target.checked) }), ' hide suppressed'));
    page.style.zoom = zoom;
    for (const sec of arr(r.sections)) {
      const h = (sec.height || 0) / TWIP;
      const band = el('div', { class: 'band' + (sec.suppress ? ' suppressed' : '') },
        el('div', { class: 'bandlabel', text: `${sec.area || sec.name}${sec.suppress ? ' (suppressed)' : ''}`, title: `${sec.name}, height ${sec.height} twips` }),
        el('div', { class: 'bandbody' + (h < 14 ? ' thin' : ''), style: { height: Math.max(h, 14) + 'px' } },
          arr(sec.objects).map((o) => drawObject(o, sec.height))));
      page.append(band);
    }
    wrap.append(zoomBar, page);
    return wrap;
  }

  // ---------- details ----------
  function table(headers, rows) {
    if (!rows.length) return el('p', { class: 'none', text: 'none' });
    return el('table', {},
      el('thead', {}, el('tr', {}, headers.map((h) => el('th', { text: h })))),
      el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c) => el('td', { text: c == null ? '' : String(c) }))))));
  }
  function section(title, ...kids) {
    return el('section', {}, el('h2', { text: title }), ...kids);
  }
  function code(text) {
    return text ? el('pre', { class: 'code', text }) : el('p', { class: 'none', text: 'none' });
  }

  function buildDetails(r, isSub) {
    const d = el('div', { class: 'details' });
    if (!isSub) {
      d.append(section('File info', table(['Item', 'Value'], [
        ['Title', r.title], ['Subject', r.subject], ['Author', r.author], ['Comments', r.comments],
        ['Paper', `orientation ${r.paperOrientation === 2 ? 'landscape' : r.paperOrientation === 1 ? 'portrait' : r.paperOrientation}, size ${r.paperSize}`]
      ])));
    }
    d.append(section('Database tables (as stored, not connected)',
      table(['Name', 'Location', 'Driver', 'Server / DSN', 'Database', 'User'],
        arr(r.tables).map((t) => t.error ? [t.error] : [t.name, t.location, t.dll, t.server, t.database, t.user]))));
    if (arr(r.links).length) {
      d.append(section('Table links', table(['From', 'Fields', 'To', 'Fields'],
        arr(r.links).map((l) => [l.from, arr(l.fromFields).join(', '), l.to, arr(l.toFields).join(', ')]))));
    }
    d.append(section('Record selection formula', code(r.recordSelection)));
    if (r.groupSelection) d.append(section('Group selection formula', code(r.groupSelection)));
    const forms = arr(r.formulas);
    d.append(section(`Formulas (${forms.length})`, forms.length
      ? forms.map((f) => el('div', { class: 'formula' }, el('div', { class: 'fname', text: `@${f.name}` }), code(f.text)))
      : el('p', { class: 'none', text: 'none' })));
    d.append(section('Parameters', table(['Name', 'Prompt', 'Type'], arr(r.parameters).map((p) => [p.name, p.prompt, p.type]))));
    d.append(section('Groups', table(['#', 'Field', 'Condition'], arr(r.groups).map((g, i) => [i + 1, g.field, g.condition]))));
    d.append(section('Sort fields', table(['Field', 'Direction'], arr(r.sorts).map((s) => [s.field, s.direction === 1 ? 'descending' : 'ascending']))));
    d.append(section('Sections and objects', arr(r.sections).map((sec) => {
      const objs = arr(sec.objects);
      return el('details', {},
        el('summary', { text: `${sec.area || ''} – ${sec.name} (${objs.length} objects, height ${sec.height}${sec.suppress ? ', suppressed' : ''})` }),
        table(['Kind', 'Name', 'Field / text', 'Left', 'Top', 'Width', 'Height', 'Font', 'Suppressed'],
          objs.map((o) => [o.kind, o.name, o.field || o.text || o.subreport || '', o.left, o.top, o.width, o.height, o.font || '', o.suppress ? 'yes' : ''])));
    })));
    return d;
  }

  function buildSearch() {
    // flat list of every field / text / formula, filterable
    const items = [];
    const add = (where, kind, name, value) => items.push({ where, kind, name, value: value || '' });
    const collect = (r, prefix) => {
      for (const f of arr(r.formulas)) add(prefix + 'formula', 'formula', '@' + f.name, f.text);
      if (r.recordSelection) add(prefix + 'record selection', 'selection', '', r.recordSelection);
      for (const s of arr(r.sections)) for (const o of arr(s.objects)) {
        if (o.kind === 'field' || o.kind === 'text') add(prefix + (s.area || s.name), o.kind, o.name, o.field || o.text);
      }
      for (const sr of arr(r.subreports)) collect(sr, `subreport ${sr.name}: `);
    };
    collect(rep, '');
    const tbody = el('tbody');
    const input = el('input', { type: 'search', placeholder: 'Filter fields, text and formulas…', class: 'filter' });
    const render = () => {
      const q = input.value.toLowerCase();
      tbody.replaceChildren(...items
        .filter((i) => !q || (i.name + ' ' + i.value + ' ' + i.where).toLowerCase().includes(q))
        .map((i) => el('tr', {}, el('td', { text: i.where }), el('td', { text: i.kind }), el('td', { text: i.name }), el('td', {}, el('span', { class: 'mono', text: i.value })))));
    };
    input.addEventListener('input', render);
    render();
    return el('div', { class: 'details' }, input,
      el('table', {}, el('thead', {}, el('tr', {}, ['Where', 'Kind', 'Name', 'Value'].map((h) => el('th', { text: h })))), tbody));
  }

  // ---------- preview (real data; only when the user clicks) ----------
  let previewNode = null, previewStatus = null, previewBody = null, previewBtn = null;
  function buildPreview() {
    previewStatus = el('span', { class: 'pstatus', text: 'Not run yet.' });
    previewBtn = el('button', { class: 'primary', text: 'Run preview', onclick: () => {
      previewBtn.disabled = true;
      previewStatus.textContent = 'Running the report with its database… (up to 2 minutes)';
      vscode.postMessage({ type: 'preview' });
    } });
    previewBody = el('div', { class: 'preview' });
    previewNode = el('div', {},
      el('p', { class: 'note', text: 'Preview runs the report with real data from its database (read only, through its ODBC data source), like printing it from the program. The report file is not changed. The temporary HTML is deleted when you close this tab.' }),
      el('div', { class: 'pbar' }, previewBtn, previewStatus),
      previewBody);
    return previewNode;
  }

  // ---------- edit (main report only; saved by helper\rpt-edit.ps1) ----------
  let onSaved = null;
  function buildEdit() {
    const norm = (s) => String(s ?? '').replace(/\r\n?/g, '\n');
    const fields = [];
    const count = el('span', { class: 'pstatus' });
    const errBox = el('div');
    const list = el('div');
    const save = el('button', { class: 'primary', text: 'Save to report', onclick: () => {
      save.disabled = true; undo.disabled = true;
      for (const f of fields) f.input.disabled = true;
      count.textContent = 'Saving…';
      errBox.replaceChildren();
      vscode.postMessage({ type: 'save', sha256: data.sha256,
        changes: fields.filter((f) => f.dirty()).map((f) => ({ ...f.change, old: f.old, value: f.input.value })) });
    } });
    const undo = el('button', { text: 'Undo all', onclick: () => { for (const f of fields) f.input.value = f.old; update(); } });
    let wasDirty = false;
    const update = () => {
      let n = 0;
      for (const f of fields) { const d = f.dirty(); f.row.classList.toggle('changed', d); if (d) n++; }
      save.disabled = undo.disabled = n === 0;
      count.textContent = n ? `${n} change${n === 1 ? '' : 's'} not saved` : 'No changes.';
      if (wasDirty !== n > 0) { wasDirty = n > 0; vscode.postMessage({ type: 'dirty', value: wasDirty }); }
    };
    onSaved = (m) => {
      for (const f of fields) f.input.disabled = false;
      update();
      if (m.error) errBox.replaceChildren(el('div', { class: 'error' }, el('b', { text: 'Not saved. The report was not changed.' }), el('pre', { text: m.error })));
    };
    const field = (label, value, change) => {
      const old = norm(value);
      const input = el('textarea', { class: 'mono', rows: Math.min(14, old.split('\n').length), spellcheck: 'false', oninput: update });
      input.value = old;
      const row = el('div', { class: 'editrow' }, el('label', {}, el('span', { text: label }), input));
      fields.push({ row, input, old, change, text: (label + ' ' + old).toLowerCase(), dirty: () => input.value !== old });
      return row;
    };
    const group = (title, rows) => { if (rows.length) list.append(section(title, rows)); };
    group('Record selection formula', [field('Record selection', rep.recordSelection, { type: 'selection' })]);
    group('Formulas', arr(rep.formulas).map((f) => field('@' + f.name, f.text, { type: 'formula', name: f.name })));
    const texts = [];
    arr(rep.sections).forEach((s, si) => arr(s.objects).forEach((o, oi) => {
      if (o.kind === 'text') texts.push(field(`${s.area || s.name}: ${o.name}`, o.text, { type: 'text', section: si, object: oi, name: o.name }));
    }));
    group('Text', texts);
    group('Table location', arr(rep.tables).map((t, i) => t.error ? null : field(t.name, t.location, { type: 'table', index: i, name: t.name })).filter(Boolean));
    const filter = el('input', { type: 'search', class: 'filter', placeholder: 'Filter…', oninput: () => {
      const q = filter.value.toLowerCase();
      for (const f of fields) f.row.hidden = !!q && !f.text.includes(q) && !f.dirty();
      for (const s of list.children) s.hidden = ![...s.querySelectorAll('.editrow')].some((r) => !r.hidden);
    } });
    const node = el('div', { class: 'details edit' },
      el('p', { class: 'note', text: 'Change the text, then click Save to report. Formulas are checked first, and the old file is kept as a .bak copy. A changed text keeps one font only: if one text box mixes fonts or has a field inside it, change it in the Crystal Designer. Closing this tab loses changes that are not saved.' }),
      el('div', { class: 'pbar sticky' }, save, undo, count), errBox, filter, list);
    update();
    return node;
  }

  const DROP = 'script,iframe,frame,frameset,object,embed,link,meta,base,form,input,button,textarea,select';
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m && m.type === 'saved' && onSaved) onSaved(m);
    if (!m || m.type !== 'preview' || !previewNode) return;
    previewBtn.disabled = false;
    previewBtn.textContent = 'Run again';
    if (!m.ok) {
      previewStatus.textContent = 'Preview failed.';
      previewBody.replaceChildren(el('div', { class: 'error' }, el('pre', { text: m.error })));
      return;
    }
    // Crystal's HTML: parse it (nothing runs), drop active elements and on* attributes, show the body.
    const doc = new DOMParser().parseFromString(m.html, 'text/html');
    doc.querySelectorAll(DROP).forEach((n) => n.remove());
    doc.querySelectorAll('*').forEach((n) => {
      for (const a of [...n.attributes]) if (/^on/i.test(a.name) || /^\s*javascript:/i.test(a.value)) n.removeAttribute(a.name);
    });
    previewBody.replaceChildren(...[...doc.body.childNodes].map((n) => document.importNode(n, true)));
    previewStatus.textContent = `Done in ${m.seconds} s.`;
  });

  tab('Layout', () => buildLayout(rep));
  tab('Preview', buildPreview);
  tab('Details', () => buildDetails(rep, false));
  tab('Find', buildSearch);
  if (data.canEdit) tab('Edit', buildEdit);
  for (const sr of arr(rep.subreports)) {
    tab(`Subreport: ${sr.name}`, () => sr.error
      ? el('div', { class: 'error' }, el('pre', { text: sr.error }))
      : el('div', {}, buildLayout(sr), buildDetails(sr, true)));
  }
  const saved = (vscode.getState() || {}).tab;
  show(views[saved] ? saved : 'Layout');
})();
