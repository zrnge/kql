/* KQL Local — query editor: textarea + highlighted overlay, gutter, autocomplete */
(function (K) {
  'use strict';
  const UI = K.UI = K.UI || {};
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const KEYWORDS = new Set(['by', 'on', 'with', 'kind', 'asc', 'desc', 'nulls', 'first', 'last', 'and', 'or', 'in', 'between', 'has', 'has_cs', 'contains', 'contains_cs',
    'startswith', 'startswith_cs', 'endswith', 'endswith_cs', 'hasprefix', 'hasprefix_cs', 'hassuffix', 'hassuffix_cs', 'has_any', 'has_all', 'matches', 'regex',
    'from', 'to', 'step', 'of', 'typeof', 'true', 'false', 'default', 'limit', 'hint', 'withsource', 'bagexpansion', 'with_itemindex', 'flags', 'output', 'declare',
    'view', 'others', 'isfuzzy', 'with_match_id', 'let', 'set', 'query_parameters']);
  const SOURCES = new Set(['let', 'print', 'datatable', 'range', 'union', 'search', 'set', 'declare', 'evaluate', 'externaldata']);
  const TYPES = new Set(['string', 'long', 'int', 'real', 'double', 'bool', 'boolean', 'datetime', 'timespan', 'dynamic', 'guid', 'decimal', 'date', 'time']);
  const UNITS = 'd|h|m|s|ms|microseconds?|ticks?|days?|hours?|minutes?|seconds?|milliseconds?|min|sec';
  const RX = new RegExp([
    '(//[^\\n]*)',                                                             // 1 comment
    '(```[\\s\\S]*?(?:```|$)|[hH]?@"(?:[^"]|"")*"?|[hH]?@\'(?:[^\']|\'\')*\'?|[hH]?"(?:[^"\\\\\\n]|\\\\.)*"?|[hH]?\'(?:[^\'\\\\\\n]|\\\\.)*\'?)', // 2 string
    '(\\b\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?(?:' + UNITS + ')?\\b|\\b0x[0-9a-fA-F]+\\b)', // 3 number
    '(\\$?[A-Za-z_][A-Za-z0-9_]*(?:-(?:away|keep|rename|reorder|expand|apply|where|kv|series|nested|hitters|distinct))?)', // 4 identifier
    '(\\|)',                                                                    // 5 pipe
    '(\\s+)',                                                                   // 6 whitespace
    '([\\s\\S])'                                                                // 7 other
  ].join('|'), 'g');

  UI.highlight = function (text, errPos) {
    let out = '';
    let prevSig = '';      // previous significant token text
    let prevSigKind = '';
    let m;
    RX.lastIndex = 0;
    let errDone = errPos === null || errPos === undefined;
    const wrap = (cls, s, start) => {
      let c = cls;
      if (!errDone && errPos >= start && errPos < start + s.length) { c = (c ? c + ' ' : '') + 'hl-err'; errDone = true; }
      return c ? '<span class="' + c + '">' + esc(s) + '</span>' : esc(s);
    };
    while ((m = RX.exec(text))) {
      const s = m[0], start = m.index;
      if (m[1]) { out += wrap('hl-cmt', s, start); continue; }
      if (m[2]) { out += wrap('hl-str', s, start); prevSig = '"'; prevSigKind = 'str'; continue; }
      if (m[3]) { out += wrap('hl-num', s, start); prevSig = s; prevSigKind = 'num'; continue; }
      if (m[4]) {
        let cls = '';
        const nextCh = text.slice(RX.lastIndex).match(/^\s*(\S)/);
        const next = nextCh ? nextCh[1] : '';
        if (prevSig === '|' || ((prevSig === '' || prevSig === ';') && SOURCES.has(s))) cls = 'hl-op';
        else if (prevSig === ':' && TYPES.has(s)) cls = 'hl-type';
        else if (next === '(' && (K.FN[s] || K.AGG[s] || K.SPECIAL[s] || TYPES.has(s))) cls = TYPES.has(s) ? 'hl-type' : 'hl-fn';
        else if (next === '(' && /^(typeof|datatable|range|materialize|toscalar|view|table|pack_all)$/.test(s)) cls = 'hl-fn';
        else if (KEYWORDS.has(s)) cls = 'hl-kw';
        else if (next === '(' ) cls = 'hl-fn';
        out += wrap(cls, s, start);
        prevSig = s; prevSigKind = 'id';
        continue;
      }
      if (m[5]) { out += wrap('hl-pipe', s, start); prevSig = '|'; prevSigKind = 'op'; continue; }
      if (m[6]) {
        if (!errDone && errPos >= start && errPos < start + s.length) { out += esc(s.slice(0, errPos - start)) + '<span class="hl-err"> </span>' + esc(s.slice(errPos - start + 1)); errDone = true; }
        else out += esc(s);
        continue;
      }
      out += wrap('', s, start);
      if (s === ';') prevSig = ';'; else if (!/\s/.test(s)) { prevSig = s; prevSigKind = 'op'; }
    }
    if (!errDone) out += '<span class="hl-err"> </span>';
    return out + '\n';
  };

  // ------------------------------------------------------------------ query blocks (ADX: blank lines separate queries)
  UI.blockAt = function (text, caret) {
    const lines = text.split('\n');
    const starts = []; let o = 0;
    for (const l of lines) { starts.push(o); o += l.length + 1; }
    let li = 0; for (let i = 0; i < lines.length; i++) if (starts[i] <= caret) li = i;
    const blank = (i) => lines[i].trim() === '';
    if (blank(li)) { let j = li; while (j > 0 && blank(j)) j--; if (blank(j)) { j = li; while (j < lines.length - 1 && blank(j)) j++; } li = j; }
    let a = li, b = li;
    while (a > 0 && !blank(a - 1)) a--;
    while (b < lines.length - 1 && !blank(b + 1)) b++;
    const start = starts[a], end = starts[b] + lines[b].length;
    return { start, end, firstLine: a, lastLine: b, text: text.slice(start, end) };
  };

  // ------------------------------------------------------------------ editor component
  class Editor {
    constructor(root, opts) {
      this.opts = opts || {};
      this.root = root;
      root.classList.add('code');
      this.gutter = document.createElement('div'); this.gutter.className = 'gutter'; this.gutter.setAttribute('aria-hidden', 'true');
      this.pre = document.createElement('pre'); this.pre.setAttribute('aria-hidden', 'true');
      this.code = document.createElement('code'); this.pre.appendChild(this.code);
      this.ta = document.createElement('textarea');
      this.ta.spellcheck = false; this.ta.setAttribute('autocapitalize', 'off'); this.ta.setAttribute('autocomplete', 'off'); this.ta.setAttribute('autocorrect', 'off');
      this.ta.setAttribute('wrap', 'off'); // never soft-wrap: the highlight layer below does not wrap either
      this.ta.setAttribute('aria-label', 'KQL query'); this.ta.placeholder = opts.placeholder || '';
      this.ac = document.createElement('ul'); this.ac.className = 'ac'; this.ac.hidden = true; this.ac.setAttribute('role', 'listbox');
      root.append(this.gutter, this.pre, this.ta, this.ac);
      this.errPos = null; this.items = []; this.sel = 0;
      this.ta.addEventListener('input', () => { this.errPos = null; this.render(); this.save(); this.maybeComplete(false); });
      this.ta.addEventListener('scroll', () => this.syncScroll());
      this.ta.addEventListener('keydown', (e) => this.onKey(e));
      this.ta.addEventListener('click', () => { this.hideAc(); this.renderGutter(); });
      this.ta.addEventListener('keyup', (e) => { if (/Arrow|Home|End|Page/.test(e.key)) this.renderGutter(); });
      this.ta.addEventListener('blur', () => setTimeout(() => this.hideAc(), 150));
      this.ac.addEventListener('mousedown', (e) => { const li = e.target.closest('li'); if (li) { e.preventDefault(); this.sel = +li.dataset.i; this.accept(); } });
      this.render();
      // web fonts change glyph widths once loaded: re-measure the caret helper and redraw
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { this.charWidth = 0; this.render(); });
    }
    get value() { return this.ta.value; }
    set value(v) { this.ta.value = v; this.errPos = null; this.render(); this.save(); }
    save() { if (this.opts.onChange) this.opts.onChange(this.ta.value); }
    focus() { this.ta.focus(); }
    setError(pos) { this.errPos = pos; this.render(); }
    render() { this.code.innerHTML = UI.highlight(this.ta.value, this.errPos); this.renderGutter(); this.syncScroll(); }
    renderGutter() {
      const v = this.ta.value;
      const n = v.split('\n').length;
      const blk = UI.blockAt(v, this.ta.selectionStart);
      let errLine = -1;
      if (this.errPos !== null) errLine = v.slice(0, this.errPos).split('\n').length - 1;
      let html = '';
      for (let i = 0; i < n; i++) html += '<div class="' + (i === errLine ? 'err' : (i >= blk.firstLine && i <= blk.lastLine ? 'cur' : '')) + '">' + (i + 1) + '</div>';
      this.gutter.innerHTML = '<div class="gutter-inner">' + html + '</div>';
      this.gutterInner = this.gutter.firstChild;
      this.syncScroll();
    }
    syncScroll() {
      // The highlight layer never scrolls by itself (no scrollbars of its own): it is moved by exactly the
      // textarea's scroll offset, so the caret and the coloured text cannot drift apart.
      const x = this.ta.scrollLeft, y = this.ta.scrollTop;
      this.code.style.transform = 'translate(' + (-x) + 'px,' + (-y) + 'px)';
      if (this.gutterInner) this.gutterInner.style.transform = 'translateY(' + (-y) + 'px)';
      if (!this.ac.hidden) this.positionAc();
    }
    runText() {
      const ta = this.ta;
      if (ta.selectionEnd > ta.selectionStart) return { text: ta.value.slice(ta.selectionStart, ta.selectionEnd), offset: ta.selectionStart };
      const b = UI.blockAt(ta.value, ta.selectionStart);
      return { text: b.text, offset: b.start };
    }
    insert(text, selectFrom, selectTo) {
      const ta = this.ta;
      ta.focus();
      let ok = false;
      try { ok = document.execCommand('insertText', false, text); } catch (e) { ok = false; }
      if (!ok) { const s = ta.selectionStart; ta.setRangeText(text, s, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
      if (selectFrom !== undefined) ta.setSelectionRange(selectFrom, selectTo === undefined ? selectFrom : selectTo);
    }
    // append "| where ..." to the end of the block at the caret
    appendPipe(line) {
      const ta = this.ta;
      const b = UI.blockAt(ta.value, ta.selectionStart);
      ta.setSelectionRange(b.end, b.end);
      this.insert('\n| ' + line);
    }
    onKey(e) {
      const ta = this.ta;
      const acOpen = !this.ac.hidden;
      if ((e.key === 'Enter' && (e.ctrlKey || e.metaKey || e.shiftKey))) { e.preventDefault(); this.hideAc(); if (this.opts.onRun) this.opts.onRun(); return; }
      if (acOpen) {
        if (e.key === 'ArrowDown') { e.preventDefault(); this.sel = (this.sel + 1) % this.items.length; this.drawAc(); return; }
        if (e.key === 'ArrowUp') { e.preventDefault(); this.sel = (this.sel - 1 + this.items.length) % this.items.length; this.drawAc(); return; }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); this.accept(); return; }
        if (e.key === 'Escape') { e.preventDefault(); this.hideAc(); return; }
      }
      if (e.key === ' ' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.maybeComplete(true); return; }
      if (e.key === 'Tab') {
        e.preventDefault();
        const s = ta.selectionStart, en = ta.selectionEnd, v = ta.value;
        if (s !== en && v.slice(s, en).indexOf('\n') >= 0 || e.shiftKey) {
          const ls = v.lastIndexOf('\n', s - 1) + 1;
          const block = v.slice(ls, en);
          const changed = e.shiftKey ? block.replace(/^( {1,4}|\t)/gm, '') : block.replace(/^/gm, '    ');
          ta.setSelectionRange(ls, en); this.insert(changed, ls, ls + changed.length);
        } else this.insert('    ');
        return;
      }
      if (e.key === 'Enter' && !e.altKey) {
        e.preventDefault();
        const v = ta.value, s = ta.selectionStart;
        const ls = v.lastIndexOf('\n', s - 1) + 1;
        const indent = /^[ \t]*/.exec(v.slice(ls, s))[0];
        this.insert('\n' + indent);
        return;
      }
      if (e.key === '/' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        const v = ta.value, s = ta.selectionStart, en = ta.selectionEnd;
        const ls = v.lastIndexOf('\n', s - 1) + 1;
        let le = v.indexOf('\n', en); if (le < 0) le = v.length;
        const block = v.slice(ls, le);
        const lines = block.split('\n');
        const all = lines.every(l => /^\s*\/\//.test(l) || !l.trim());
        const changed = lines.map(l => all ? l.replace(/^(\s*)\/\/ ?/, '$1') : (l.trim() ? '// ' + l : l)).join('\n');
        ta.setSelectionRange(ls, le); this.insert(changed, ls, ls + changed.length);
        return;
      }
      if (e.key === 'Escape') this.hideAc();
    }

    // ---------------------------------------------------------------- autocomplete
    context() {
      const ta = this.ta, v = ta.value, caret = ta.selectionStart;
      const before = v.slice(0, caret);
      const wm = /[$A-Za-z_][\w-]*$/.exec(before);
      const prefix = wm ? wm[0] : '';
      const start = caret - prefix.length;
      const pre = before.slice(0, start);
      // inside string or comment?
      const lineStart = pre.lastIndexOf('\n') + 1;
      const line = pre.slice(lineStart);
      if (/\/\//.test(line.replace(/"[^"]*"|'[^']*'/g, ''))) return null;
      if ((line.replace(/\\./g, '').match(/"/g) || []).length % 2 || (line.replace(/\\./g, '').match(/'/g) || []).length % 2) return null;
      const prevCh = (/(\S)\s*$/.exec(pre) || [])[1] || '';
      if (prevCh === '.') return null;
      return { prefix, start, caret, afterPipe: prevCh === '|', statementStart: prevCh === '' || prevCh === ';', text: v };
    }
    maybeComplete(force) {
      const c = this.context();
      if (!c || (!force && !c.prefix && !c.afterPipe)) { this.hideAc(); return; }
      if (!force && c.prefix.length < 1 && !c.afterPipe) { this.hideAc(); return; }
      const items = this.candidates(c);
      if (!items.length || (items.length === 1 && items[0].label === c.prefix)) { this.hideAc(); return; }
      this.items = items.slice(0, 60); this.sel = 0; this.ctx = c;
      this.drawAc(); this.ac.hidden = false; this.positionAc();
    }
    candidates(c) {
      const p = c.prefix.toLowerCase();
      const out = [];
      const add = (label, kind, insert, doc) => out.push({ label, kind, insert: insert || label, doc });
      const schema = this.opts.getSchema ? this.opts.getSchema() : { tables: [] };
      if (c.afterPipe) {
        for (const op of K.KNOWN_OPS) add(op, 'operator', op + ' ', OP_DOCS[op]);
      } else {
        const stmt = currentStatement(c.text, c.start);
        const cols = new Map();
        const tablesHere = schema.tables.filter(t => new RegExp('(^|[^\\w])' + t.name.replace(/[^\w]/g, '') + '([^\\w]|$)').test(stmt));
        for (const t of (tablesHere.length ? tablesHere : schema.tables)) for (const col of t.columns) if (!cols.has(col.name)) cols.set(col.name, col.type);
        // names introduced by extend/project/summarize assignments
        const re = /(?:^|[,(|\s])([A-Za-z_]\w*)\s*=(?![=~])/g; let m;
        while ((m = re.exec(stmt))) if (!cols.has(m[1])) cols.set(m[1], 'column');
        const lets = new Set(); const lr = /\blet\s+([A-Za-z_]\w*)/g; while ((m = lr.exec(c.text))) lets.add(m[1]);
        for (const [n, ty] of cols) add(/^[A-Za-z_]\w*$/.test(n) ? n : "['" + n.replace(/'/g, "\\'") + "']", ty, null, null);
        for (const n of lets) add(n, 'let');
        if (c.statementStart || tablesHere.length === 0) for (const t of schema.tables) add(t.name, 'table', null, t.rows + ' rows');
        else for (const t of schema.tables) add(t.name, 'table', null, t.rows + ' rows');
        for (const k of Object.keys(K.AGG)) add(k, 'aggregation', k + '()', 'aggregation');
        for (const k of Object.keys(K.FN)) add(k, 'function', k + '()', null);
        for (const k of Object.keys(K.SPECIAL)) add(k, 'function', k + '()', null);
        for (const k of ['by', 'on', 'with', 'kind=', 'asc', 'desc', 'and', 'or', 'in', 'between', 'has', 'contains', 'startswith', 'endswith', 'has_any', 'has_all', 'matches regex', 'typeof', 'true', 'false', 'datetime', 'timespan', 'dynamic', 'let', 'print', 'datatable', 'range', 'union', 'search'])
          add(k, 'keyword', k === 'datetime' || k === 'timespan' || k === 'dynamic' || k === 'typeof' ? k + '()' : null);
      }
      const seen = new Set();
      const scored = [];
      const kindRank = { operator: 0, let: 1, table: 3, aggregation: 4, function: 5, keyword: 6 };
      for (const it of out) {
        if (seen.has(it.label)) continue;
        const l = it.label.toLowerCase();
        let s;
        if (!p) s = 0; else if (l.startsWith(p)) s = 0; else if (l.indexOf(p) >= 0) s = 1; else continue;
        seen.add(it.label);
        const kr = kindRank[it.kind] !== undefined ? kindRank[it.kind] : 2;
        scored.push({ it, s: s * 10 + kr, l });
      }
      scored.sort((a, b) => a.s - b.s || a.l.length - b.l.length || (a.l < b.l ? -1 : 1));
      return scored.map(x => x.it);
    }
    drawAc() {
      this.ac.innerHTML = '';
      this.items.forEach((it, i) => {
        const li = document.createElement('li');
        li.dataset.i = i; li.setAttribute('role', 'option'); li.setAttribute('aria-selected', i === this.sel ? 'true' : 'false');
        const a = document.createElement('span'); a.textContent = it.label;
        const b = document.createElement('span'); b.className = 'k'; b.textContent = it.kind;
        li.append(a, b); this.ac.appendChild(li);
      });
      const cur = this.items[this.sel];
      if (cur && cur.doc) { const d = document.createElement('li'); d.className = 'ac-doc'; d.textContent = cur.doc; this.ac.appendChild(d); }
      const selEl = this.ac.children[this.sel]; if (selEl && selEl.scrollIntoView) selEl.scrollIntoView({ block: 'nearest' });
    }
    positionAc() {
      const c = this.ctx; if (!c) return;
      const before = this.ta.value.slice(0, c.start);
      const line = before.split('\n').length - 1;
      const col = c.start - (before.lastIndexOf('\n') + 1);
      const cw = this.charWidth || (this.charWidth = measureChar(this.ta));
      let x = 52 + col * cw - this.ta.scrollLeft;
      let y = 12 + (line + 1) * 21 - this.ta.scrollTop + 2;
      const maxX = this.root.clientWidth - 250;
      if (x > maxX) x = Math.max(0, maxX);
      if (y + 200 > this.root.clientHeight && y > 220) y = y - 21 - Math.min(262, this.ac.offsetHeight || 200) - 4;
      this.ac.style.left = x + 'px'; this.ac.style.top = y + 'px';
    }
    accept() {
      const it = this.items[this.sel]; if (!it) return;
      const c = this.ctx;
      this.hideAc();
      this.ta.setSelectionRange(c.start, this.ta.selectionStart);
      const ins = it.insert;
      const parenIdx = ins.endsWith('()') ? ins.length - 1 : -1;
      this.insert(ins);
      if (parenIdx >= 0) { const pos = c.start + parenIdx; this.ta.setSelectionRange(pos, pos); }
    }
    hideAc() { this.ac.hidden = true; }
  }
  function measureChar(ta) {
    const s = document.createElement('span');
    s.textContent = 'MMMMMMMMMM';
    s.style.font = getComputedStyle(ta).font; s.style.position = 'absolute'; s.style.visibility = 'hidden'; s.style.whiteSpace = 'pre';
    document.body.appendChild(s); const w = s.getBoundingClientRect().width / 10; s.remove();
    return w || 8;
  }
  function currentStatement(text, pos) {
    // statement = text between the previous ';' and the next ';' (rough; ignores strings)
    const a = text.lastIndexOf(';', pos - 1) + 1;
    let b = text.indexOf(';', pos); if (b < 0) b = text.length;
    const blk = UI.blockAt(text, pos);
    return text.slice(Math.max(a, blk.start), Math.min(b, blk.end));
  }
  UI.Editor = Editor;

  const OP_DOCS = {
    where: 'Filter rows by a predicate', extend: 'Add calculated columns', project: 'Select, rename and compute columns', 'project-away': 'Remove columns (wildcards allowed)',
    'project-keep': 'Keep only matching columns', 'project-rename': 'Rename columns', 'project-reorder': 'Reorder columns', summarize: 'Aggregate rows into groups',
    count: 'Count rows', take: 'Return up to N rows', limit: 'Return up to N rows', top: 'First N rows sorted by an expression', sort: 'Sort rows (default: descending)',
    order: 'Sort rows (default: descending)', distinct: 'Unique combinations of columns', join: 'Merge rows of two tables on matching keys', lookup: 'Extend with columns from a dimension table',
    union: 'Combine rows of several tables', 'mv-expand': 'Expand arrays or bags into rows', 'mv-apply': 'Run a subquery over each expanded array', parse: 'Extract columns from text by pattern',
    'parse-where': 'parse, dropping rows that do not match', 'parse-kv': 'Extract key=value pairs into columns', 'make-series': 'Build time series arrays', render: 'Chart the result',
    getschema: 'Show the column names and types', serialize: 'Mark the row order (for window functions)', sample: 'Random sample of N rows', 'sample-distinct': 'Random sample of distinct values',
    as: 'Name the result for later reference', invoke: 'Call a tabular function with this input', evaluate: 'Run a plugin: bag_unpack, pivot, narrow, ipv4_lookup', search: 'Search all columns for a term',
    'top-nested': 'Hierarchical top-N', 'top-hitters': 'Most frequent values', facet: 'Count values of several columns', fork: 'Run several subqueries on the input',
    partition: 'Run a subquery per partition', consume: 'Discard the result', scan: 'Match sequences of rows (state machine)', filter: 'Alias of where'
  };
})(globalThis.KQL = globalThis.KQL || {});
