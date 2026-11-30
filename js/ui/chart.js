/* KQL Local — SVG charts for the render operator */
(function (K) {
  'use strict';
  const UI = K.UI = K.UI || {};
  const NS = 'http://www.w3.org/2000/svg';
  const SLOTS = 8;
  const svgEl = (tag, attrs, parent) => { const e = document.createElementNS(NS, tag); if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
  const el = (tag, cls, parent, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; if (parent) parent.appendChild(e); return e; };
  const color = (i) => 'var(--s' + ((i % SLOTS) + 1) + ')';
  const OTHER = 'var(--ink-3)';

  const compact = (v) => {
    const a = Math.abs(v);
    if (a >= 1e12) return +(v / 1e12).toFixed(1) + 'T';
    if (a >= 1e9) return +(v / 1e9).toFixed(1) + 'B';
    if (a >= 1e6) return +(v / 1e6).toFixed(1) + 'M';
    if (a >= 1e4) return +(v / 1e3).toFixed(1) + 'K';
    return (Math.round(v * 1000) / 1000).toLocaleString();
  };
  const full = (v) => v === null || v === undefined || Number.isNaN(v) ? '—' : (Math.abs(v) >= 1e15 ? v.toExponential(3) : (Math.round(v * 1e6) / 1e6).toLocaleString());
  function niceTicks(min, max, count) {
    if (min === max) { if (min === 0) { max = 1; } else { const d = Math.abs(min) * 0.1; min -= d; max += d; } }
    const span = max - min, step0 = span / Math.max(1, count);
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const err = step0 / mag;
    const step = (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1) * mag;
    const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
    const ticks = []; for (let v = lo; v <= hi + step / 2; v += step) ticks.push(+v.toPrecision(12));
    return { lo, hi, ticks };
  }
  const TIME_STEPS = [1e3, 5e3, 15e3, 3e4, 6e4, 3e5, 9e5, 18e5, 36e5, 108e5, 216e5, 432e5, 864e5, 1728e5, 6048e5, 2592e6, 7776e6, 31536e6];
  function timeTicks(min, max, count) {
    const span = max - min || 1;
    let step = TIME_STEPS[TIME_STEPS.length - 1];
    for (const s of TIME_STEPS) if (span / s <= count) { step = s; break; }
    const ticks = [];
    if (step >= 2592e6) { // months / years: calendar aligned
      const d = new Date(min); d.setUTCDate(1); d.setUTCHours(0, 0, 0, 0);
      const months = step >= 31536e6 ? 12 : step >= 7776e6 ? 3 : 1;
      while (d.getTime() <= max) { if (d.getTime() >= min) ticks.push(d.getTime()); d.setUTCMonth(d.getUTCMonth() + months); }
    } else { for (let t = Math.ceil(min / step) * step; t <= max; t += step) ticks.push(t); }
    return { ticks, step };
  }
  function fmtTime(t, step, span) {
    const iso = K.fmtDatetime(t);
    if (step >= 864e5) return span > 31536e6 ? iso.slice(0, 7) : iso.slice(5, 10);
    if (step >= 6e4) return (span > 864e5 ? iso.slice(5, 10) + ' ' : '') + iso.slice(11, 16);
    return iso.slice(11, 19);
  }

  // --------------------------------------------------------------- data model
  function isArrayCol(t, ci) { return t.columns[ci].type === 'dynamic' && t.rows.length > 0 && t.rows.every(r => Array.isArray(r[ci]) || r[ci] === null); }
  function model(t, render) {
    const type = String(render.type || 'table').toLowerCase();
    const p = render.props || {};
    const cols = t.columns;
    const idx = (n) => cols.findIndex(c => c.name === n);
    const list = (v) => v === undefined || v === null ? null : (Array.isArray(v) ? v : String(v).split(',')).map(s => String(s).trim()).filter(Boolean);
    // make-series shape: dynamic array columns
    const arrCols = cols.map((c, i) => i).filter(i => isArrayCol(t, i));
    if (arrCols.length >= 2) {
      let xi = p.xcolumn ? idx(p.xcolumn) : -1;
      if (xi < 0) xi = arrCols.find(i => t.rows[0][i] && t.rows[0][i].length && typeof t.rows[0][i][0] === 'string' && K.parseDatetime(t.rows[0][i][0]) !== null);
      if (xi === undefined || xi < 0) xi = arrCols[arrCols.length - 1];
      let ys = list(p.ycolumns) ? list(p.ycolumns).map(idx).filter(i => i >= 0) : arrCols.filter(i => i !== xi);
      const anom = list(p.anomalycolumns) ? list(p.anomalycolumns).map(idx).filter(i => i >= 0) : [];
      ys = ys.filter(i => !anom.includes(i));
      const sCols = cols.map((c, i) => i).filter(i => !arrCols.includes(i) && (cols[i].type === 'string' || cols[i].type === 'guid'));
      const series = [];
      const first = t.rows[0] && t.rows[0][xi] || [];
      const xIsTime = typeof first[0] === 'string' && K.parseDatetime(first[0]) !== null;
      for (const r of t.rows) {
        const xs = (r[xi] || []).map(v => xIsTime ? K.parseDatetime(v) : Number(v));
        const base = sCols.map(i => r[i]).filter(Boolean).join(', ');
        for (const yi of ys) {
          const yv = r[yi] || [];
          const name = (base ? base + (ys.length > 1 ? ' : ' : '') : '') + (ys.length > 1 || !base ? cols[yi].name : '');
          const flags = anom.length ? (r[anom[0]] || []) : null;
          series.push({ name, points: xs.map((x, k) => ({ x, y: typeof yv[k] === 'number' ? yv[k] : (yv[k] === null || yv[k] === undefined ? null : Number(yv[k])), flag: flags ? flags[k] : 0 })) });
        }
      }
      return { type, props: p, xType: xIsTime ? 'time' : 'number', xName: cols[xi].name, series, yName: ys.length === 1 ? cols[ys[0]].name : '' };
    }
    const numeric = (i) => K.isNumType(cols[i].type) || cols[i].type === 'timespan';
    let xi = p.xcolumn ? idx(p.xcolumn) : -1;
    if (xi < 0) {
      if (type === 'timechart' || type === 'anomalychart') xi = cols.findIndex(c => c.type === 'datetime');
      if (type === 'piechart') xi = cols.findIndex(c => c.type === 'string' || c.type === 'guid' || c.type === 'bool');
      if (xi < 0) xi = 0;
    }
    if (type === 'piechart') {
      // piechart: first text column = slice names, first numeric column = slice sizes
      let yi = list(p.ycolumns) ? idx(list(p.ycolumns)[0]) : cols.findIndex((c, i) => i !== xi && numeric(i));
      if (yi < 0) return { type, props: p, xType: 'category', xName: cols[xi].name, series: [] };
      return { type, props: p, xType: 'category', xName: cols[xi].name, yName: cols[yi].name,
        series: [{ name: cols[yi].name, points: t.rows.map(r => ({ x: K.toStr(r[xi], cols[xi].type), y: r[yi] })) }] };
    }
    const xc = cols[xi];
    const seriesCols = list(p.series) ? list(p.series).map(idx).filter(i => i >= 0) : cols.map((c, i) => i).filter(i => i !== xi && !numeric(i) && (cols[i].type === 'string' || cols[i].type === 'bool' || cols[i].type === 'guid'));
    let ys = list(p.ycolumns) ? list(p.ycolumns).map(idx).filter(i => i >= 0) : cols.map((c, i) => i).filter(i => i !== xi && numeric(i) && !seriesCols.includes(i));
    const anom = list(p.anomalycolumns) ? list(p.anomalycolumns).map(idx).filter(i => i >= 0) : [];
    ys = ys.filter(i => !anom.includes(i));
    const xType = xc.type === 'datetime' ? 'time' : (K.isNumType(xc.type) || xc.type === 'timespan') && !['columnchart', 'barchart', 'piechart'].includes(type) ? 'number' : 'category';
    const map = new Map();
    const order = [];
    for (const r of t.rows) {
      const base = seriesCols.map(i => K.toStr(r[i], cols[i].type)).join(', ');
      for (const yi of ys) {
        const name = (base ? base + (ys.length > 1 ? ' : ' : '') : '') + (ys.length > 1 || !base ? cols[yi].name : '');
        let s = map.get(name); if (!s) { s = { name, points: [] }; map.set(name, s); order.push(s); }
        const xv = r[xi];
        s.points.push({ x: xType === 'category' ? K.toStr(xv, xc.type) : xv, y: r[yi], flag: anom.length ? r[anom[0]] : 0 });
      }
    }
    for (const s of order) if (xType !== 'category') s.points.sort((a, b) => a.x - b.x);
    return { type, props: p, xType, xName: xc.name, series: order, yName: ys.length === 1 ? cols[ys[0]].name : '', ys, xi };
  }

  function foldSeries(series, keepOrder) {
    if (series.length <= SLOTS) return series;
    const total = (s) => s.points.reduce((a, p) => a + (p.y || 0), 0);
    const ranked = keepOrder ? series : series.slice().sort((a, b) => total(b) - total(a));
    const keep = ranked.slice(0, SLOTS - 1);
    const rest = ranked.slice(SLOTS - 1);
    const acc = new Map();
    for (const s of rest) for (const p of s.points) { const k = String(p.x); const e = acc.get(k) || { x: p.x, y: 0 }; e.y += p.y || 0; acc.set(k, e); }
    const other = { name: 'Other (' + rest.length + ')', points: Array.from(acc.values()), other: true };
    return series.filter(s => keep.includes(s)).concat([other]);
  }

  // --------------------------------------------------------------- tooltip
  let tipEl = null;
  function tip(x, y, head, rows) {
    if (!tipEl) { tipEl = el('div', 'tip'); document.body.appendChild(tipEl); }
    tipEl.hidden = false; tipEl.textContent = '';
    if (head) el('div', 'tip-h', tipEl, head);
    for (const r of rows) {
      const row = el('div', 'tip-r', tipEl);
      const k = el('i', 'k', row); k.style.background = r.color;
      el('b', null, row, r.value);
      el('span', null, row, r.name);
    }
    const w = tipEl.offsetWidth, h = tipEl.offsetHeight;
    let left = x + 14, top = y + 14;
    if (left + w > window.innerWidth - 8) left = x - w - 14;
    if (top + h > window.innerHeight - 8) top = y - h - 14;
    tipEl.style.left = left + 'px'; tipEl.style.top = top + 'px';
  }
  const hideTip = () => { if (tipEl) tipEl.hidden = true; };

  // --------------------------------------------------------------- render entry
  UI.renderChart = function (container, table, render) {
    container.textContent = '';
    container.className = 'chart';
    const m = model(table, render);
    const p = m.props;
    const title = p.title ? String(p.title) : '';
    if (title) el('p', 'chart-title', container, title);
    const supported = ['timechart', 'linechart', 'areachart', 'stackedareachart', 'columnchart', 'barchart', 'piechart', 'scatterchart', 'card', 'anomalychart'];
    if (!supported.includes(m.type)) { el('p', 'chart-note', container, '"' + m.type + '" is not drawn by KQL Local; showing it as a table is the closest equivalent. Supported: ' + supported.join(', ') + '.'); return false; }
    if (m.type === 'card') return card(container, table);
    if (!m.series.length || m.series.every(s => !s.points.length)) { el('p', 'chart-note', container, 'Nothing to chart: the result needs at least one numeric column.'); return true; }
    const kind = String(p.kind || '').toLowerCase();
    if (m.type === 'piechart') return pie(container, m);
    const series = foldSeries(m.series, false);
    const legendNeeded = series.length > 1 && String(p.legend || '').toLowerCase() !== 'hidden';
    const isLine = /timechart|linechart|anomalychart/.test(m.type);
    const isArea = /areachart/.test(m.type);
    const stacked = m.type === 'stackedareachart' || kind === 'stacked' || kind === 'stacked100';
    if (legendNeeded) {
      const ul = el('ul', 'legend', container);
      series.forEach((s, i) => { const li = el('li', null, ul); const sw = el('i', isLine ? 'ln' : 'sw', li); sw.style.background = s.other ? OTHER : color(i); el('span', null, li, s.name); });
    }
    // 240px rather than 320px: the lower bound is what a 360px-wide phone has room for after the chart's own
    // padding. A larger floor makes the SVG wider than its container, which adds a horizontal scrollbar.
    const W = Math.max(240, container.clientWidth - 36);
    const H = Math.max(200, container.clientHeight - (title ? 28 : 0) - (legendNeeded ? 30 : 0) - 32);
    if (m.type === 'columnchart' || m.type === 'barchart') return bars(container, m, series, W, H, stacked, kind === 'stacked100', m.type === 'barchart');
    if (m.type === 'scatterchart') return xy(container, m, series, W, H, 'scatter');
    if (m.xType === 'category') return bars(container, m, series, W, H, stacked, false, false);
    return xy(container, m, series, W, H, isArea ? 'area' : 'line', stacked, kind === 'stacked100');
  };

  function card(container, t) {
    const v = t.rows[0] ? t.rows[0][0] : null;
    const c = t.columns[0];
    el('div', 'card-figure', container, v === null || v === undefined ? '—' : (K.isNumType(c.type) ? Number(v).toLocaleString() : UI.formatCell(v, c.type)));
    el('div', 'card-label', container, c.name);
    return true;
  }

  function axesY(svg, pad, W, H, lo, hi, ticks, fmt) {
    const g = svgEl('g', { class: 'axis' }, svg);
    for (const v of ticks) {
      const y = pad.t + (H - pad.t - pad.b) * (1 - (v - lo) / (hi - lo || 1));
      svgEl('line', { x1: pad.l, x2: W - pad.r, y1: y, y2: y, class: v === 0 ? 'baseline' : 'gridline' }, g);
      const tx = svgEl('text', { x: pad.l - 8, y: y + 4, 'text-anchor': 'end' }, g); tx.textContent = fmt(v);
    }
  }

  // --------------------------------------------------------------- line / area / scatter
  function xy(container, m, series, W, H, mode, stacked, pct) {
    const pad = { t: 10, r: 16, b: 34, l: 56 };
    const svg = svgEl('svg', { width: W, height: H, role: 'img', 'aria-label': (m.props.title || m.type) + ' with ' + series.length + ' series' });
    container.appendChild(svg);
    let xs = [];
    for (const s of series) for (const pnt of s.points) if (pnt.x !== null && pnt.x !== undefined) xs.push(pnt.x);
    const xmin = Math.min.apply(null, xs), xmax = Math.max.apply(null, xs);
    // stacking
    let stack = null;
    const allX = Array.from(new Set(xs)).sort((a, b) => a - b);
    if (stacked) {
      stack = series.map(() => new Map());
      const base = new Map(allX.map(x => [x, 0]));
      const tot = new Map(allX.map(x => [x, 0]));
      if (pct) series.forEach(s => s.points.forEach(q => tot.set(q.x, tot.get(q.x) + (q.y || 0))));
      series.forEach((s, i) => { const ym = new Map(s.points.map(q => [q.x, q.y || 0])); for (const x of allX) { let v = ym.get(x) || 0; if (pct) v = tot.get(x) ? v / tot.get(x) * 100 : 0; const b = base.get(x); stack[i].set(x, [b, b + v]); base.set(x, b + v); } });
    }
    let ymin = Infinity, ymax = -Infinity;
    if (stack) for (const sm of stack) for (const [, v] of sm) { ymin = Math.min(ymin, v[0]); ymax = Math.max(ymax, v[1]); }
    else for (const s of series) for (const q of s.points) if (typeof q.y === 'number' && isFinite(q.y)) { ymin = Math.min(ymin, q.y); ymax = Math.max(ymax, q.y); }
    if (!isFinite(ymin)) { ymin = 0; ymax = 1; }
    if (mode !== 'scatter' && ymin > 0) ymin = 0;
    if (m.props.ymin !== undefined && !isNaN(+m.props.ymin)) ymin = +m.props.ymin;
    if (m.props.ymax !== undefined && !isNaN(+m.props.ymax)) ymax = +m.props.ymax;
    const nt = niceTicks(ymin, ymax, Math.max(3, Math.floor(H / 60)));
    const yv = (v) => pad.t + (H - pad.t - pad.b) * (1 - (v - nt.lo) / (nt.hi - nt.lo || 1));
    const xv = (x) => pad.l + (W - pad.l - pad.r) * (xmax === xmin ? 0.5 : (x - xmin) / (xmax - xmin));
    axesY(svg, pad, W, H, nt.lo, nt.hi, nt.ticks, compact);
    // x axis
    const gx = svgEl('g', { class: 'axis' }, svg);
    if (m.xType === 'time') {
      const tt = timeTicks(xmin, xmax, Math.max(2, Math.floor(W / 110)));
      for (const t of tt.ticks) { const tx = svgEl('text', { x: xv(t), y: H - pad.b + 18, 'text-anchor': 'middle' }, gx); tx.textContent = fmtTime(t, tt.step, xmax - xmin); }
    } else {
      const xt = niceTicks(xmin, xmax, Math.max(2, Math.floor(W / 90)));
      for (const t of xt.ticks) if (t >= xmin && t <= xmax) { const tx = svgEl('text', { x: xv(t), y: H - pad.b + 18, 'text-anchor': 'middle' }, gx); tx.textContent = compact(t); }
    }
    if (m.props.xtitle || m.xName) { const tx = svgEl('text', { x: pad.l + (W - pad.l - pad.r) / 2, y: H - 4, 'text-anchor': 'middle' }, svg); tx.textContent = String(m.props.xtitle || m.xName); }
    if (m.props.ytitle || m.yName) { const tx = svgEl('text', { x: 12, y: pad.t + (H - pad.t - pad.b) / 2, 'text-anchor': 'middle', transform: 'rotate(-90 12 ' + (pad.t + (H - pad.t - pad.b) / 2) + ')' }, svg); tx.textContent = String(m.props.ytitle || m.yName); }
    // marks
    const gm = svgEl('g', null, svg);
    series.forEach((s, i) => {
      const col = s.other ? OTHER : color(i);
      if (mode === 'scatter') {
        for (const q of s.points) { if (typeof q.y !== 'number') continue; const c = svgEl('circle', { cx: xv(q.x), cy: yv(q.y), r: 4, fill: col, stroke: 'var(--chart-surface)', 'stroke-width': 2, class: 'mark' }, gm); c.dataset.n = s.name; }
        return;
      }
      if (stack) {
        const pts = allX.map(x => [xv(x), yv(stack[i].get(x)[1])]);
        const base = allX.slice().reverse().map(x => [xv(x), yv(stack[i].get(x)[0])]);
        svgEl('path', { d: 'M' + pts.concat(base).map(q => q.join(',')).join('L') + 'Z', fill: col, 'fill-opacity': 0.85, stroke: 'var(--chart-surface)', 'stroke-width': 1 }, gm);
        return;
      }
      const segs = []; let cur = [];
      for (const q of s.points) { if (typeof q.y !== 'number' || !isFinite(q.y)) { if (cur.length) segs.push(cur); cur = []; continue; } cur.push([xv(q.x), yv(q.y)]); }
      if (cur.length) segs.push(cur);
      for (const sg of segs) {
        if (mode === 'area') svgEl('path', { d: 'M' + sg.map(q => q.join(',')).join('L') + 'L' + sg[sg.length - 1][0] + ',' + yv(Math.max(nt.lo, 0)) + 'L' + sg[0][0] + ',' + yv(Math.max(nt.lo, 0)) + 'Z', fill: col, 'fill-opacity': 0.1 }, gm);
        svgEl('path', { d: 'M' + sg.map(q => q.join(',')).join('L'), fill: 'none', stroke: col, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, gm);
        if (sg.length === 1) svgEl('circle', { cx: sg[0][0], cy: sg[0][1], r: 4, fill: col }, gm);
      }
      // anomaly markers
      for (const q of s.points) if (q.flag && typeof q.y === 'number') svgEl('circle', { cx: xv(q.x), cy: yv(q.y), r: 5, fill: 'var(--s8)', stroke: 'var(--chart-surface)', 'stroke-width': 2 }, gm);
    });
    // end label for a single series
    if (series.length === 1 && mode !== 'scatter') {
      const last = series[0].points.filter(q => typeof q.y === 'number').pop();
      if (last) { const tx = svgEl('text', { x: Math.min(xv(last.x) + 6, W - 4), y: yv(last.y) - 8, 'text-anchor': xv(last.x) > W - 60 ? 'end' : 'start', class: 'lbl' }, svg); tx.textContent = compact(last.y); }
    }
    // hover layer
    const ch = svgEl('line', { class: 'crosshair', y1: pad.t, y2: H - pad.b, visibility: 'hidden' }, svg);
    const hit = svgEl('rect', { x: pad.l, y: pad.t, width: W - pad.l - pad.r, height: H - pad.t - pad.b, fill: 'transparent' }, svg);
    const lookup = series.map(s => new Map(s.points.map(q => [q.x, q.y])));
    hit.addEventListener('pointermove', (e) => {
      const rect = svg.getBoundingClientRect();
      const px = e.clientX - rect.left;
      if (mode === 'scatter') {
        let best = null, bd = 24 * 24;
        series.forEach((s, i) => s.points.forEach(q => { if (typeof q.y !== 'number') return; const dx = xv(q.x) - px, dy = yv(q.y) - (e.clientY - rect.top); const d = dx * dx + dy * dy; if (d < bd) { bd = d; best = { s, i, q }; } }));
        if (!best) { hideTip(); return; }
        tip(e.clientX, e.clientY, best.s.name, [{ color: best.s.other ? OTHER : color(best.i), value: full(best.q.y), name: m.xName + ' ' + (m.xType === 'time' ? K.fmtDatetime(best.q.x) : full(best.q.x)) }]);
        return;
      }
      let nx = allX[0], bd = Infinity;
      for (const x of allX) { const d = Math.abs(xv(x) - px); if (d < bd) { bd = d; nx = x; } }
      ch.setAttribute('x1', xv(nx)); ch.setAttribute('x2', xv(nx)); ch.setAttribute('visibility', 'visible');
      const rows = series.map((s, i) => ({ color: s.other ? OTHER : color(i), value: full(lookup[i].get(nx)), name: s.name, v: lookup[i].get(nx) }));
      rows.sort((a, b) => (b.v || 0) - (a.v || 0));
      tip(e.clientX, e.clientY, m.xType === 'time' ? K.fmtDatetime(nx) : full(nx), rows.slice(0, 12));
    });
    hit.addEventListener('pointerleave', () => { ch.setAttribute('visibility', 'hidden'); hideTip(); });
    return true;
  }

  // --------------------------------------------------------------- bars / columns
  function bars(container, m, series, W, H, stacked, pct, horizontal) {
    let cats = []; const seen = new Set(); const raw = new Map();
    for (const s of series) for (const q of s.points) { const k = String(q.x); if (!seen.has(k)) { seen.add(k); cats.push(k); raw.set(k, q.x); } }
    let catLabel = (k) => k;
    if (m.xType === 'time' || m.xType === 'number') {
      cats.sort((a, b) => raw.get(a) - raw.get(b));
      if (m.xType === 'time') {
        const allMidnight = cats.every(k => raw.get(k) % 86400000 === 0);
        catLabel = (k) => { const v = raw.get(k); if (v === null || v === undefined) return '(null)'; const iso = K.fmtDatetime(v); return allMidnight ? iso.slice(0, 10) : iso.slice(0, 16).replace('T', ' '); };
      } else catLabel = (k) => { const v = raw.get(k); return v === null || v === undefined ? '(null)' : full(v); };
    }
    const val = series.map(s => { const mm = new Map(); for (const q of s.points) mm.set(String(q.x), (mm.get(String(q.x)) || 0) + (typeof q.y === 'number' ? q.y : 0)); return mm; });
    const totals = cats.map(c => val.reduce((a, mm) => a + (mm.get(c) || 0), 0));
    let maxV = 0, minV = 0;
    if (stacked) { cats.forEach((c, j) => { maxV = Math.max(maxV, pct ? 100 : totals[j]); }); }
    else val.forEach(mm => mm.forEach(v => { maxV = Math.max(maxV, v); minV = Math.min(minV, v); }));
    const labelW = horizontal ? Math.min(220, 12 + Math.max.apply(null, cats.map(c => catLabel(c).length)) * 6.6) : 56;
    const H2 = horizontal ? Math.max(H, cats.length * (series.length > 1 && !stacked ? 14 * series.length + 10 : 30) + 50) : H;
    const pad = { t: 10, r: 24, b: horizontal ? 30 : 34, l: horizontal ? labelW : 56 };
    // vertical columns: rotate category labels when they do not fit, and reserve room for them
    const MAXC = 24;
    const labels = cats.map(catLabel);
    const shown = labels.map(c => c.length > MAXC ? c.slice(0, MAXC - 1) + '…' : c);
    const estBand = (W - 56 - 24) / Math.max(1, cats.length);
    const rotate = !horizontal && shown.some(c => c.length * 6.5 > estBand - 4);
    if (rotate) {
      const tw = Math.max.apply(null, shown.map(c => c.length)) * 6.2;
      pad.b = Math.min(150, Math.round(tw * 0.574) + 22);
      pad.l = Math.max(56, Math.round(shown[0].length * 6.2 * 0.82 - estBand / 2 + 10));
    }
    const svg = svgEl('svg', { width: W, height: H2, role: 'img', 'aria-label': (m.props.title || m.type) + ': ' + cats.length + ' categories' });
    container.appendChild(svg);
    const nt = niceTicks(minV, maxV, Math.max(3, Math.floor((horizontal ? W : H) / 80)));
    const plotLen = horizontal ? W - pad.l - pad.r : H2 - pad.t - pad.b;
    const scale = (v) => (v - nt.lo) / (nt.hi - nt.lo || 1) * plotLen;
    const band = (horizontal ? H2 - pad.t - pad.b : W - pad.l - pad.r) / cats.length;
    const groups = stacked ? 1 : series.length;
    const thick = Math.min(24, Math.max(3, (band * 0.7) / groups - 2));
    // grid
    const g = svgEl('g', { class: 'axis' }, svg);
    for (const v of nt.ticks) {
      const p0 = scale(v);
      if (horizontal) { const x = pad.l + p0; svgEl('line', { x1: x, x2: x, y1: pad.t, y2: H2 - pad.b, class: v === 0 ? 'baseline' : 'gridline' }, g); const tx = svgEl('text', { x, y: H2 - pad.b + 16, 'text-anchor': 'middle' }, g); tx.textContent = compact(v) + (pct ? '%' : ''); }
      else { const y = H2 - pad.b - p0; svgEl('line', { x1: pad.l, x2: W - pad.r, y1: y, y2: y, class: v === 0 ? 'baseline' : 'gridline' }, g); const tx = svgEl('text', { x: pad.l - 8, y: y + 4, 'text-anchor': 'end' }, g); tx.textContent = compact(v) + (pct ? '%' : ''); }
    }
    const rot = rotate;
    cats.forEach((c, j) => {
      const mid = (horizontal ? pad.t : pad.l) + band * (j + 0.5);
      const label = horizontal ? (labels[j].length > 28 ? labels[j].slice(0, 27) + '…' : labels[j]) : shown[j];
      if (horizontal) { const tx = svgEl('text', { x: pad.l - 8, y: mid + 4, 'text-anchor': 'end' }, svg); tx.textContent = label; }
      else if (band > 9 || j % Math.ceil(9 / band) === 0) { const tx = svgEl('text', rot ? { x: mid, y: H2 - pad.b + 14, 'text-anchor': 'end', transform: 'rotate(-35 ' + mid + ' ' + (H2 - pad.b + 14) + ')' } : { x: mid, y: H2 - pad.b + 16, 'text-anchor': 'middle' }, svg); tx.textContent = label; }
    });
    const zero = scale(Math.max(0, nt.lo));
    const mk = (j, i, a, b, v) => {
      // a,b along the value axis (px from origin), positioned in band j, slot i
      const mid = (horizontal ? pad.t : pad.l) + band * (j + 0.5);
      const off = stacked ? -thick / 2 : (i - (groups - 1) / 2) * (thick + 2) - thick / 2;
      const lo = Math.min(a, b), len = Math.abs(b - a);
      const r = Math.min(4, len / 2, thick / 2);
      let d;
      const isTop = !stacked || i === lastNonZero[j];
      if (horizontal) {
        const x = pad.l + lo, y = mid + off;
        d = isTop && len > 0 ? 'M' + x + ',' + y + 'h' + (len - r) + 'a' + r + ',' + r + ' 0 0 1 ' + r + ',' + r + 'v' + (thick - 2 * r) + 'a' + r + ',' + r + ' 0 0 1 ' + (-r) + ',' + r + 'h' + (-(len - r)) + 'Z' : 'M' + x + ',' + y + 'h' + len + 'v' + thick + 'h' + (-len) + 'Z';
      } else {
        const y = H2 - pad.b - lo - len, x = mid + off;
        d = isTop && len > 0 ? 'M' + x + ',' + (y + len) + 'v' + (-(len - r)) + 'a' + r + ',' + r + ' 0 0 1 ' + r + ',' + (-r) + 'h' + (thick - 2 * r) + 'a' + r + ',' + r + ' 0 0 1 ' + r + ',' + r + 'v' + (len - r) + 'Z' : 'M' + x + ',' + (y + len) + 'v' + (-len) + 'h' + thick + 'v' + len + 'Z';
      }
      const path = svgEl('path', { d, fill: series[i].other ? OTHER : color(i), class: 'mark', tabindex: 0 }, svg);
      const show = (e) => { const rect = path.getBoundingClientRect(); tip(e && e.clientX !== undefined ? e.clientX : rect.right, e && e.clientY !== undefined ? e.clientY : rect.top, labels[j], [{ color: series[i].other ? OTHER : color(i), value: full(v) + (pct ? '%' : ''), name: series[i].name }]); };
      path.addEventListener('pointermove', show); path.addEventListener('focus', () => show()); path.addEventListener('pointerleave', hideTip); path.addEventListener('blur', hideTip);
    };
    const lastNonZero = cats.map(c => { let li = -1; series.forEach((s, i) => { if (val[i].get(c)) li = i; }); return li; });
    cats.forEach((c, j) => {
      let acc = 0;
      series.forEach((s, i) => {
        let v = val[i].get(c) || 0;
        if (stacked) { if (pct) v = totals[j] ? v / totals[j] * 100 : 0; const a = scale(acc), b = scale(acc + v); acc += v; if (b - a > 0.5) mk(j, i, a + (i ? 1 : 0), b - (0), v); }
        else if (v !== 0) mk(j, i, zero, scale(v), v);
      });
    });
    // value labels for a single series when they fit
    if (series.length === 1 && cats.length <= 30) {
      cats.forEach((c, j) => {
        const v = val[0].get(c) || 0; const mid = (horizontal ? pad.t : pad.l) + band * (j + 0.5); const p0 = scale(v);
        const tx = horizontal ? svgEl('text', { x: pad.l + p0 + 6, y: mid + 4, class: 'lbl' }, svg) : svgEl('text', { x: mid, y: H2 - pad.b - p0 - 6, 'text-anchor': 'middle', class: 'lbl' }, svg);
        tx.textContent = compact(v);
        if (!horizontal && band < 26) tx.remove();
      });
    }
    return true;
  }

  // --------------------------------------------------------------- pie
  function pie(container, m) {
    let items = [];
    const s0 = m.series;
    if (s0.length === 1) items = s0[0].points.map(q => ({ name: String(q.x), v: Math.max(0, +q.y || 0) }));
    else items = s0.map(s => ({ name: s.name, v: s.points.reduce((a, q) => a + Math.max(0, +q.y || 0), 0) }));
    items.sort((a, b) => b.v - a.v);
    if (items.length > SLOTS) { const rest = items.slice(SLOTS - 1); items = items.slice(0, SLOTS - 1).concat([{ name: 'Other (' + rest.length + ')', v: rest.reduce((a, x) => a + x.v, 0), other: true }]); }
    const tot = items.reduce((a, x) => a + x.v, 0) || 1;
    const ul = el('ul', 'legend', container);
    items.forEach((it, i) => { const li = el('li', null, ul); const sw = el('i', 'sw', li); sw.style.background = it.other ? OTHER : color(i); el('span', null, li, it.name + '  ' + (Math.round(it.v / tot * 1000) / 10) + '%'); });
    const size = Math.max(160, Math.min(container.clientWidth - 40, container.clientHeight - 80, 420));
    const svg = svgEl('svg', { width: size, height: size, role: 'img', 'aria-label': 'Pie chart of ' + items.length + ' parts' });
    container.appendChild(svg);
    const cx = size / 2, cy = size / 2, R = size / 2 - 4, r = R * 0.58;
    let a0 = -Math.PI / 2;
    items.forEach((it, i) => {
      const a1 = a0 + it.v / tot * Math.PI * 2;
      if (it.v > 0) {
        const large = a1 - a0 > Math.PI ? 1 : 0;
        const p = (rad, ang) => (cx + rad * Math.cos(ang)) + ',' + (cy + rad * Math.sin(ang));
        const d = (a1 - a0 >= Math.PI * 2 - 1e-9) ? 'M' + p(R, 0) + 'A' + R + ',' + R + ' 0 1 1 ' + p(R, Math.PI) + 'A' + R + ',' + R + ' 0 1 1 ' + p(R, 0) + 'M' + p(r, 0) + 'A' + r + ',' + r + ' 0 1 0 ' + p(r, Math.PI) + 'A' + r + ',' + r + ' 0 1 0 ' + p(r, 0) + 'Z'
          : 'M' + p(R, a0) + 'A' + R + ',' + R + ' 0 ' + large + ' 1 ' + p(R, a1) + 'L' + p(r, a1) + 'A' + r + ',' + r + ' 0 ' + large + ' 0 ' + p(r, a0) + 'Z';
        const path = svgEl('path', { d, fill: it.other ? OTHER : color(i), stroke: 'var(--chart-surface)', 'stroke-width': 2, class: 'mark', tabindex: 0 }, svg);
        const show = (e) => tip(e && e.clientX !== undefined ? e.clientX : cx, e && e.clientY !== undefined ? e.clientY : cy, it.name, [{ color: it.other ? OTHER : color(i), value: full(it.v), name: (Math.round(it.v / tot * 1000) / 10) + '%' }]);
        path.addEventListener('pointermove', show); path.addEventListener('focus', () => show()); path.addEventListener('pointerleave', hideTip); path.addEventListener('blur', hideTip);
      }
      a0 = a1;
    });
    const t = svgEl('text', { x: cx, y: cy + 5, 'text-anchor': 'middle', class: 'lbl' }, svg); t.textContent = compact(tot);
    return true;
  }
  UI.hideChartTip = hideTip;
})(globalThis.KQL = globalThis.KQL || {});
