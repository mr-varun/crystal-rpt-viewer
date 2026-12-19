// Search page script. DOM calls only (textContent, never innerHTML).
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const app = document.getElementById('app');
  const MAX_REPORTS = 200, MAX_HITS = 8;
  let records = [], dir = '', status = '';

  function el(tag, props, ...kids) {
    const e = Object.assign(document.createElement(tag), props);
    e.append(...kids);
    return e;
  }
  const title = el('span', { className: 'path' });
  const input = el('input', { type: 'search', className: 'filter', placeholder: 'Table, field, formula or text…' });
  const kind = el('select', { title: 'Where to search' });
  for (const [v, t] of [['', 'Everything'], ['table', 'Tables'], ['field', 'Fields'], ['formula', 'Formulas'], ['selection', 'Record selection'], ['text', 'Text']]) {
    kind.append(el('option', { value: v, textContent: t }));
  }
  const info = el('p', { className: 'note' });
  const list = el('div');
  app.append(
    el('div', { className: 'top' }, el('h1', { textContent: 'Search in reports' }), title,
      el('button', { textContent: 'Read again', onclick: () => vscode.postMessage({ type: 'reload' }) })),
    el('div', { className: 'searchbar' }, input, kind), info, list);

  function render() {
    const q = input.value.trim().toLowerCase(), k = kind.value;
    const found = [];
    for (const r of records) {
      const inName = !k && r.path.slice(dir.length).toLowerCase().includes(q);
      const hits = !r.ok || (!q && !k) ? [] : r.items.filter((i) => (!k || i[0] === k) && (i[2] + '\n' + i[3]).toLowerCase().includes(q));
      if (hits.length || inName || (!r.ok && !q)) found.push({ r, hits });
    }
    found.sort((a, b) => a.r.path.localeCompare(b.r.path));
    const bad = records.filter((r) => !r.ok).length;
    info.textContent = `${status} ${found.length} of ${records.length} reports match.`
      + (bad ? ` ${bad} could not be read (clear the search box to see them).` : '')
      + (found.length > MAX_REPORTS ? ` Showing the first ${MAX_REPORTS}.` : '');
    list.replaceChildren(...found.slice(0, MAX_REPORTS).map(({ r, hits }) => {
      const name = r.path.split(/[\\/]/).pop();
      const box = el('div', { className: 'hit' },
        el('button', { className: 'rptlink', textContent: name, title: r.path, onclick: () => vscode.postMessage({ type: 'open', path: r.path }) }),
        el('span', { className: 'path', textContent: r.path.slice(dir.length + 1, -name.length).replace(/[\\/]$/, '') }));
      if (!r.ok) box.append(el('pre', { className: 'code', textContent: r.error }));
      if (hits.length) {
        box.append(el('table', {}, el('tbody', {}, ...hits.slice(0, MAX_HITS).map((i) => el('tr', {},
          el('td', { textContent: i[0] }), el('td', { textContent: i[1] }), el('td', { textContent: i[2] }),
          el('td', {}, el('span', { className: 'mono', textContent: i[3] ?? '' })))))));
        if (hits.length > MAX_HITS) box.append(el('p', { className: 'none', textContent: `and ${hits.length - MAX_HITS} more in this report` }));
      }
      return box;
    }));
  }
  let timer;
  const later = () => { clearTimeout(timer); timer = setTimeout(render, 120); };
  input.addEventListener('input', later);
  kind.addEventListener('change', render);
  window.addEventListener('message', (ev) => {
    const m = ev.data;
    if (m.type === 'start') { records = []; dir = m.dir.replace(/[\\/]+$/, ''); title.textContent = m.dir; status = 'Looking for reports…'; }
    if (m.type === 'records') { records.push(...m.records); status = `Reading reports… ${m.done} of ${m.total}.`; }
    if (m.type === 'end') status = m.total ? '' : 'No .rpt files in this folder.';
    if (m.type === 'fail') status = 'Failed: ' + m.error;
    render();
  });
  vscode.postMessage({ type: 'ready' });
  input.focus();
})();
