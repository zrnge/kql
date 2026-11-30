/* KQL Local — application glue */
(function (K) {
  'use strict';
  const UI = K.UI;
  const VERSION = '1.1.1';
  const $ = (id) => document.getElementById(id);
  const LS = {
    get(k, d) { try { const v = localStorage.getItem('kql.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('kql.' + k, JSON.stringify(v)); } catch (e) { /* storage may be unavailable */ } }
  };
  const settings = Object.assign({ maxRows: 10000, time: 'utc', combine: 'separate', infer: 'infer', names: 'friendly' }, LS.get('settings', {}));
  let externals = [];
  let tables = [];
  let result = null, activeTab = 0, view = 'table';

  // ------------------------------------------------------------------ theme
  function applyTheme(t) { if (t) document.documentElement.setAttribute('data-theme', t); else document.documentElement.removeAttribute('data-theme'); }
  applyTheme(LS.get('theme', ''));
  $('theme-btn').addEventListener('click', () => {
    const cur = document.documentElement.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = cur === 'dark' ? 'light' : 'dark';
    applyTheme(next); LS.set('theme', next);
    if (view === 'chart') showView('chart');
  });

  // ------------------------------------------------------------------ backend (worker, or main-thread fallback)
  let backend;
  function createBackend() {
    let nextId = 1;
    const pending = new Map();
    const onMsg = (m) => {
      const p = pending.get(m.id); if (!p) return;
      if (m.type === 'progress') { if (p.progress) p.progress(m.progress); return; }
      pending.delete(m.id);
      if (m.type === 'error') { const e = new Error(m.message); e.pos = m.pos; e.code = m.code; e.missing = m.missing; p.reject(e); } else p.resolve(m);
    };
    let worker = null, mode = 'worker', local = null;
    try {
      const base = new URL('.', location.href).href;
      const src = 'self.KQL_BASE=' + JSON.stringify(base) + ';self.KQL_VERSION=' + JSON.stringify(VERSION) + ';importScripts(' + JSON.stringify(base + 'js/worker.js?v=' + VERSION) + ');';
      const url = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onmessage = (ev) => onMsg(ev.data);
      worker.onerror = (e) => { e.preventDefault && e.preventDefault(); fallback('worker error: ' + (e.message || 'failed to start')); };
    } catch (e) { worker = null; }
    function fallback(why) {
      if (mode === 'local') return;
      mode = 'local';
      if (worker) { try { worker.terminate(); } catch (e) { /* ignore */ } }
      worker = null;
      local = K.makeService((m) => onMsg(m));
      console.info('KQL Local: running on the main thread (' + why + ')');
      // re-issue calls that were sent to the dead worker (snapshot first: call() adds new entries to the map)
      const retry = Array.from(pending.entries());
      pending.clear();
      for (const [, p] of retry) call(p.cmd, p.payload, p.progress).then(p.resolve, p.reject);
    }
    if (!worker) fallback('workers unavailable');
    function call(cmd, payload, progress) {
      return new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject, progress, cmd, payload });
        const msg = Object.assign({ id, cmd }, payload || {});
        if (mode === 'worker') worker.postMessage(msg); else setTimeout(() => local({ data: msg }), 0);
      });
    }
    const ready = mode === 'worker'
      ? Promise.race([call('ping'), new Promise((res) => setTimeout(() => res(null), 5000))]).then((r) => { if (!r) fallback('worker did not answer'); })
      : Promise.resolve();
    return { call, ready, get mode() { return mode; } };
  }
  backend = createBackend();

  // ------------------------------------------------------------------ network seal self-test
  const seal = { pageFetch: null, worker: null, beacon: null, violations: [] };
  document.addEventListener('securitypolicyviolation', (e) => { seal.violations.push({ uri: String(e.blockedURI || ''), dir: String(e.effectiveDirective || e.violatedDirective || '') }); });
  const violated = (host) => seal.violations.some(v => v.uri.indexOf(host) >= 0 && /connect-src/.test(v.dir));
  async function runSeal() {
    // 1) fetch() from the page must be refused
    try { await fetch('https://example.com/kql-local-seal-test?' + Date.now(), { mode: 'no-cors', cache: 'no-store' }); seal.pageFetch = false; } catch (e) { seal.pageFetch = true; }
    // 2) sendBeacon() returns true even when the policy drops it, so look for the browser's violation report instead
    try { if (navigator.sendBeacon) navigator.sendBeacon('https://example.org/kql-local-seal-beacon', 'x'); } catch (e) { /* refused synchronously */ }
    await new Promise(r => setTimeout(r, 200));
    seal.beacon = navigator.sendBeacon ? violated('example.org') : true;
    // 3) the query worker runs its own fetch test (blob workers inherit the page policy)
    try { await backend.ready; const r = await backend.call('seal'); seal.worker = backend.mode === 'worker' ? r.seal.fetchBlocked : null; } catch (e) { seal.worker = null; }
    const ok = seal.pageFetch === true && seal.beacon === true && seal.worker !== false;
    const btn = $('seal');
    btn.dataset.state = ok ? 'sealed' : 'open';
    $('seal-label').textContent = ok ? 'Network sealed' : 'Network not sealed';
    $('seal-state').textContent = ok ? 'verified' : 'see why';
    const ul = $('seal-checks'); ul.textContent = '';
    const li = (good, text) => { const l = document.createElement('li'); const b = document.createElement('span'); b.className = good ? 'check-ok' : 'check-bad'; b.textContent = good ? 'Blocked' : 'Allowed'; l.append(b, document.createTextNode(' ' + text)); ul.appendChild(l); };
    li(seal.pageFetch === true, 'a test request from the page to example.com' + (violated('example.com') ? ', refused by the security policy' : ''));
    li(seal.beacon === true, 'a beacon (navigator.sendBeacon) to example.org');
    if (seal.worker === null) li(true, 'worker test skipped: queries run on the page itself, which the page test covers');
    else li(seal.worker === true, 'a test request from the query worker');
    if (!ok) { const l = document.createElement('li'); l.textContent = 'This copy of the page is not enforcing its security policy. Do not load sensitive data here; use the official site or check how the page is served.'; ul.appendChild(l); }
  }
  runSeal();
  const sealBtn = $('seal'), sealPop = $('seal-pop');
  sealBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePop(sealBtn, sealPop); });

  // ------------------------------------------------------------------ popovers / menus
  function togglePop(btn, pop, open) {
    const show = open === undefined ? pop.hidden : open;
    document.querySelectorAll('.menu-pop').forEach(p => { if (p !== pop) p.hidden = true; });
    document.querySelectorAll('[aria-expanded="true"]').forEach(b => { if (b !== btn) b.setAttribute('aria-expanded', 'false'); });
    pop.hidden = !show; btn.setAttribute('aria-expanded', show ? 'true' : 'false');
    if (show) { const f = pop.querySelector('button'); if (f && pop.getAttribute('role') === 'menu') f.focus(); }
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.menu')) document.querySelectorAll('.menu-pop').forEach(p => { p.hidden = true; });
    if (!e.target.closest('#ctx')) $('ctx').hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { document.querySelectorAll('.menu-pop').forEach(p => { p.hidden = true; }); $('ctx').hidden = true; }
  });

  // ------------------------------------------------------------------ toast
  let toastT = 0;
  function toast(msg) {
    let t = document.querySelector('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
    t.textContent = msg; t.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => { t.hidden = true; }, 3200);
  }

  // ------------------------------------------------------------------ editor
  const DEFAULT_QUERY = '// Add logs on the left (or load the sample data), then press Shift+Enter.\n// Blank lines separate queries; the one under the cursor runs.\n\nSigninLogs\n| where ResultType != "0"\n| summarize Failures = count(), Users = dcount(UserPrincipalName) by IPAddress\n| top 10 by Failures\n';
  const editor = new UI.Editor($('editor'), {
    placeholder: 'Write a KQL query…',
    onRun: () => runQuery(),
    onChange: (v) => { clearTimeout(editor._t); editor._t = setTimeout(() => LS.set('query', v), 300); },
    getSchema: () => ({ tables })
  });
  let initial = LS.get('query', DEFAULT_QUERY);
  const hashQ = /[#&]q=([^&]+)/.exec(location.hash);
  if (hashQ) { try { initial = decodeURIComponent(escape(atob(hashQ[1].replace(/-/g, '+').replace(/_/g, '/')))); } catch (e) { /* ignore malformed link */ } }
  editor.value = initial;

  // ------------------------------------------------------------------ tables sidebar
  const expanded = new Set(LS.get('expanded', []));
  function renderTables() {
    const box = $('tables'); box.textContent = '';
    if (!tables.length && !externals.length) { const p = document.createElement('p'); p.className = 'tables-empty'; p.textContent = 'No tables yet. Add log files or load the sample data.'; box.appendChild(p); return; }
    for (const t of tables) {
      const wrap = document.createElement('div'); wrap.className = 'tbl'; wrap.setAttribute('aria-expanded', expanded.has(t.name) ? 'true' : 'false');
      const head = document.createElement('div'); head.className = 'tbl-head'; head.tabIndex = 0; head.setAttribute('role', 'button'); head.title = 'Click to show columns; double-click to query';
      head.innerHTML = '<svg class="tbl-caret" viewBox="0 0 16 16" aria-hidden="true"><path fill="currentColor" d="M6 3l5 5-5 5z"/></svg>';
      const nm = document.createElement('span'); nm.className = 'tbl-name'; nm.textContent = t.name;
      const ct = document.createElement('span'); ct.className = 'tbl-count'; ct.textContent = t.rows.toLocaleString();
      const mb = document.createElement('button'); mb.className = 'btn quiet small tbl-menu'; mb.textContent = '···'; mb.setAttribute('aria-label', 'Actions for ' + t.name);
      head.append(nm, ct, mb);
      head.addEventListener('click', (e) => { if (e.target.closest('.tbl-menu')) return; if (expanded.has(t.name)) expanded.delete(t.name); else expanded.add(t.name); LS.set('expanded', Array.from(expanded)); renderTables(); });
      head.addEventListener('dblclick', () => { insertQuery(t.name + '\n| take 100'); runQuery(); });
      head.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); head.click(); } });
      mb.addEventListener('click', (e) => { e.stopPropagation(); tableMenu(t, mb); });
      wrap.appendChild(head);
      if (expanded.has(t.name)) {
        const meta = document.createElement('div'); meta.className = 'tbl-meta';
        meta.textContent = (t.format ? t.format + (t.source ? ' from ' + t.source : '') : '') + (t.parseErrors ? ' (' + t.parseErrors + ' records could not be parsed)' : '');
        wrap.appendChild(meta);
        const ul = document.createElement('ul'); ul.className = 'cols';
        for (const c of t.columns) {
          const li = document.createElement('li'); li.title = 'Insert ' + c.name;
          const a = document.createElement('span'); a.textContent = c.name;
          const b = document.createElement('span'); b.className = 'ty'; b.textContent = c.type;
          li.append(a, b);
          li.addEventListener('click', () => editor.insert(/^[A-Za-z_]\w*$/.test(c.name) ? c.name : "['" + c.name.replace(/'/g, "\\'") + "']"));
          ul.appendChild(li);
        }
        wrap.appendChild(ul);
      }
      box.appendChild(wrap);
    }
    if (externals.length) {
      const sec = document.createElement('div'); sec.className = 'ext-files';
      const h = document.createElement('h3'); h.textContent = 'Files for externaldata'; sec.appendChild(h);
      for (const x of externals) {
        const row = document.createElement('div'); row.className = 'ext-file'; row.title = x.url || x.name;
        const n = document.createElement('span'); n.textContent = x.name;
        const rm = document.createElement('button'); rm.className = 'btn quiet small'; rm.textContent = 'Remove'; rm.setAttribute('aria-label', 'Remove ' + x.name);
        rm.addEventListener('click', async () => { externals = (await backend.call('detachExternal', { name: x.name })).externals; renderTables(); });
        row.append(n, rm); sec.appendChild(row);
      }
      box.appendChild(sec);
    }
    const total = tables.reduce((a, t) => a + t.rows, 0);
    $('side-foot').textContent = tables.length + (tables.length === 1 ? ' table, ' : ' tables, ') + total.toLocaleString() + ' rows in this tab\'s memory. Reloading the page forgets them.';
  }
  function tableMenu(t, anchor) {
    showCtx(anchor.getBoundingClientRect().left, anchor.getBoundingClientRect().bottom + 4, [
      ['Query this table', () => { insertQuery(t.name + '\n| take 100'); runQuery(); }],
      ['Show schema', () => { insertQuery(t.name + '\n| getschema'); runQuery(); }],
      ['Rename…', () => renameTable(t.name)],
      null,
      ['Export as CSV', () => exportTableFile(t.name, 'csv')],
      ['Export as JSON', () => exportTableFile(t.name, 'json')],
      null,
      ['Remove from memory', async () => { tables = (await backend.call('drop', { name: t.name })).tables; renderTables(); }]
    ]);
  }
  // Adds a query as a new block at the end of the editor (undoable with Ctrl+Z) and leaves the caret
  // at the end of it, so Shift+Enter runs it and the editor shows it.
  function insertQuery(q) {
    const v = editor.value;
    const trimmedLen = v.replace(/\s+$/, '').length;
    editor.ta.focus();
    editor.ta.setSelectionRange(trimmedLen, v.length);
    editor.insert((trimmedLen ? '\n\n' : '') + q);
    const pos = editor.value.length;
    editor.ta.setSelectionRange(pos, pos);
    editor.ta.blur(); editor.ta.focus(); // makes every browser scroll the caret into view
    editor.renderGutter();
  }
  async function exportTableFile(name, fmt) {
    try { const r = await backend.call('exportTable', { name, format: fmt }); download(r.text, name + '.' + fmt, fmt === 'json' ? 'application/json' : 'text/csv'); }
    catch (e) { showMessage('error', e.message); }
  }
  function renameTable(name) {
    const dlg = $('rename-dlg'); const inp = $('rename-input'); inp.value = name; dlg.showModal(); inp.select();
    const done = async (ok) => {
      $('rename-ok').onclick = $('rename-cancel').onclick = inp.onkeydown = null; dlg.close();
      if (!ok || inp.value === name) return;
      try { tables = (await backend.call('rename', { from: name, to: inp.value.trim() })).tables; renderTables(); toast('Renamed to ' + inp.value.trim()); } catch (e) { toast(e.message); }
    };
    $('rename-ok').onclick = () => done(true); $('rename-cancel').onclick = () => done(false);
    inp.onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } };
  }

  // ------------------------------------------------------------------ loading files
  const progressBox = $('progress'), progressText = $('progress-text'), progressFill = $('progress-fill');
  async function loadFiles(fileList) {
    const files = Array.from(fileList).filter(f => f.size > 0 || f.name);
    if (!files.length) return;
    const opts = { noInference: settings.infer === 'string', keepNames: settings.names === 'original' };
    if (settings.combine === 'combine' && files.length > 1) opts.combineAs = K.tableNameFromFile(files[0].name).replace(/_?\d+$/, '') || 'Logs';
    progressBox.hidden = false; progressText.textContent = 'Reading ' + (files.length === 1 ? files[0].name : files.length + ' files'); progressFill.parentElement.style.setProperty('--p', '0%');
    const t0 = performance.now();
    try {
      const r = await backend.call('load', { files, options: opts }, (p) => {
        progressText.textContent = (p.phase === 'extract' ? 'Extracting ' : 'Parsing ') + p.file + (p.bytes ? ' (' + (p.bytes / 1048576).toFixed(1) + ' MB)' : '');
        if (p.pct !== undefined) progressFill.parentElement.style.setProperty('--p', Math.round(p.pct * 100) + '%');
      });
      tables = r.tables;
      r.added.forEach(n => expanded.add(n));
      renderTables();
      const added = r.added.map(n => tables.find(t => t.name === n)).filter(Boolean);
      const rows = added.reduce((a, t) => a + t.rows, 0);
      toast('Added ' + added.map(t => t.name).join(', ') + ': ' + rows.toLocaleString() + ' rows in ' + Math.round(performance.now() - t0) + ' ms');
      for (const t of added) if (t.warnings && t.warnings.length) showMessage('warn', t.name + ': ' + t.warnings.join(' '));
      if (added.length && (!result || $('empty').hidden === false)) { insertQuery(added[0].name + '\n| take 100'); runQuery(); }
    } catch (e) { showMessage('error', 'Could not load ' + files.map(f => f.name).join(', ') + ': ' + e.message); }
    finally { progressBox.hidden = true; }
  }
  const fileInput = $('file-input');
  const pick = () => { fileInput.value = ''; fileInput.click(); };
  $('add-btn').addEventListener('click', pick); $('empty-add').addEventListener('click', pick);
  fileInput.addEventListener('change', () => loadFiles(fileInput.files));
  async function loadSamples() {
    try {
      const r = await backend.call('samples');
      tables = r.tables; renderTables();
      toast('Loaded synthetic sample tables: ' + r.added.join(', '));
      if (!result) runQuery();
    } catch (e) { showMessage('error', e.message); }
  }
  $('sample-btn').addEventListener('click', loadSamples); $('empty-sample').addEventListener('click', loadSamples);
  // On phones the table rail collapses to a single row (see the media queries in app.css); tapping its heading
  // expands it again. The toggle is inert on wide screens, where the rail is always open.
  const benchEl = $('bench');
  const narrow = () => window.matchMedia && window.matchMedia('(max-width: 560px)').matches;
  document.querySelector('.side-head').addEventListener('click', (e) => {
    if (!narrow() || e.target.closest('button')) return;
    benchEl.classList.toggle('side-open');
  });
  $('clear-btn').addEventListener('click', async () => {
    if (!tables.length && !externals.length) return;
    if (!confirm('Remove all tables and files from memory?')) return;
    const r = await backend.call('clear'); tables = r.tables; externals = r.externals || []; renderTables(); toast('All tables and files removed from memory');
  });
  // drag & drop anywhere
  let dragDepth = 0;
  const overlay = $('drop-overlay');
  // While files are dragged over the window the editor must not act as a text drop target
  // (it would move its caret to the mouse and could insert the file path).
  const isFileDrag = (e) => !!(e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files'));
  const endDrag = () => { dragDepth = 0; overlay.hidden = true; document.body.classList.remove('dragging-files'); };
  window.addEventListener('dragenter', (e) => { if (!isFileDrag(e)) return; e.preventDefault(); dragDepth++; overlay.hidden = false; document.body.classList.add('dragging-files'); }, true);
  window.addEventListener('dragover', (e) => { if (isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } }, true);
  window.addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) endDrag(); }, true);
  window.addEventListener('drop', (e) => { if (!isFileDrag(e)) return; e.preventDefault(); e.stopPropagation(); endDrag(); if (e.dataTransfer.files.length) loadFiles(e.dataTransfer.files); }, true);
  window.addEventListener('dragend', endDrag, true);
  // paste dialog
  $('paste-btn').addEventListener('click', () => { $('paste-dlg').showModal(); $('paste-text').focus(); });
  $('paste-cancel').addEventListener('click', () => $('paste-dlg').close());
  $('paste-ok').addEventListener('click', async () => {
    const text = $('paste-text').value; if (!text.trim()) { $('paste-dlg').close(); return; }
    const name = ($('paste-name').value || 'Pasted').replace(/[^A-Za-z0-9_]/g, '_');
    try {
      const r = await backend.call('loadText', { text, name: name + '.txt', tableName: name, format: $('paste-format').value || undefined, keepNames: settings.names === 'original' });
      tables = r.tables; r.added.forEach(n => expanded.add(n)); renderTables(); $('paste-dlg').close(); $('paste-text').value = '';
      insertQuery(r.added[0] + '\n| take 100'); runQuery();
    } catch (e) { toast(e.message); }
  });

  // ------------------------------------------------------------------ messages
  function clearMessages() { $('messages').textContent = ''; }
  function showMessage(kind, text, action) {
    const m = document.createElement('div'); m.className = 'message ' + kind; m.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    const t = document.createElement('div'); t.className = 'msg-text'; t.textContent = text; m.appendChild(t);
    if (action) { const b = document.createElement('button'); b.className = 'btn small'; b.textContent = action.label; b.addEventListener('click', action.fn); m.appendChild(b); }
    const x = document.createElement('button'); x.className = 'btn quiet small'; x.textContent = 'Dismiss'; x.addEventListener('click', () => m.remove()); m.appendChild(x);
    $('messages').appendChild(m);
  }

  // ------------------------------------------------------------------ running queries
  let running = false, lastRun = null;
  async function runQuery(explicit) {
    if (running) return;
    const { text, offset } = explicit || editor.runText();
    if (!text.trim()) { toast('Nothing to run: put the cursor inside a query'); return; }
    lastRun = { text, offset };
    running = true; $('loading').hidden = false; $('run-btn').disabled = true;
    clearMessages(); editor.setError(null);
    const t0 = performance.now();
    try {
      const r = await backend.call('query', { text, maxRows: settings.maxRows });
      result = r.result; activeTab = 0;
      pushHistory(text.trim());
      for (const w of result.warnings || []) showMessage('warn', w.msg);
      renderResult(performance.now() - t0);
    } catch (e) {
      if (e.code === 'EXTERNALDATA_MISSING') { askForExternal(e); return; }
      const pos = e.pos === null || e.pos === undefined ? null : e.pos + offset;
      let where = '';
      if (pos !== null) { const lc = K.lineCol(editor.value, pos); where = 'Line ' + lc.line + ', column ' + lc.col + ': '; editor.setError(pos); }
      showMessage('error', where + e.message, pos !== null ? { label: 'Show', fn: () => { editor.ta.setSelectionRange(pos, pos); editor.focus(); } } : null);
      $('stat').textContent = '';
    } finally { running = false; $('loading').hidden = true; $('run-btn').disabled = false; }
  }

  // ------------------------------------------------------------------ externaldata: the user supplies each file
  const extInput = $('ext-input');
  function askForExternal(e) {
    const run = lastRun;
    const missing = e.missing || [];
    const m = document.createElement('div'); m.className = 'message info'; m.setAttribute('role', 'status');
    const t = document.createElement('div'); t.className = 'msg-text'; t.textContent = e.message; m.appendChild(t);
    const box = document.createElement('div'); box.className = 'msg-actions';
    let pending = missing.length;
    const list = document.createElement('ul'); list.className = 'ext-missing';
    t.appendChild(list);
    missing.forEach((url) => {
      const name = K.externalKeys(url).name || url;
      const li = document.createElement('li');
      const code = document.createElement('code'); code.textContent = url; li.appendChild(code);
      if (/^https?:\/\//i.test(url)) {
        // a plain link: the browser opens it in a new tab when you click (navigation, not a fetch by this page)
        const a = document.createElement('a'); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; a.textContent = 'Download';
        li.append(document.createTextNode(' '), a);
      }
      list.appendChild(li);
      const b = document.createElement('button'); b.className = 'btn small primary'; b.textContent = 'Choose ' + name; b.title = url;
      b.addEventListener('click', () => {
        extInput.value = '';
        extInput.onchange = async () => {
          const f = extInput.files[0]; if (!f) return;
          try {
            const r = await backend.call('attachExternal', { url, file: f });
            externals = r.externals; renderTables();
            b.disabled = true; b.textContent = name + ': ' + f.name;
            if (--pending <= 0) { m.remove(); runQuery(run); }
          } catch (err) { toast('Could not read ' + f.name + ': ' + err.message); }
        };
        extInput.click();
      });
      box.appendChild(b);
    });
    const x = document.createElement('button'); x.className = 'btn quiet small'; x.textContent = 'Dismiss'; x.addEventListener('click', () => m.remove());
    box.appendChild(x);
    m.appendChild(box);
    $('messages').appendChild(m);
  }
  $('run-btn').addEventListener('click', () => runQuery());

  function renderResult(ms) {
    const tabs = $('tabs'); tabs.textContent = '';
    if (!result) return;
    const ts = result.tables;
    ts.forEach((t, i) => {
      const b = document.createElement('button'); b.className = 'tab'; b.setAttribute('role', 'tab');
      b.textContent = ts.length > 1 ? (t.name || 'Table ' + (i + 1)) : 'Table';
      b.setAttribute('aria-selected', i === activeTab && view === 'table' ? 'true' : 'false');
      b.addEventListener('click', () => { activeTab = i; showView('table'); renderTabsState(); });
      b.dataset.i = i; b.dataset.v = 'table';
      tabs.appendChild(b);
    });
    const cur = ts[activeTab];
    if (ts.some(t => t.render)) {
      const b = document.createElement('button'); b.className = 'tab'; b.setAttribute('role', 'tab'); b.textContent = 'Chart'; b.dataset.v = 'chart';
      b.addEventListener('click', () => { activeTab = Math.max(0, ts.findIndex(t => t.render)); showView('chart'); renderTabsState(); });
      tabs.appendChild(b);
    }
    $('export-btn').disabled = false;
    const t = cur;
    const st = $('stat'); st.textContent = '';
    const b = document.createElement('b'); b.textContent = t.totalRows.toLocaleString(); st.append(b, document.createTextNode(t.totalRows === 1 ? ' row' : ' rows'));
    if (t.totalRows > t.rows.length) st.append(document.createTextNode(' (' + t.rows.length.toLocaleString() + ' shown)'));
    st.append(document.createTextNode('   ' + (result.elapsedMs < 10 ? result.elapsedMs.toFixed(1) : Math.round(result.elapsedMs)) + ' ms'));
    const wantChart = !!(t.render && String(t.render.type).toLowerCase() !== 'table');
    showView(wantChart ? 'chart' : 'table');
    renderTabsState();
  }
  function renderTabsState() {
    document.querySelectorAll('#tabs .tab').forEach(b => {
      const sel = b.dataset.v === view && (view === 'chart' || +b.dataset.i === activeTab);
      b.setAttribute('aria-selected', sel ? 'true' : 'false');
    });
  }
  function showView(v) {
    view = v;
    $('empty').hidden = true;
    const t = result.tables[activeTab];
    const gridEl = $('grid'), chartEl = $('chart');
    if (v === 'chart' && t.render) {
      gridEl.hidden = true; chartEl.hidden = false;
      requestAnimationFrame(() => { const ok = UI.renderChart(chartEl, t, t.render); if (ok === false) { /* unsupported type: keep the note */ } });
    } else {
      chartEl.hidden = true; gridEl.hidden = false;
      grid.setData(t, { localTime: settings.time === 'local' });
    }
  }
  window.addEventListener('resize', () => { if (view === 'chart' && result) { clearTimeout(window._rt); window._rt = setTimeout(() => showView('chart'), 120); } });

  // ------------------------------------------------------------------ grid, inspector, context menu
  const grid = new UI.Grid($('grid'), {
    onSelect: (row) => { if (!$('inspector').hidden) inspect(row); },
    onOpen: (row) => inspect(row),
    onContext: (c) => cellMenu(c)
  });
  let inspected = null;
  function inspect(row) {
    const t = result.tables[activeTab];
    inspected = { row, t };
    $('inspector').hidden = false;
    const body = $('insp-body'); body.textContent = '';
    t.columns.forEach((c, i) => {
      const kv = document.createElement('div'); kv.className = 'kv';
      const k = document.createElement('div'); k.className = 'kv-k';
      const b = document.createElement('b'); b.textContent = c.name;
      const ty = document.createElement('span'); ty.className = 'ty'; ty.textContent = c.type;
      const act = document.createElement('button'); act.className = 'btn quiet small act'; act.textContent = 'Filter';
      act.title = 'Append a where clause for this value';
      act.addEventListener('click', () => addFilter(c, row[i], false));
      k.append(b, ty, act);
      const v = document.createElement('div'); v.className = 'kv-v';
      const val = row[i];
      if (val === null || val === undefined || val === '') { v.classList.add('null'); v.textContent = val === '' ? '(empty)' : '(null)'; }
      else if (c.type === 'dynamic') v.textContent = typeof val === 'string' ? val : JSON.stringify(val, null, 2);
      else v.textContent = UI.formatCell(val, c.type, { localTime: settings.time === 'local' });
      kv.append(k, v); body.appendChild(kv);
    });
  }
  $('insp-close').addEventListener('click', () => { $('inspector').hidden = true; });
  $('insp-copy').addEventListener('click', () => {
    if (!inspected) return;
    const o = {}; inspected.t.columns.forEach((c, i) => { const v = inspected.row[i]; o[c.name] = c.type === 'datetime' || c.type === 'timespan' ? UI.formatCell(v, c.type) : v; });
    copy(JSON.stringify(o, null, 2), 'Row copied as JSON');
  });
  function literal(c, v) {
    if (v === null || v === undefined) return null;
    switch (c.type) {
      case 'string': case 'guid': return JSON.stringify(v);
      case 'datetime': return 'datetime(' + K.fmtDatetime(v) + ')';
      case 'timespan': return 'time(' + K.fmtTimespan(v) + ')';
      case 'bool': return v ? 'true' : 'false';
      case 'dynamic': return JSON.stringify(typeof v === 'string' ? v : K.dynToJson(v));
      default: return K.fmtReal(v);
    }
  }
  const colRef = (name) => /^[A-Za-z_]\w*$/.test(name) ? name : "['" + name.replace(/'/g, "\\'") + "']";
  function addFilter(c, v, exclude) {
    const ref = c.type === 'dynamic' ? 'tostring(' + colRef(c.name) + ')' : colRef(c.name);
    const lit = literal(c, v);
    const clause = lit === null ? (exclude ? 'isnotnull(' + ref + ')' : 'isnull(' + ref + ')') : (c.type === 'string' && v === '' ? (exclude ? 'isnotempty(' + ref + ')' : 'isempty(' + ref + ')') : ref + (exclude ? ' != ' : ' == ') + lit);
    editor.appendPipe('where ' + clause);
    toast('Added: where ' + clause + '. Press Shift+Enter to run it.');
  }
  function cellMenu(c) {
    const items = [
      ['Copy value', () => copy(UI.formatCell(c.value, c.column.type, { localTime: settings.time === 'local' }), 'Value copied')],
      ['Copy row as JSON', () => { const t = result.tables[activeTab]; const o = {}; t.columns.forEach((cc, i) => { o[cc.name] = cc.type === 'datetime' || cc.type === 'timespan' ? UI.formatCell(c.row[i], cc.type) : c.row[i]; }); copy(JSON.stringify(o, null, 2), 'Row copied as JSON'); }],
      ['Show row details', () => inspect(c.row)],
      null,
      ['Filter to this value', () => addFilter(c.column, c.value, false)],
      ['Exclude this value', () => addFilter(c.column, c.value, true)],
      ['Count by this column', () => editor.appendPipe('summarize count() by ' + colRef(c.column.name) + '\n| sort by count_ desc')]
    ];
    if (c.column.type === 'dynamic') items.push(['Unpack this column into columns', () => editor.appendPipe('evaluate bag_unpack(' + colRef(c.column.name) + ')')]);
    showCtx(c.x, c.y, items);
  }
  function showCtx(x, y, items) {
    const ctx = $('ctx'); ctx.textContent = '';
    for (const it of items) {
      if (!it) { ctx.appendChild(document.createElement('hr')); continue; }
      const li = document.createElement('li'); const b = document.createElement('button'); b.setAttribute('role', 'menuitem'); b.textContent = it[0];
      b.addEventListener('click', (e) => { e.stopPropagation(); ctx.hidden = true; it[1](); });
      li.appendChild(b); ctx.appendChild(li);
    }
    ctx.hidden = false;
    const w = ctx.offsetWidth, h = ctx.offsetHeight;
    ctx.style.left = Math.min(x, window.innerWidth - w - 8) + 'px';
    ctx.style.top = Math.min(y, window.innerHeight - h - 8) + 'px';
    const f = ctx.querySelector('button'); if (f) f.focus();
  }
  function copy(text, msg) {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(() => toast(msg || 'Copied'), () => toast('Copy failed: the browser blocked clipboard access'));
    else toast('Clipboard is not available in this browser');
  }
  function download(text, name, mime) {
    const url = URL.createObjectURL(new Blob([text], { type: (mime || 'text/plain') + ';charset=utf-8' }));
    const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  // ------------------------------------------------------------------ export
  const exportBtn = $('export-btn'), exportPop = $('export-pop');
  exportBtn.addEventListener('click', (e) => { e.stopPropagation(); togglePop(exportBtn, exportPop); });
  exportPop.addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    exportPop.hidden = true;
    const fmt = b.dataset.fmt;
    const t = result && result.tables[activeTab]; if (!t) return;
    if (fmt === 'clip') {
      const lines = [t.columns.map(c => c.name).join('\t')].concat(t.rows.map(r => r.map((v, i) => UI.formatCell(v, t.columns[i].type).replace(/[\t\r\n]/g, ' ')).join('\t')));
      copy(lines.join('\n'), t.rows.length.toLocaleString() + ' rows copied'); return;
    }
    try {
      const r = await backend.call('export', { table: activeTab, format: fmt });
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
      download(r.text, 'kql-result-' + stamp + '.' + (fmt === 'ndjson' ? 'jsonl' : fmt), fmt.indexOf('json') >= 0 ? 'application/json' : 'text/csv');
    } catch (err) { showMessage('error', err.message); }
  });

  // ------------------------------------------------------------------ examples & history
  function buildExamples() {
    const pop = $('examples-pop'); pop.textContent = '';
    let group = null;
    for (const ex of K.EXAMPLES) {
      if (ex.group !== group) { group = ex.group; const h = document.createElement('h3'); h.textContent = group; pop.appendChild(h); }
      const b = document.createElement('button'); b.setAttribute('role', 'menuitem'); b.textContent = ex.title;
      b.addEventListener('click', async () => {
        pop.hidden = true;
        if (!tables.some(t => ['SigninLogs', 'SecurityEvent', 'DeviceProcessEvents', 'Syslog', 'CommonSecurityLog', 'StormEvents'].includes(t.name))) await loadSamples();
        insertQuery(ex.query); runQuery();
      });
      pop.appendChild(b);
    }
  }
  buildExamples();
  $('examples-btn').addEventListener('click', (e) => { e.stopPropagation(); togglePop($('examples-btn'), $('examples-pop')); });
  function pushHistory(q) {
    let h = LS.get('history', []);
    h = [q].concat(h.filter(x => x !== q)).slice(0, 30);
    LS.set('history', h);
  }
  $('history-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = $('history-pop'); pop.textContent = '';
    const h = LS.get('history', []);
    if (!h.length) { const p = document.createElement('h3'); p.textContent = 'Queries you run appear here (stored in this browser only).'; pop.appendChild(p); }
    for (const q of h) { const b = document.createElement('button'); b.setAttribute('role', 'menuitem'); b.textContent = q.replace(/\s+/g, ' ').slice(0, 110); b.title = q; b.addEventListener('click', () => { pop.hidden = true; insertQuery(q); }); pop.appendChild(b); }
    if (h.length) { const b = document.createElement('button'); b.textContent = 'Clear history'; b.addEventListener('click', () => { LS.set('history', []); pop.hidden = true; toast('History cleared'); }); pop.appendChild(b); }
    togglePop($('history-btn'), pop);
  });

  // ------------------------------------------------------------------ format & share
  $('format-btn').addEventListener('click', () => {
    const { text, offset } = editor.runText();
    let toks;
    try { toks = K.tokenize(text); } catch (e) { toast('Fix the syntax error first: ' + e.message); return; }
    // put every top-level pipe on its own line (comments and strings are preserved verbatim)
    let out = '', last = 0, depth = 0;
    for (const t of toks) {
      if (t.t !== 'op') continue;
      if (t.v === '(' || t.v === '[' || t.v === '{') depth++;
      else if (t.v === ')' || t.v === ']' || t.v === '}') depth--;
      else if (t.v === '|' && depth === 0) {
        out += text.slice(last, t.s).replace(/[ \t]*\n?[ \t]*$/, '') + '\n| ';
        last = t.e;
        while (text[last] === ' ' || text[last] === '\t') last++;
      }
    }
    out += text.slice(last);
    editor.ta.setSelectionRange(offset, offset + text.length);
    editor.insert(out);
  });
  $('share-btn').addEventListener('click', () => {
    const { text } = editor.runText();
    const enc = btoa(unescape(encodeURIComponent(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const url = location.href.split('#')[0] + '#q=' + enc;
    copy(url, 'Link copied. It contains only the query text, never your data.');
  });

  // ------------------------------------------------------------------ settings
  $('settings-btn').addEventListener('click', () => {
    $('set-maxrows').value = String(settings.maxRows); $('set-time').value = settings.time; $('set-combine').value = settings.combine; $('set-infer').value = settings.infer; $('set-names').value = settings.names;
    $('settings-dlg').showModal();
  });
  $('settings-ok').addEventListener('click', () => {
    settings.maxRows = +$('set-maxrows').value; settings.time = $('set-time').value; settings.combine = $('set-combine').value; settings.infer = $('set-infer').value; settings.names = $('set-names').value;
    LS.set('settings', settings); $('settings-dlg').close();
    if (result && view === 'table') showView('table');
  });

  // ------------------------------------------------------------------ reference
  const NOT_SUPPORTED = ['cluster() / database()', 'find', 'reduce', 'make-graph / graph-match', 'evaluate autocluster, basket, diffpatterns, python, r, sql_request, http_request', 'materialized views and management (.show, .create) commands'];
  function buildReference(filter) {
    const box = $('ref-content'); box.textContent = '';
    const f = (filter || '').toLowerCase();
    const group = (title, items, note) => {
      const list = items.filter(x => !f || x.toLowerCase().indexOf(f) >= 0).sort();
      if (!list.length) return;
      const g = document.createElement('div'); g.className = 'ref-group';
      const h = document.createElement('h3'); h.textContent = title + ' (' + list.length + ')'; g.appendChild(h);
      if (note) { const p = document.createElement('p'); p.className = 'ref-note'; p.textContent = note; g.appendChild(p); }
      const ul = document.createElement('ul'); ul.className = 'ref-list';
      for (const x of list) { const li = document.createElement('li'); const b = document.createElement('button'); b.textContent = x; b.addEventListener('click', () => { $('ref-dlg').close(); editor.insert(x); }); li.appendChild(b); ul.appendChild(li); }
      g.appendChild(ul); box.appendChild(g);
    };
    group('Tabular operators', K.KNOWN_OPS.concat(['datatable', 'range', 'print', 'let', 'union', 'search', 'materialize', 'toscalar', 'view', 'as']));
    group('Aggregation functions', Object.keys(K.AGG));
    group('Window functions', ['row_number', 'prev', 'next', 'row_cumsum', 'row_rank_dense', 'row_rank_min', 'row_window_session']);
    group('Scalar functions', Object.keys(K.FN).concat(Object.keys(K.SPECIAL).filter(x => !['row_number', 'prev', 'next', 'row_cumsum', 'row_rank_dense', 'row_rank_min', 'row_window_session', 'typeof', 'getschema', 'materialize', 'table'].includes(x))));
    group('evaluate plugins', ['bag_unpack', 'pivot', 'narrow', 'ipv4_lookup', 'ipv6_lookup']);
    group('render chart types', ['timechart', 'linechart', 'areachart', 'stackedareachart', 'columnchart', 'barchart', 'piechart', 'scatterchart', 'anomalychart', 'card', 'table']);
    const ns = document.createElement('div'); ns.className = 'ref-group';
    const h = document.createElement('h3'); h.textContent = 'Not available in KQL Local'; ns.appendChild(h);
    const p = document.createElement('p'); p.className = 'ref-note'; p.textContent = NOT_SUPPORTED.join('; ') + '. externaldata works, but reads a file you choose instead of downloading the URL. Approximations: dcount, hll and percentiles are exact here (ADX estimates them); series_decompose_anomalies uses a simpler model; hash() values differ from ADX.'; ns.appendChild(p);
    if (!f) box.appendChild(ns);
  }
  $('ref-btn').addEventListener('click', () => { buildReference(''); $('ref-search').value = ''; $('ref-dlg').showModal(); $('ref-search').focus(); });
  $('ref-close').addEventListener('click', () => $('ref-dlg').close());
  $('ref-search').addEventListener('input', (e) => buildReference(e.target.value));

  // ------------------------------------------------------------------ splitter
  const work = $('work'), splitter = $('splitter');
  const setEditorH = (px) => { const h = Math.max(120, Math.min(px, work.clientHeight - 160)); work.style.setProperty('--editor-h', h + 'px'); LS.set('editorH', h); };
  const savedH = LS.get('editorH', null); if (savedH) work.style.setProperty('--editor-h', savedH + 'px');
  splitter.addEventListener('pointerdown', (e) => {
    e.preventDefault(); splitter.classList.add('dragging'); splitter.setPointerCapture(e.pointerId);
    const top = work.getBoundingClientRect().top;
    const move = (ev) => setEditorH(ev.clientY - top);
    const up = () => { splitter.classList.remove('dragging'); splitter.removeEventListener('pointermove', move); splitter.removeEventListener('pointerup', up); if (view === 'chart' && result) showView('chart'); };
    splitter.addEventListener('pointermove', move); splitter.addEventListener('pointerup', up);
  });
  splitter.addEventListener('keydown', (e) => {
    const cur = $('editor').parentElement.getBoundingClientRect().height;
    if (e.key === 'ArrowUp') { e.preventDefault(); setEditorH(cur - 24); } else if (e.key === 'ArrowDown') { e.preventDefault(); setEditorH(cur + 24); }
  });

  // ------------------------------------------------------------------ boot
  backend.ready.then(() => backend.call('tables')).then((r) => { tables = r.tables; renderTables(); }).catch(() => { /* ignore */ });
  window.KQLApp = { runQuery, loadFiles, backend, editor, get result() { return result; } };
})(globalThis.KQL = globalThis.KQL || {});
