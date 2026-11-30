/* KQL Local — virtualized results grid (no inline style attributes: CSP-safe) */
(function (K) {
  'use strict';
  const UI = K.UI = K.UI || {};
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  // Rows are ROW_H tall. The default here matches --row-h in app.css; rowHeight() re-reads the variable so the
  // media queries in the stylesheet can make rows taller on touch screens without this file disagreeing with the
  // layout (a mismatch between the two would misplace every row as you scroll, since the spacers are computed).
  const ROW_H = 28, BUF = 12;
  const rowHeight = (el) => {
    const v = parseFloat(getComputedStyle(el).getPropertyValue('--row-h'));
    return v > 8 ? v : ROW_H;
  };

  UI.formatCell = function (v, type, opts) {
    if (v === null || v === undefined) return '';
    switch (type) {
      case 'datetime': return opts && opts.localTime ? localDt(v) : K.fmtDatetime(v);
      case 'timespan': return K.fmtTimespan(v);
      case 'dynamic': return typeof v === 'string' ? v : K.dynToJson(v);
      case 'bool': return v ? 'true' : 'false';
      case 'string': case 'guid': return v;
      default: return K.fmtReal(v);
    }
  };
  function localDt(ms) {
    const d = new Date(Math.floor(ms));
    const p = (n, w) => String(n).padStart(w || 2, '0');
    const off = -d.getTimezoneOffset(), sg = off >= 0 ? '+' : '-';
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds()) + '.' + p(d.getMilliseconds(), 3) + ' ' + sg + p(Math.floor(Math.abs(off) / 60)) + ':' + p(Math.abs(off) % 60);
  }
  const typeClass = (t) => K.isNumType(t) ? 'num' : t === 'datetime' ? 'dt' : t === 'timespan' ? 'ts' : t === 'dynamic' ? 'dyn' : t === 'bool' ? 'bool' : '';

  class Grid {
    constructor(root, opts) {
      this.root = root; this.opts = opts || {};
      root.classList.add('grid'); root.tabIndex = 0;
      root.setAttribute('role', 'grid');
      // Scroll anchoring must be off, and it is set here as well as in app.css on purpose: draw() fakes the
      // scroll height by resizing the two spacer divs, which moves the rendered rows. With anchoring on, the
      // browser picks a row as its anchor, sees the spacers move it, and adds that shift to scrollTop - each
      // scroll event, compounding, so the grid keeps scrolling on its own. Doing it from script means the
      // behaviour cannot come back via a stale cached stylesheet. (CSSOM writes are not blocked by style-src.)
      root.style.overflowAnchor = 'none';
      this.inner = document.createElement('div'); this.inner.className = 'grid-inner';
      this.head = document.createElement('div'); this.head.className = 'g-head'; this.head.setAttribute('role', 'row');
      this.body = document.createElement('div'); this.body.className = 'g-rows';
      this.top = document.createElement('div'); this.mid = document.createElement('div'); this.bot = document.createElement('div');
      this.body.append(this.top, this.mid, this.bot);
      this.foot = document.createElement('div'); this.foot.className = 'g-foot';
      this.inner.append(this.head, this.body, this.foot);
      root.appendChild(this.inner);
      this.sortCol = -1; this.sortDir = 0; this.selected = -1;
      this.rowH = rowHeight(root);
      // A tap on a touch screen cannot reach the inspector by double-clicking, so a single tap opens the row.
      // Desktop keeps click = select, double-click = open.
      const coarse = () => !!(window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches);
      root.addEventListener('scroll', () => { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); });
      this.mid.addEventListener('click', (e) => {
        if (e.target.closest('.g-resize')) return;
        const r = e.target.closest('.g-row'); if (!r) return;
        const i = +r.dataset.i; this.select(i);
        if (coarse() && this.opts.onOpen) this.opts.onOpen(this.view[i]);
      });
      this.mid.addEventListener('dblclick', (e) => { const r = e.target.closest('.g-row'); if (r && this.opts.onOpen) this.opts.onOpen(this.view[+r.dataset.i]); });
      this.mid.addEventListener('contextmenu', (e) => {
        const cell = e.target.closest('.g-cell'); const r = e.target.closest('.g-row');
        if (!cell || !r || cell.classList.contains('g-rn') || !this.opts.onContext) return;
        e.preventDefault();
        const ri = +r.dataset.i, ci = +cell.dataset.c;
        this.select(ri);
        this.opts.onContext({ x: e.clientX, y: e.clientY, row: this.view[ri], col: ci, column: this.data.columns[ci], value: this.view[ri][ci] });
      });
      root.addEventListener('keydown', (e) => {
        if (!this.view) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); this.select(Math.min(this.view.length - 1, this.selected + 1), true); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); this.select(Math.max(0, this.selected - 1), true); }
        else if (e.key === 'Enter' && this.selected >= 0 && this.opts.onOpen) this.opts.onOpen(this.view[this.selected]);
        else if ((e.ctrlKey || e.metaKey) && e.key === 'c' && this.selected >= 0) {
          const row = this.view[this.selected];
          const text = row.map((v, i) => UI.formatCell(v, this.data.columns[i].type)).join('\t');
          if (navigator.clipboard) navigator.clipboard.writeText(text);
        }
      });
      this.head.addEventListener('click', (e) => {
        if (e.target.closest('.g-resize')) return;
        const h = e.target.closest('.g-hcell'); if (!h || h.dataset.c === undefined) return;
        const c = +h.dataset.c;
        if (this.sortCol === c) this.sortDir = this.sortDir === 1 ? -1 : this.sortDir === -1 ? 0 : 1; else { this.sortCol = c; this.sortDir = 1; }
        this.applySort(); this.renderHead(); this.draw(true);
      });
      this.head.addEventListener('mousedown', (e) => {
        const rz = e.target.closest('.g-resize'); if (!rz) return;
        e.preventDefault();
        const c = +rz.dataset.c, x0 = e.clientX, w0 = this.widths[c + 1];
        const move = (ev) => { this.widths[c + 1] = Math.max(48, w0 + ev.clientX - x0); this.applyWidths(); };
        const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
        window.addEventListener('mousemove', move); window.addEventListener('mouseup', up);
      });
    }
    setData(data, opts) {
      this.data = data; this.fmtOpts = opts || {};
      this.sortCol = -1; this.sortDir = 0; this.selected = -1;
      this.view = data.rows;
      this.measure(); this.renderHead();
      this.root.scrollTop = 0; this.root.scrollLeft = 0;
      const shown = data.rows.length, total = data.totalRows === undefined ? shown : data.totalRows;
      this.foot.textContent = total > shown ? 'Showing the first ' + shown.toLocaleString() + ' of ' + total.toLocaleString() + ' rows. Export includes every row; raise the display limit in Settings to see more here.' : (shown ? '' : 'No rows.');
      this.draw(true);
    }
    measure() {
      const cols = this.data.columns, rows = this.data.rows;
      const n = Math.min(rows.length, 400);
      const cw = 7.6;
      const rnW = Math.max(40, String(rows.length).length * cw + 22);
      this.widths = [rnW].concat(cols.map((c, i) => {
        let mx = c.name.length * 8.2 + c.type.length * 6.8 + 36;
        for (let r = 0; r < n; r++) { const s = UI.formatCell(rows[r][i], c.type, this.fmtOpts); const l = Math.min(s.length, 64) * cw + 24; if (l > mx) mx = l; }
        return Math.round(Math.min(Math.max(mx, 72), 460));
      }));
      this.applyWidths();
    }
    applyWidths() { this.inner.style.setProperty('--cols', this.widths.map(w => w + 'px').join(' ')); }
    renderHead() {
      const cols = this.data.columns;
      let h = '<div class="g-hcell g-rn" role="columnheader"></div>';
      cols.forEach((c, i) => {
        const s = this.sortCol === i && this.sortDir ? (this.sortDir === 1 ? ' ▲' : ' ▼') : '';
        h += '<div class="g-hcell" role="columnheader" data-c="' + i + '" title="' + esc(c.name + ' : ' + c.type) + '"><span>' + esc(c.name) + '</span><span class="t">' + esc(c.type) + '</span>' + (s ? '<span class="sort">' + s + '</span>' : '') + '<span class="g-resize" data-c="' + i + '"></span></div>';
      });
      this.head.innerHTML = h;
    }
    applySort() {
      const rows = this.data.rows;
      if (this.sortCol < 0 || !this.sortDir) { this.view = rows; return; }
      const c = this.sortCol, d = this.sortDir, t = this.data.columns[c].type;
      const cmp = t === 'dynamic' ? K.cmpValues : (a, b) => (a === null || a === undefined) ? -1 : (b === null || b === undefined) ? 1 : a < b ? -1 : a > b ? 1 : 0;
      this.view = rows.slice().sort((a, b) => d * cmp(a[c], b[c]));
    }
    select(i, scroll) {
      if (!this.view || i < 0 || i >= this.view.length) return;
      this.selected = i;
      if (scroll) {
        const rh = this.rowH, y = i * rh, top = this.root.scrollTop, h = this.root.clientHeight - this.head.offsetHeight;
        if (y < top) this.root.scrollTop = y; else if (y + rh > top + h) this.root.scrollTop = y + rh - h;
      }
      // update classes in place (re-rendering here would swallow double-clicks)
      this.mid.querySelectorAll('.g-row.sel').forEach(r => r.classList.remove('sel'));
      const el = this.mid.querySelector('.g-row[data-i="' + i + '"]');
      if (el) el.classList.add('sel'); else this.draw(true);
      if (this.opts.onSelect) this.opts.onSelect(this.view[i], i);
    }
    draw(force) {
      if (!this.view) return;
      const n = this.view.length;
      const rh = this.rowH = rowHeight(this.root);
      const st = this.root.scrollTop, h = this.root.clientHeight || 600;
      const first = Math.max(0, Math.floor(st / rh) - BUF);
      const last = Math.min(n, Math.ceil((st + h) / rh) + BUF);
      if (!force && first === this.first && last === this.last) return;
      this.first = first; this.last = last;
      this.top.style.height = (first * rh) + 'px';
      this.bot.style.height = ((n - last) * rh) + 'px';
      const cols = this.data.columns;
      const cls = cols.map(c => typeClass(c.type));
      let html = '';
      for (let r = first; r < last; r++) {
        const row = this.view[r];
        html += '<div class="g-row' + (r === this.selected ? ' sel' : '') + '" role="row" data-i="' + r + '"><div class="g-cell g-rn">' + (r + 1) + '</div>';
        for (let c = 0; c < cols.length; c++) {
          const v = row[c];
          let s = UI.formatCell(v, cols[c].type, this.fmtOpts);
          if (s.length > 400) s = s.slice(0, 400) + '…';
          html += '<div class="g-cell ' + cls[c] + '" role="gridcell" data-c="' + c + '">' + esc(s) + '</div>';
        }
        html += '</div>';
      }
      this.mid.innerHTML = html;
    }
  }
  UI.Grid = Grid;
})(globalThis.KQL = globalThis.KQL || {});
