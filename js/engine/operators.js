/* KQL Local — tabular operators and query execution */
(function (K) {
  'use strict';
  const err = K.err, compile = K.compile, makeEnv = K.makeEnv;
  const isNull = (v) => v === null || v === undefined;
  const MAX_ROWS = 50000000;

  const constEval = (node, scope, ctx, what) => {
    const c = compile(node, makeEnv([], scope, ctx));
    if (!c.isConst) err((what || 'Value') + ' must be a constant expression', node.pos);
    return c;
  };
  const nullFor = (t) => t === 'string' ? '' : null;
  const tbl = (columns, rows, extra) => { const t = { columns, rows }; if (extra) Object.assign(t, extra); return t; };
  const nextColName = (taken, prefix) => { let n = 1; while (taken.has((prefix || 'Column') + n)) n++; return (prefix || 'Column') + n; };
  const wildcardRx = (pat) => new RegExp('^' + pat.split('*').map(s => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');

  // ===================================================================== tabular resolution
  K.isTabularNode = function (node, scope, ctx, env) {
    if (!node) return false;
    switch (node.k) {
      case 'pipe': case 'tabular': case 'datatable': case 'range': case 'print': case 'union': case 'search': case 'evalsrc': case 'tablepat': case 'externaldata': return true;
      case 'col': {
        if (env && env.map && env.map.has(node.name)) return false;
        const v = scope && scope.get(node.name);
        if (v) return v.kind === 'table' || v.kind === 'lazy' || (v.kind === 'func' && v.isTabular && !v.params.length);
        return !!(ctx && ctx.db && ctx.db.has(node.name));
      }
      case 'call': {
        if (node.name === 'materialize' || node.name === 'table' || node.name === 'view') return true;
        const v = scope && scope.get(node.name);
        return !!(v && v.kind === 'func' && v.isTabular);
      }
    }
    return false;
  };

  function resolveTable(name, scope, ctx, pos) {
    const v = scope.get(name);
    if (v) {
      if (v.kind === 'table') return v.table;
      if (v.kind === 'lazy') {
        if (v.busy) err('Recursive reference to "' + name + '"', pos);
        v.busy = true;
        try { v.table = K.evalTabular(v.node, v.scope, ctx); } finally { v.busy = false; }
        v.kind = 'table';
        return v.table;
      }
      if (v.kind === 'func' && v.isTabular) return callTabularFunc(v, { k: 'call', name, args: [], pos }, scope, ctx, null);
      err('"' + name + '" is a scalar value, not a table', pos);
    }
    const t = ctx.db.get(name);
    if (t) return t;
    const sug = K.suggestFrom(name, Array.from(ctx.db.keys()).concat(Array.from(scope.allNames())));
    err('Failed to resolve table or column expression named "' + name + '"' + (sug ? ' — did you mean "' + sug + '"?' : (ctx.db.size ? '' : ' — no tables are loaded yet (drop a log file or load the sample data)')), pos);
  }

  K.evalTabular = function evalTabular(node, scope, ctx) {
    if (++ctx.depth > 200) err('Query is nested too deeply', node.pos);
    try {
      switch (node.k) {
        case 'pipe': {
          let t = evalTabular(node.src, scope, ctx);
          for (const op of node.ops) {
            if (t.multi) err('No operator can follow "' + t.multiOp + '"', op.pos);
            t = applyOp(t, op, scope, ctx);
          }
          return t;
        }
        case 'tabular': return evalTabular(node.q, scope, ctx);
        case 'col': return resolveTable(node.name, scope, ctx, node.pos);
        case 'call': return evalTabularCall(node, scope, ctx, null);
        case 'datatable': return evalDatatable(node, scope, ctx);
        case 'range': return evalRange(node, scope, ctx);
        case 'print': return evalPrint(node, scope, ctx);
        case 'union': return evalUnion(node, null, scope, ctx);
        case 'search': return evalSearch(node, null, scope, ctx);
        case 'evalsrc': return applyOp(tbl([], []), node.op, scope, ctx);
        case 'tablepat': return evalUnion({ k: 'union', opts: {}, tables: [node], pos: node.pos }, null, scope, ctx);
        case 'externaldata': return evalExternalData(node, ctx);
      }
      err('Expected a tabular expression (a table name, a pipeline, print, range or datatable)', node.pos);
    } finally { ctx.depth--; }
  };
  const evalTabular = K.evalTabular;

  function evalTabularCall(node, scope, ctx, piped) {
    const name = node.name;
    if (name === 'materialize' || name === 'view') {
      if (node.args.length !== 1) err(name + '() expects one tabular argument', node.pos);
      return evalTabular(node.args[0], scope, ctx);
    }
    if (name === 'table') {
      const c = constEval(node.args[0], scope, ctx, 'table name');
      return resolveTable(K.toStr(c.v, c.t), scope, ctx, node.pos);
    }
    const v = scope.get(name);
    if (v && v.kind === 'func') return callTabularFunc(v, node, scope, ctx, piped);
    if (K.FN[name] || K.SPECIAL[name] || K.AGG[name]) err('"' + name + '()" is a scalar function; a table was expected here', node.pos);
    err('Unknown tabular function "' + name + '"', node.pos);
  }

  function callTabularFunc(fn, node, scope, ctx, piped) {
    const fscope = fn.scope.child();
    const args = piped ? [{ k: '__piped' }].concat(node.args) : node.args;
    if (args.length > fn.params.length) err('Function "' + node.name + '" expects at most ' + fn.params.length + ' argument(s)', node.pos);
    fn.params.forEach((p, i) => {
      const a = args[i];
      if (p.type === 'table') {
        let t;
        if (a && a.k === '__piped') t = piped;
        else if (a) t = evalTabular(a, scope, ctx);
        else err('Missing tabular argument "' + p.name + '"', node.pos);
        fscope.set(p.name, { kind: 'table', table: t });
        return;
      }
      let c;
      if (a && a.k === '__piped') err('invoke: the first parameter of "' + node.name + '" must be tabular', node.pos);
      if (a) c = compile(a, makeEnv([], scope, ctx));
      else if (p.def) c = compile(p.def, makeEnv([], fn.scope, ctx));
      else err('Missing argument "' + p.name + '" for function "' + node.name + '"', node.pos);
      if (!c.isConst) err('Arguments of tabular functions must be constants', node.pos);
      if (p.type && p.type !== 'dynamic' && c.t !== p.type && !(K.isNumType(c.t) && K.isNumType(p.type))) c = K.castTo(c, p.type);
      fscope.set(p.name, { kind: 'scalar', v: c.v, t: c.t });
    });
    return runBody(fn.body, fscope, ctx, node);
  }
  function runBody(body, scope, ctx, node) {
    const stmts = body.stmts;
    for (let k = 0; k < stmts.length - 1; k++) K.execLet(stmts[k], scope, ctx);
    const last = stmts[stmts.length - 1];
    if (!last || last.k !== 'expr') err('Function body must end with an expression', node && node.pos);
    return evalTabular(last.q, scope, ctx);
  }

  K.execLet = function (stmt, scope, ctx, env) {
    if (stmt.k === 'set' || stmt.k === 'declare') return;
    if (stmt.k !== 'let') err('Only let statements may precede the final expression of a function body', stmt.pos);
    const v = stmt.value;
    if (v.k === 'func') {
      const fn = { kind: 'func', params: v.params, body: v.body, scope, isTabular: false };
      fn.isTabular = funcIsTabular(fn, ctx);
      scope.set(stmt.name, fn);
      return;
    }
    if (K.isTabularNode(v, scope, ctx, env)) { scope.set(stmt.name, { kind: 'lazy', node: v, scope }); return; }
    const c = compile(v, env || makeEnv([], scope, ctx));
    scope.set(stmt.name, c.isConst ? { kind: 'scalar', v: c.v, t: c.t } : { kind: 'expr', c });
  };
  function funcIsTabular(fn, ctx) {
    const s = fn.scope.child();
    fn.params.forEach(p => s.set(p.name, p.type === 'table' ? { kind: 'table', table: tbl([], []) } : { kind: 'scalar', v: null, t: p.type || 'dynamic' }));
    const stmts = fn.body.stmts;
    for (let k = 0; k < stmts.length - 1; k++) {
      const st = stmts[k];
      if (st.k !== 'let') continue;
      if (st.value.k === 'func') s.set(st.name, { kind: 'func', params: st.value.params, body: st.value.body, scope: s, isTabular: false });
      else s.set(st.name, K.isTabularNode(st.value, s, ctx) ? { kind: 'lazy', node: st.value, scope: s } : { kind: 'scalar', v: null, t: 'dynamic' });
    }
    const last = stmts[stmts.length - 1];
    return !!(last && last.k === 'expr' && K.isTabularNode(last.q, s, ctx));
  }

  // ===================================================================== sources
  function evalDatatable(node, scope, ctx) {
    const cols = node.cols;
    if (!cols.length) err('datatable requires at least one column', node.pos);
    if (node.vals.length % cols.length) err('datatable: number of values (' + node.vals.length + ') is not a multiple of the number of columns (' + cols.length + ')', node.pos);
    const env = makeEnv([], scope, ctx);
    const rows = [];
    for (let i = 0; i < node.vals.length; i += cols.length) {
      const row = [];
      for (let j = 0; j < cols.length; j++) {
        let c = compile(node.vals[i + j], env);
        if (!c.isConst) err('datatable values must be constants', node.vals[i + j].pos);
        if (c.t !== cols[j].type) c = K.castTo(c, cols[j].type);
        row.push(c.v === null && cols[j].type === 'string' ? '' : c.v);
      }
      rows.push(row);
    }
    return tbl(cols.map(c => ({ name: c.name, type: c.type })), rows);
  }
  function evalRange(node, scope, ctx) {
    const f = constEval(node.from, scope, ctx, 'range start'), t = constEval(node.to, scope, ctx, 'range end'), s = constEval(node.step, scope, ctx, 'range step');
    let type = f.t;
    if (K.isNumType(type)) type = (f.t === 'real' || t.t === 'real' || s.t === 'real') ? 'real' : 'long';
    let a = f.v, b = t.v, st = s.v;
    if (type === 'datetime' && t.t !== 'datetime') err('range: "to" must be a datetime', node.pos);
    if (isNull(a) || isNull(b) || isNull(st) || st === 0) err('range: invalid bounds or step', node.pos);
    const rows = [];
    if (st > 0) for (let x = a, k = 0; x <= b + (type === 'real' ? 1e-12 : 0); k++, x = a + k * st) { rows.push([x]); if (rows.length > MAX_ROWS) err('range produces too many rows'); }
    else for (let x = a, k = 0; x >= b; k++, x = a + k * st) { rows.push([x]); if (rows.length > MAX_ROWS) err('range produces too many rows'); }
    return tbl([{ name: node.col, type }], rows);
  }
  function evalPrint(node, scope, ctx) {
    const env = makeEnv([{ name: '__dummy', type: 'string' }], scope, ctx);
    const cols = [], fs = [];
    const taken = new Set();
    node.items.forEach((it, k) => {
      const c = compile(it.expr, env);
      if (c.multi) { expandMulti(it, c, cols, fs, taken, null); return; }
      let name = it.name || K.exprName(it.expr) || ('print_' + k);
      name = K.uniqueName(name, taken); taken.add(name);
      cols.push({ name, type: c.t }); fs.push(c.f);
    });
    const r = ['']; const row = fs.map(f => f(r, 0, [r]));
    return tbl(cols, [row]);
  }

  // ===================================================================== externaldata
  // KQL Local never downloads anything. Each location is resolved to a file the user chose
  // (matched by full URL, URL without query string, or file name), or decoded from a data: URL.
  const extKey = (u) => String(u).trim();
  K.externalKeys = function (url) {
    const u = extKey(url);
    const noQuery = u.split(/[?#]/)[0];
    let name = noQuery.replace(/^.*[\\/]/, '');
    try { name = decodeURIComponent(name); } catch (e) { /* keep raw */ }
    return { url: u, noQuery, name: name.toLowerCase() };
  };
  function decodeDataUrl(u) {
    const m = /^data:([^,]*?)(;base64)?,(.*)$/is.exec(u);
    if (!m) return null;
    if (m[2]) { const b = K.b64dec(m[3]); return b ? new TextDecoder().decode(b) : null; }
    try { return decodeURIComponent(m[3]); } catch (e) { return m[3]; }
  }
  function resolveExternal(url, ctx) {
    if (/^data:/i.test(url)) { const t = decodeDataUrl(url); if (t !== null) return t; }
    const ext = ctx.external;
    if (!ext) return null;
    const k = K.externalKeys(url);
    for (const key of [k.url, k.noQuery, 'name:' + k.name]) if (ext.has(key)) return ext.get(key).text;
    return null;
  }
  function evalExternalData(node, ctx) {
    const missing = [];
    const texts = node.urls.map(u => { const t = resolveExternal(u, ctx); if (t === null) missing.push(u); return t; });
    if (missing.length) {
      const names = missing.map(u => K.externalKeys(u).name || u);
      const e = new K.KqlError('externaldata needs ' + (names.length === 1 ? 'the file "' + names[0] + '"' : names.length + ' files (' + names.join(', ') + ')') +
        '. KQL Local never downloads anything, so download ' + (names.length === 1 ? 'it' : 'them') + ' yourself and choose ' + (names.length === 1 ? 'it' : 'them') + ' here; the query then runs on your copy.', node.pos);
      e.code = 'EXTERNALDATA_MISSING';
      e.missing = missing;
      throw e;
    }
    const p = node.props;
    const fmt = String(p.format || p.Format || 'csv').toLowerCase();
    const ignoreFirst = p.ignoreFirstRecord === true || String(p.ignoreFirstRecord).toLowerCase() === 'true';
    const cols = node.cols;
    const conv = (v, t) => {
      if (v === undefined || v === null) return nullFor(t);
      if (t === 'string') return typeof v === 'string' ? v : K.dynToString(v);
      if (t === 'dynamic') return typeof v === 'string' ? K.parseJsonValue(v) : v;
      if (typeof v === 'string') { const s = v.trim(); if (s === '') return null; return K.castDynamic(s, t); }
      return K.castDynamic(v, t);
    };
    const rows = [];
    const DELIM = { csv: ',', tsv: '\t', tsve: '\t', psv: '|', scsv: ';', sohsv: '\u0001' };
    let mapping = null;
    if (p.ingestionMapping) {
      try { mapping = JSON.parse(String(p.ingestionMapping)); } catch (e) { err('externaldata: ingestionMapping is not valid JSON', node.pos); }
    }
    for (const text0 of texts) {
      const text = text0.replace(/^\uFEFF/, '');
      if (DELIM[fmt]) {
        let first = true;
        const parser = new K.CsvParser(DELIM[fmt], (rec) => {
          if (first) { first = false; if (ignoreFirst) return; }
          rows.push(cols.map((c, i) => conv(rec[i], c.type)));
        });
        parser.push(text); parser.end();
      } else if (fmt === 'txt') {
        const lines = text.split(/\r?\n/);
        lines.forEach((l, i) => { if (l === '' || (ignoreFirst && i === 0)) return; rows.push(cols.map((c, j) => j === 0 ? conv(l, c.type) : nullFor(c.type))); });
      } else if (fmt === 'raw') {
        rows.push(cols.map((c, j) => j === 0 ? conv(text, c.type) : nullFor(c.type)));
      } else if (fmt === 'json' || fmt === 'multijson' || fmt === 'singlejson') {
        let items;
        try { const v = JSON.parse(text); items = Array.isArray(v) && fmt !== 'singlejson' ? v : [v]; }
        catch (e) { items = text.split(/\r?\n/).filter(l => l.trim()).map(l => { try { return JSON.parse(l); } catch (x) { err('externaldata: the file is not valid JSON (' + x.message + ')', node.pos); } }); }
        for (const o of items) {
          if (mapping) rows.push(cols.map(c => { const m = mapping.find(x => (x.Column || x.column) === c.name); if (!m) return nullFor(c.type); const path = (m.Properties || m.properties || {}).Path || (m.Properties || m.properties || {}).path; let v = o; if (path) for (const st of K.jsonPath(path, node.pos)) { v = K.dynGet(v, st); if (v === null) break; } else v = o; return conv(v, c.type); }));
          else rows.push(cols.map(c => conv(o && typeof o === 'object' ? o[c.name] : (cols.length === 1 ? o : null), c.type)));
        }
      } else if (fmt === 'w3clogfile') {
        const t = K.parseLogText(text, 'x.log', { format: 'w3c' }).tables[0];
        for (const r of t.rows) rows.push(cols.map(c => { const i = t.columns.findIndex(x => x.name === c.name); return i < 0 ? nullFor(c.type) : conv(K.convert(r[i], t.columns[i].type, 'dynamic'), c.type); }));
      } else err('externaldata: format "' + fmt + '" is not supported here (supported: csv, tsv, psv, scsv, sohsv, txt, raw, json, multijson, w3clogfile)', node.pos);
    }
    return tbl(cols.map(c => ({ name: c.name, type: c.type })), rows);
  }

  // ===================================================================== union / search
  function evalUnion(node, piped, scope, ctx) {
    const parts = [];
    if (piped) parts.push({ name: 'union_arg0', t: piped });
    node.tables.forEach((tn, k) => {
      if (tn.k === 'tablepat') {
        const rx = wildcardRx(tn.pat);
        const names = Array.from(ctx.db.keys()).filter(n => rx.test(n)).sort();
        if (!names.length && !node.opts.isfuzzy) err('union: no tables match "' + tn.pat + '"', tn.pos);
        for (const n of names) parts.push({ name: n, t: ctx.db.get(n) });
        return;
      }
      const t = evalTabular(tn, scope, ctx);
      parts.push({ name: tn.k === 'col' ? tn.name : 'union_arg' + (parts.length), t });
    });
    return unionTables(parts, node.opts, node);
  }
  function unionTables(parts, opts, node) {
    const kind = (opts.kind || 'outer').toLowerCase();
    const withsource = opts.withsource || null;
    let cols;
    if (kind === 'inner') {
      cols = parts.length ? parts[0].t.columns.filter(c => parts.every(p => p.t.columns.some(d => d.name === c.name && d.type === c.type))) : [];
      cols = cols.map(c => ({ name: c.name, type: c.type }));
    } else {
      // name -> set of types (in order of appearance)
      const order = [], types = new Map();
      for (const p of parts) for (const c of p.t.columns) {
        if (!types.has(c.name)) { types.set(c.name, []); order.push(c.name); }
        const ts = types.get(c.name); if (!ts.includes(c.type)) ts.push(c.type);
      }
      cols = [];
      for (const n of order) { const ts = types.get(n); if (ts.length === 1) cols.push({ name: n, type: ts[0], src: n, st: ts[0] }); else for (const t of ts) cols.push({ name: n + '_' + t, type: t, src: n, st: t }); }
    }
    const outCols = (withsource ? [{ name: withsource, type: 'string' }] : []).concat(cols.map(c => ({ name: c.name, type: c.type })));
    const rows = [];
    for (const p of parts) {
      const map = cols.map(c => { const idx = p.t.columns.findIndex(d => d.name === (c.src || c.name) && d.type === (c.st || c.type)); return idx; });
      const nulls = cols.map(c => nullFor(c.type));
      for (const r of p.t.rows) {
        const nr = withsource ? [p.name] : [];
        for (let k = 0; k < map.length; k++) nr.push(map[k] >= 0 ? r[map[k]] : nulls[k]);
        rows.push(nr);
      }
    }
    return tbl(outCols, rows);
  }
  function evalSearch(node, piped, scope, ctx) {
    let parts;
    if (piped) parts = [{ name: null, t: piped }];
    else if (node.tables) parts = node.tables.flatMap(tn => {
      if (tn.k === 'tablepat') { const rx = wildcardRx(tn.pat); return Array.from(ctx.db.keys()).filter(n => rx.test(n)).map(n => ({ name: n, t: ctx.db.get(n) })); }
      return [{ name: tn.name, t: resolveTable(tn.name, scope, ctx, tn.pos) }];
    });
    else parts = Array.from(ctx.db.keys()).map(n => ({ name: n, t: ctx.db.get(n) }));
    const cs = (node.opts.kind || '').toLowerCase() === 'case_sensitive';
    const results = [];
    for (const p of parts) {
      const env = makeEnv(p.t.columns, scope, ctx, { search: true, searchCs: cs });
      let pred;
      try { pred = K.asBool(compile(node.pred, env), node.pred.pos).f; }
      catch (e) { if (parts.length > 1 && /resolve/.test(e.message)) continue; throw e; }
      const rows = p.t.rows.filter((r, i, rs) => pred(r, i, rs) === true);
      results.push({ name: p.name, t: tbl(p.t.columns, rows) });
    }
    if (piped) return results[0].t;
    return unionTables(results, { kind: 'outer', withsource: '$table' }, node);
  }

  // ===================================================================== operators
  function applyOp(t, op, scope, ctx) {
    switch (op.op) {
      case 'where': {
        const env = makeEnv(t.columns, scope, ctx);
        const p = K.asBool(compile(op.pred, env), op.pred.pos);
        if (p.isConst) return p.v === true ? t : tbl(t.columns, []);
        const f = p.f, rows = t.rows, out = [];
        for (let i = 0; i < rows.length; i++) if (f(rows[i], i, rows) === true) out.push(rows[i]);
        return tbl(t.columns, out);
      }
      case 'extend': return doExtend(t, op.items, scope, ctx);
      case 'serialize': return op.items.length ? doExtend(t, op.items, scope, ctx) : t;
      case 'project': return doProject(t, op.items, scope, ctx);
      case 'project-away': case 'project-keep': {
        const keep = op.op === 'project-keep';
        const rxs = op.pats.map(p => {
          if (p.indexOf('*') < 0 && !t.columns.some(c => c.name === p)) err(op.op + ': column "' + p + '" does not exist', op.pos);
          return wildcardRx(p);
        });
        const idxs = [];
        t.columns.forEach((c, i) => { const m = rxs.some(rx => rx.test(c.name)); if (m === keep) idxs.push(i); });
        return pick(t, idxs);
      }
      case 'project-rename': {
        const cols = t.columns.map(c => ({ name: c.name, type: c.type }));
        for (const it of op.items) {
          const idx = cols.findIndex(c => c.name === it.from);
          if (idx < 0) err('project-rename: column "' + it.from + '" does not exist', op.pos);
          cols[idx].name = it.to;
        }
        return tbl(cols, t.rows);
      }
      case 'project-reorder': {
        const used = new Set(), idxs = [];
        for (const it of op.items) {
          const rx = wildcardRx(it.pat);
          let m = t.columns.map((c, i) => i).filter(i => !used.has(i) && rx.test(t.columns[i].name));
          if (it.dir === 'asc' || it.dir === 'granny-asc') m.sort((a, b) => t.columns[a].name < t.columns[b].name ? -1 : 1);
          if (it.dir === 'desc' || it.dir === 'granny-desc') m.sort((a, b) => t.columns[a].name > t.columns[b].name ? -1 : 1);
          m.forEach(i => { used.add(i); idxs.push(i); });
        }
        t.columns.forEach((c, i) => { if (!used.has(i)) idxs.push(i); });
        return pick(t, idxs);
      }
      case 'summarize': return doSummarize(t, op, scope, ctx);
      case 'count': return tbl([{ name: op.as || 'Count', type: 'long' }], [[t.rows.length]]);
      case 'take': {
        const n = constEval(op.n, scope, ctx, 'take count').v;
        return tbl(t.columns, t.rows.slice(0, Math.max(0, n)));
      }
      case 'top': {
        const n = Math.max(0, constEval(op.n, scope, ctx, 'top count').v);
        return tbl(t.columns, sortRows(t, op.by, scope, ctx, n));
      }
      case 'sort': return tbl(t.columns, sortRows(t, op.by, scope, ctx));
      case 'distinct': {
        if (op.star) return doDistinct(t, t.columns.map((c, i) => i));
        const p = doProject(t, op.items, scope, ctx);
        return doDistinct(p, p.columns.map((c, i) => i));
      }
      case 'join': return doJoin(t, evalTabular(op.right, scope, ctx), op, ctx);
      case 'lookup': return doLookup(t, evalTabular(op.right, scope, ctx), op, ctx);
      case 'union': return evalUnion(op.union, t, scope, ctx);
      case 'mv-expand': return doMvExpand(t, op, scope, ctx);
      case 'mv-apply': return doMvApply(t, op, scope, ctx);
      case 'parse': case 'parse-where': return doParse(t, op, scope, ctx);
      case 'parse-kv': return doParseKv(t, op, scope, ctx);
      case 'make-series': return doMakeSeries(t, op, scope, ctx);
      case 'render': return tbl(t.columns, t.rows, { render: { type: op.type, props: op.props } });
      case 'getschema': return tbl([{ name: 'ColumnName', type: 'string' }, { name: 'ColumnOrdinal', type: 'int' }, { name: 'DataType', type: 'string' }, { name: 'ColumnType', type: 'string' }],
        t.columns.map((c, i) => [c.name, i, K.CLR[c.type] || 'System.Object', c.type]));
      case 'sample': {
        const n = constEval(op.n, scope, ctx, 'sample count').v;
        const rows = t.rows.slice();
        const m = Math.min(n, rows.length);
        for (let i = 0; i < m; i++) { const j = i + Math.floor(Math.random() * (rows.length - i)); const x = rows[i]; rows[i] = rows[j]; rows[j] = x; }
        return tbl(t.columns, rows.slice(0, m));
      }
      case 'sample-distinct': {
        const n = constEval(op.n, scope, ctx, 'sample count').v;
        const env = makeEnv(t.columns, scope, ctx);
        const c = compile(op.col, env);
        const seen = new Map();
        t.rows.forEach((r, i) => { const v = c.f(r, i, t.rows); const k = K.groupKey(v); if (!seen.has(k)) seen.set(k, v); });
        const vals = Array.from(seen.values());
        for (let i = vals.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const x = vals[i]; vals[i] = vals[j]; vals[j] = x; }
        return tbl([{ name: c.name || K.exprName(op.col) || 'Column1', type: c.t }], vals.slice(0, n).map(v => [v]));
      }
      case 'as': scope.set(op.name, { kind: 'table', table: t }); return t;
      case 'invoke': {
        const fn = scope.get(op.call.name);
        if (!fn || fn.kind !== 'func') err('invoke: "' + op.call.name + '" is not a function defined with let', op.pos);
        return callTabularFunc(fn, op.call, scope, ctx, t);
      }
      case 'evaluate': return doEvaluate(t, op, scope, ctx);
      case 'search': return evalSearch(op.search, t, scope, ctx);
      case 'top-nested': return doTopNested(t, op, scope, ctx);
      case 'top-hitters': {
        const n = constEval(op.n, scope, ctx).v;
        const env = makeEnv(t.columns, scope, ctx);
        const c = compile(op.col, env), w = op.by ? K.asNumber(compile(op.by, env)) : null;
        const m = new Map();
        t.rows.forEach((r, i) => { const v = c.f(r, i, t.rows); const k = K.groupKey(v); const e = m.get(k) || { v, n: 0 }; e.n += w ? (w.f(r, i, t.rows) || 0) : 1; m.set(k, e); });
        const arr = Array.from(m.values()).sort((a, b) => b.n - a.n).slice(0, n);
        const nm = c.name || K.exprName(op.col) || 'Column1';
        return tbl([{ name: nm, type: c.t }, { name: (w ? 'approximate_sum_' : 'approximate_count_') + nm, type: w ? 'real' : 'long' }], arr.map(e => [e.v, e.n]));
      }
      case 'facet': {
        const outs = [];
        for (const col of op.cols) {
          const s = doSummarize(t, { aggs: [{ name: 'count_', expr: { k: 'call', name: 'count', args: [] } }], by: [{ name: null, expr: { k: 'col', name: col, pos: op.pos } }], opts: {} }, scope, ctx);
          outs.push({ name: col, table: tbl(s.columns, s.rows.sort((a, b) => b[1] - a[1])) });
        }
        if (op.sub) outs.push({ name: 'with', table: applyOps(t, op.sub, scope, ctx) });
        return { multi: outs, multiOp: 'facet', columns: [], rows: [] };
      }
      case 'fork': {
        const outs = op.subs.map((s, k) => ({ name: s.name || ('GenericResult' + (k ? k : '')), table: applyOps(t, s.ops, scope, ctx) }));
        return { multi: outs, multiOp: 'fork', columns: [], rows: [] };
      }
      case 'partition': {
        const ci = K.colIndex(t, op.col);
        if (ci < 0) err('partition: column "' + op.col + '" does not exist', op.pos);
        const groups = new Map();
        for (const r of t.rows) { const k = K.groupKey(r[ci]); let g = groups.get(k); if (!g) { g = []; groups.set(k, g); } g.push(r); }
        const parts = [];
        for (const rows of groups.values()) parts.push({ name: '', t: applyOps(tbl(t.columns, rows), op.ops, scope, ctx) });
        if (!parts.length) return applyOps(tbl(t.columns, []), op.ops, scope, ctx);
        return unionTables(parts, { kind: 'outer' }, op);
      }
      case 'consume': return tbl([], []);
      case 'scan': return doScan(t, op, scope, ctx);
    }
    err('Operator "' + op.op + '" is not implemented', op.pos);
  }
  K.applyOp = applyOp;
  function applyOps(t, ops, scope, ctx) { for (const op of ops) t = applyOp(t, op, scope, ctx); return t; }
  K.applyOps = applyOps;

  function pick(t, idxs) {
    return tbl(idxs.map(i => ({ name: t.columns[i].name, type: t.columns[i].type })), t.rows.map(r => idxs.map(i => r[i])), t.render ? { render: t.render } : null);
  }

  // multi-column functions (series_stats, series_fit_line, series_decompose_anomalies...)
  function expandMulti(item, c, cols, fs, taken, replaceIdx) {
    const fields = K.MULTI_COLS[c.multi];
    const argName = item.expr.args && item.expr.args[0] ? K.exprName(item.expr.args[0]) : '';
    const base = c.multi + (argName ? '_' + argName : '');
    const names = item.names || (item.name ? fields.map(f => item.name + '_' + f) : fields.map(f => base + '_' + f));
    const f = c.f;
    names.forEach((n, k) => {
      if (k >= fields.length) return;
      const field = fields[k];
      const type = K.MULTI_TYPES[field] || 'dynamic';
      const nm = taken.has(n) && replaceIdx ? n : K.uniqueName(n, taken);
      const g = (r, i, rows) => { const o = f(r, i, rows); return o ? (o[field] === undefined ? null : o[field]) : null; };
      if (replaceIdx && taken.has(nm)) { const idx = cols.findIndex(cc => cc.name === nm); cols[idx] = { name: nm, type }; fs.push({ idx, f: g }); }
      else { taken.add(nm); cols.push({ name: nm, type }); fs.push(replaceIdx ? { idx: cols.length - 1, f: g } : g); }
    });
  }

  function doExtend(t, items, scope, ctx) {
    let cols = t.columns.map(c => ({ name: c.name, type: c.type }));
    const taken = new Set(cols.map(c => c.name));
    const evals = [];
    for (const it of items) {
      const env = makeEnv(cols, scope, ctx);
      const c = compile(it.expr, env);
      if (c.isType || c.isStar) err('Invalid expression in extend', it.pos);
      if (c.multi || it.names) {
        if (!c.multi) err('Tuple assignment requires a function that returns multiple columns (series_stats, series_fit_line, series_decompose_anomalies...)', it.pos);
        expandMulti(it, c, cols, evals, taken, true);
        continue;
      }
      let name = it.name;
      if (!name) {
        name = K.exprName(it.expr);
        if (it.expr.k === 'col' && taken.has(name)) { /* extend Col (no-op copy) */ }
        if (!name || (it.expr.k !== 'col' && it.expr.k !== 'member' && it.expr.k !== 'index')) name = nextColName(taken);
      }
      let idx = cols.findIndex(cc => cc.name === name);
      if (idx >= 0) cols[idx] = { name, type: c.t };
      else { cols.push({ name, type: c.t }); taken.add(name); idx = cols.length - 1; }
      evals.push({ idx, f: c.f });
    }
    const src = t.rows, n = cols.length;
    const out = new Array(src.length);
    for (let i = 0; i < src.length; i++) {
      const nr = src[i].slice(); nr.length = n;
      for (let k = 0; k < evals.length; k++) { const e = evals[k]; const v = e.f(nr, i, src); nr[e.idx] = v === undefined ? null : v; }
      out[i] = nr;
    }
    return tbl(cols, out);
  }

  function doProject(t, items, scope, ctx) {
    const env = makeEnv(t.columns, scope, ctx);
    const cols = [], fs = [];
    const taken = new Set();
    for (const it of items) {
      if (it.expr.k === 'star' && !it.name) { t.columns.forEach((c, i) => { const nm = K.uniqueName(c.name, taken); taken.add(nm); cols.push({ name: nm, type: c.type }); fs.push((r) => r[i]); }); continue; }
      const c = compile(it.expr, env);
      if (c.multi || it.names) { expandMulti(it, c, cols, fs, taken, null); continue; }
      let name = it.name;
      if (!name) {
        if (it.expr.k === 'col' || it.expr.k === 'member' || it.expr.k === 'index') name = K.exprName(it.expr);
        if (!name) name = nextColName(taken);
      }
      if (taken.has(name)) { if (it.name) err('Duplicate column name "' + name + '" in project', it.pos); name = K.uniqueName(name, taken); }
      taken.add(name);
      cols.push({ name, type: c.t });
      fs.push(c.colIdx !== undefined ? ((ix) => (r) => r[ix])(c.colIdx) : c.f);
    }
    const src = t.rows, out = new Array(src.length), m = fs.length;
    for (let i = 0; i < src.length; i++) { const r = src[i], nr = new Array(m); for (let k = 0; k < m; k++) { const v = fs[k](r, i, src); nr[k] = v === undefined ? null : v; } out[i] = nr; }
    return tbl(cols, out);
  }

  function doDistinct(t, idxs) {
    const seen = new Set(), out = [];
    for (const r of t.rows) {
      const key = idxs.length === 1 ? K.groupKey(r[idxs[0]]) : idxs.map(i => typeTag(r[i])).join('\u0001');
      if (seen.has(key)) continue;
      seen.add(key); out.push(idxs.map(i => r[i]));
    }
    return tbl(idxs.map(i => ({ name: t.columns[i].name, type: t.columns[i].type })), out);
  }
  const typeTag = (v) => v === null || v === undefined ? 'z' : typeof v === 'string' ? 's' + v : typeof v === 'number' ? 'n' + v : typeof v === 'boolean' ? 'b' + v : 'j' + K.dynToJson(v);
  K.typeTag = typeTag;

  // ----------------------------------------------------------------- sort
  function sortRows(t, by, scope, ctx, limit) {
    const env = makeEnv(t.columns, scope, ctx);
    const keys = by.map(b => {
      const c = compile(b.expr, env);
      const desc = b.dir === 'desc';
      const nullsFirst = b.nulls ? b.nulls === 'first' : !desc;
      return { f: c.f, desc, nullsFirst, str: c.t === 'string' || c.t === 'guid', dyn: c.t === 'dynamic' };
    });
    const rows = t.rows;
    const cmp = (a, b) => {
      for (let j = 0; j < keys.length; j++) {
        const kk = keys[j];
        let x = a.k[j], y = b.k[j];
        const nx = x === null || x === undefined || (typeof x === 'number' && Number.isNaN(x));
        const ny = y === null || y === undefined || (typeof y === 'number' && Number.isNaN(y));
        if (nx || ny) { if (nx && ny) continue; return (nx ? -1 : 1) * (kk.nullsFirst ? 1 : -1); }
        let c;
        if (kk.dyn) c = K.cmpValues(x, y); else c = x < y ? -1 : x > y ? 1 : 0;
        if (c !== 0) return kk.desc ? -c : c;
      }
      return a.i - b.i;
    };
    const nk = keys.length;
    const decorate = (r, i) => { const k = new Array(nk); for (let j = 0; j < nk; j++) k[j] = keys[j].f(r, i, rows); return { r, i, k }; };
    if (limit !== undefined && limit < rows.length && limit <= 10000) {
      // bounded selection: keep the best `limit` rows in a sorted buffer (O(n log k))
      const best = [];
      for (let i = 0; i < rows.length; i++) {
        const d = decorate(rows[i], i);
        if (best.length === limit && cmp(d, best[limit - 1]) >= 0) continue;
        let lo = 0, hi = best.length;
        while (lo < hi) { const mid = (lo + hi) >> 1; if (cmp(best[mid], d) <= 0) lo = mid + 1; else hi = mid; }
        best.splice(lo, 0, d);
        if (best.length > limit) best.pop();
      }
      return best.map(d => d.r);
    }
    const dec = rows.map(decorate);
    dec.sort(cmp);
    const out = dec.map(d => d.r);
    return limit !== undefined ? out.slice(0, limit) : out;
  }

  // ----------------------------------------------------------------- summarize
  function doSummarize(t, op, scope, ctx) {
    const env = makeEnv(t.columns, scope, ctx);
    const taken = new Set();
    const keys = op.by.map((b) => {
      const c = compile(b.expr, env);
      if (c.isStar) err('summarize by * is not supported; list the columns', b.pos);
      let name = b.name || K.exprName(b.expr);
      if (!name) name = nextColName(taken);
      name = K.uniqueName(name, taken); taken.add(name);
      return { f: c.f, name, t: c.t };
    });
    const slots = [];
    const outs = [];
    const register = (node) => {
      const spec = K.AGG[node.name];
      if (node.args.length < spec.min || node.args.length > spec.max) err('Aggregation "' + node.name + '" expects ' + spec.min + (spec.max !== spec.min ? '..' + spec.max : '') + ' argument(s)', node.pos);
      const args = node.args.map(x => x.k === 'star' ? { isStar: true, t: 'dynamic', f: () => null } : compile(x, env));
      const inst = spec.make(args, env, node);
      slots.push(inst);
      const k = slots.length - 1;
      return { f: (sv) => sv[k], t: inst.t };
    };
    const postEnv = makeEnv([], scope, ctx, { agg: register });
    const byNames = new Set(keys.map(k => k.name));
    for (const a of op.aggs) {
      const e = a.expr;
      if (e.k === 'call' && (K.MULTI_AGG.has(e.name) || (e.name === 'take_any' || e.name === 'any') && (e.args.length > 1 || (e.args[0] && e.args[0].k === 'star'))) && !(scope.get(e.name) && scope.get(e.name).kind === 'func')) {
        multiAgg(e, a, env, slots, outs, taken, byNames, t);
        continue;
      }
      const post = compile(e, postEnv);
      let name = a.name;
      if (!name) name = (e.k === 'call' && K.AGG[e.name]) ? K.aggName(e) : nextColName(taken);
      name = K.uniqueName(name, taken); taken.add(name);
      outs.push({ name, t: post.t, f: post.f });
    }
    // grouping
    const groups = new Map();
    const rows = t.rows, nk = keys.length, ns = slots.length;
    const kf = keys.map(k => k.f);
    const getGroup = (kv, key) => {
      let g = groups.get(key);
      if (!g) { g = { kv, st: new Array(ns) }; for (let s = 0; s < ns; s++) g.st[s] = slots[s].init(); groups.set(key, g); }
      return g;
    };
    if (nk === 0) getGroup([], '');
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      let g;
      if (nk === 0) g = groups.get('');
      else if (nk === 1) { const v = kf[0](r, i, rows); g = getGroup([v], K.groupKey(v)); }
      else { const kv = new Array(nk); let key = ''; for (let k = 0; k < nk; k++) { kv[k] = kf[k](r, i, rows); key += typeTag(kv[k]) + '\u0001'; } g = getGroup(kv, key); }
      const st = g.st;
      for (let s = 0; s < ns; s++) slots[s].add(st[s], r, i, rows);
    }
    const cols = keys.map(k => ({ name: k.name, type: k.t }));
    for (const o of outs) { if (o.cols) o.cols.forEach(c => cols.push(c)); else cols.push({ name: o.name, type: o.t }); }
    const out = [];
    for (const g of groups.values()) {
      const sv = new Array(ns);
      for (let s = 0; s < ns; s++) sv[s] = slots[s].result(g.st[s]);
      const row = g.kv.map((v, k) => v === undefined ? null : (v === null && keys[k].t === 'string' ? '' : v));
      for (const o of outs) {
        if (o.multiVals) { const vals = o.multiVals(sv); for (const v of vals) row.push(v === undefined ? null : v); }
        else { const v = o.f(sv, 0, null); row.push(v === undefined ? null : v); }
      }
      out.push(row);
    }
    return tbl(cols, out);
  }

  function multiAgg(e, a, env, slots, outs, taken, byNames, t) {
    const name = e.name;
    if (name === 'arg_max' || name === 'arg_min') {
      if (!e.args.length) err(name + '() expects at least one argument', e.pos);
      const isMax = name === 'arg_max';
      const key = compile(e.args[0], env);
      const keyName = a.name || K.exprName(e.args[0]) || ((isMax ? 'max_' : 'min_'));
      let extra = [];
      const rest = e.args.slice(1);
      if (rest.some(x => x.k === 'star')) {
        const keyCol = e.args[0].k === 'col' ? e.args[0].name : null;
        t.columns.forEach((c, i) => { if (byNames.has(c.name) || c.name === keyCol) return; extra.push({ name: c.name, t: c.type, f: (r) => r[i] }); });
        rest.filter(x => x.k !== 'star').forEach(x => { const c = compile(x, env); extra.push({ name: x.argName || K.exprName(x) || 'Column', t: c.t, f: c.f }); });
      } else extra = rest.map(x => { const c = compile(x, env); return { name: x.argName || K.exprName(x) || nextColName(taken), t: c.t, f: c.f }; });
      const kf = key.f, cmp = K.cmpValues;
      slots.push({ t: 'dynamic', init: () => [null, null, 0], add: (s, r, i, rows) => {
        const v = kf(r, i, rows); if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) { if (s[1] === null) { s[1] = r; s[3] = i; s[4] = rows; } return; }
        if (s[0] === null || (isMax ? cmp(v, s[0]) > 0 : cmp(v, s[0]) < 0)) { s[0] = v; s[1] = r; s[3] = i; s[4] = rows; }
      }, result: (s) => s });
      const k = slots.length - 1;
      const cols = [{ name: K.uniqueName(keyName, taken), type: key.t }];
      taken.add(cols[0].name);
      extra.forEach(x => { const nm = K.uniqueName(x.name, taken); taken.add(nm); cols.push({ name: nm, type: x.t }); });
      outs.push({ cols, multiVals: (sv) => { const s = sv[k]; const vals = [s[0] === null && key.t === 'string' ? '' : s[0]]; extra.forEach(x => vals.push(s[1] ? x.f(s[1], s[3], s[4]) : nullFor(x.t))); return vals; } });
      return;
    }
    if (name === 'take_any' || name === 'any') {
      const items = [];
      e.args.forEach(x => { if (x.k === 'star') t.columns.forEach((c, i) => { if (!byNames.has(c.name)) items.push({ name: c.name, t: c.type, f: (r) => r[i] }); }); else { const c = compile(x, env); items.push({ name: K.exprName(x) || nextColName(taken), t: c.t, f: c.f }); } });
      slots.push({ t: 'dynamic', init: () => [null], add: (s, r) => { if (s[0] === null) s[0] = r; }, result: (s) => s[0] });
      const k = slots.length - 1;
      const cols = items.map(x => { const nm = K.uniqueName(x.name, taken); taken.add(nm); return { name: nm, type: x.t }; });
      outs.push({ cols, multiVals: (sv) => items.map(x => sv[k] ? x.f(sv[k], 0, null) : nullFor(x.t)) });
      return;
    }
    // percentiles(x, p1, p2...) / percentilesw(x, w, p1...)
    const weighted = name === 'percentilesw';
    const x = compile(e.args[0], env), xf = (K.isNumType(x.t) || x.t === 'datetime' || x.t === 'timespan') ? x.f : K.asNumber(x).f;
    const wf = weighted ? K.asNumber(compile(e.args[1], env)).f : null;
    const ps = e.args.slice(weighted ? 2 : 1).map(p => { const c = compile(p, env); if (!c.isConst) err('percentiles(): percentages must be constants', p.pos); return c.v; });
    const base = K.exprName(e.args[0]) || '';
    slots.push({ t: 'dynamic', init: () => [], add: (s, r, i, rows) => { const v = xf(r, i, rows); if (v === null || v === undefined || Number.isNaN(v)) return; s.push(weighted ? [v, wf(r, i, rows) || 0] : v); }, result: (s) => s });
    const k = slots.length - 1;
    const cols = ps.map((p, j) => { let nm = a.name && ps.length === 1 ? a.name : 'percentile_' + base + '_' + String(p).replace('.', '_'); nm = K.uniqueName(nm, taken); taken.add(nm); return { name: nm, type: K.isNumType(x.t) || x.t === 'datetime' || x.t === 'timespan' ? x.t : 'real' }; });
    outs.push({ cols, multiVals: (sv) => {
      const s = sv[k];
      if (!weighted) { s.sort((p, q) => p - q); return ps.map(p => K.pct(s, p)); }
      s.sort((p, q) => p[0] - q[0]);
      const tot = s.reduce((acc, z) => acc + z[1], 0);
      return ps.map(p => { const target = Math.ceil(p / 100 * tot) || 1; let c = 0; for (const z of s) { c += z[1]; if (c >= target) return z[0]; } return s.length ? s[s.length - 1][0] : null; });
    } });
  }

  // ----------------------------------------------------------------- join / lookup
  function joinKeys(L, R, on, op, ctx) {
    return on.map(k => {
      const li = K.colIndex(L, k.l), ri = K.colIndex(R, k.r);
      if (li < 0) err('join: left side has no column "' + k.l + '"', op.pos);
      if (ri < 0) err('join: right side has no column "' + k.r + '"', op.pos);
      const lt = L.columns[li].type, rt = R.columns[ri].type;
      let lc = null, rc = null;
      if (lt !== rt && !(K.isNumType(lt) && K.isNumType(rt))) {
        if (ctx && ctx.warnings) ctx.warnings.push({ msg: 'join key "' + k.l + '" (' + lt + ') and "' + k.r + '" (' + rt + ') have different types; compared as strings (ADX would reject this)', pos: op.pos });
        lc = K.stringifier(lt); rc = K.stringifier(rt);
      }
      return { li, ri, lc, rc };
    });
  }
  const keyOf = (r, keys, side) => {
    if (keys.length === 1) { const k = keys[0]; let v = r[side ? k.ri : k.li]; const cv = side ? k.rc : k.lc; if (cv) v = cv(v); if (v === null || v === undefined) return null; return typeTag(v); }
    let s = '';
    for (const k of keys) { let v = r[side ? k.ri : k.li]; const cv = side ? k.rc : k.lc; if (cv) v = cv(v); if (v === null || v === undefined) return null; s += typeTag(v) + '\u0001'; }
    return s;
  };
  function doJoin(L, R, op, ctx) {
    const kind = op.kind === 'anti' || op.kind === 'leftantisemi' ? 'leftanti' : op.kind === 'rightantisemi' ? 'rightanti' : op.kind;
    const valid = ['innerunique', 'inner', 'leftouter', 'rightouter', 'fullouter', 'leftsemi', 'leftanti', 'rightsemi', 'rightanti'];
    if (!valid.includes(kind)) err('Unknown join kind "' + op.kind + '"', op.pos);
    const keys = joinKeys(L, R, op.on, op, ctx);
    const index = new Map();
    R.rows.forEach((r, j) => { const k = keyOf(r, keys, 1); if (k === null) return; let a = index.get(k); if (!a) { a = []; index.set(k, a); } a.push(j); });
    if (kind === 'leftsemi' || kind === 'leftanti') {
      const want = kind === 'leftsemi';
      return tbl(L.columns, L.rows.filter(r => { const k = keyOf(r, keys, 0); return (k !== null && index.has(k)) === want; }));
    }
    if (kind === 'rightsemi' || kind === 'rightanti') {
      const lk = new Set(); L.rows.forEach(r => { const k = keyOf(r, keys, 0); if (k !== null) lk.add(k); });
      const want = kind === 'rightsemi';
      return tbl(R.columns, R.rows.filter(r => { const k = keyOf(r, keys, 1); return (k !== null && lk.has(k)) === want; }));
    }
    // output schema
    const taken = new Set(L.columns.map(c => c.name));
    const rcols = R.columns.map(c => { const nm = K.uniqueName(c.name, taken); taken.add(nm); return { name: nm, type: c.type }; });
    const cols = L.columns.map(c => ({ name: c.name, type: c.type })).concat(rcols);
    const lnull = L.columns.map(c => nullFor(c.type)), rnull = R.columns.map(c => nullFor(c.type));
    let lrows = L.rows;
    if (kind === 'innerunique') {
      const seen = new Set(); lrows = [];
      for (const r of L.rows) { const k = keyOf(r, keys, 0); if (k === null || seen.has(k)) continue; seen.add(k); lrows.push(r); }
    }
    const out = [];
    const matchedR = kind === 'rightouter' || kind === 'fullouter' ? new Uint8Array(R.rows.length) : null;
    for (const r of lrows) {
      const k = keyOf(r, keys, 0);
      const m = k === null ? null : index.get(k);
      if (m) { for (const j of m) { out.push(r.concat(R.rows[j])); if (matchedR) matchedR[j] = 1; } }
      else if (kind === 'leftouter' || kind === 'fullouter') out.push(r.concat(rnull));
    }
    if (matchedR) R.rows.forEach((r, j) => { if (!matchedR[j]) out.push(lnull.concat(r)); });
    return tbl(cols, out);
  }
  function doLookup(L, R, op, ctx) {
    const kind = op.kind;
    if (kind !== 'leftouter' && kind !== 'inner') err('lookup supports kind=leftouter or kind=inner', op.pos);
    const keys = joinKeys(L, R, op.on, op, ctx);
    const rkeyIdx = new Set(keys.filter(k => L.columns[k.li].name === R.columns[k.ri].name).map(k => k.ri));
    const index = new Map();
    R.rows.forEach((r, j) => { const k = keyOf(r, keys, 1); if (k === null) return; let a = index.get(k); if (!a) { a = []; index.set(k, a); } a.push(j); });
    const taken = new Set(L.columns.map(c => c.name));
    const ridx = [];
    const cols = L.columns.map(c => ({ name: c.name, type: c.type }));
    R.columns.forEach((c, i) => { if (rkeyIdx.has(i)) return; const nm = K.uniqueName(c.name, taken); taken.add(nm); cols.push({ name: nm, type: c.type }); ridx.push(i); });
    const rnull = ridx.map(i => nullFor(R.columns[i].type));
    const out = [];
    for (const r of L.rows) {
      const k = keyOf(r, keys, 0);
      const m = k === null ? null : index.get(k);
      if (m) for (const j of m) out.push(r.concat(ridx.map(i => R.rows[j][i])));
      else if (kind === 'leftouter') out.push(r.concat(rnull));
    }
    return tbl(cols, out);
  }

  // ----------------------------------------------------------------- mv-expand / mv-apply
  function expandValue(v, bagMode) {
    if (v === null || v === undefined) return [null];
    if (Array.isArray(v)) return v;
    if (typeof v === 'object') { const ks = Object.keys(v); return bagMode === 'array' ? ks.map(k => [k, v[k]]) : ks.map(k => ({ [k]: v[k] })); }
    if (typeof v === 'string') { const c = v.charCodeAt(0); if (c === 91 || c === 123) { try { return expandValue(JSON.parse(v), bagMode); } catch (e) { } } }
    return [v];
  }
  function mvPrepare(t, op, scope, ctx) {
    const env = makeEnv(t.columns, scope, ctx);
    return op.items.map(it => {
      const c = compile(it.expr, env);
      let name = it.name || (it.expr.k === 'col' ? it.expr.name : K.exprName(it.expr));
      if (!name) err(op.op + ': expressions must be named (Name = expression)', it.pos || op.pos);
      return { f: c.f, name, srcType: c.t, toType: it.toType, replaces: !it.name && it.expr.k === 'col' };
    });
  }
  function doMvExpand(t, op, scope, ctx) {
    const items = mvPrepare(t, op, scope, ctx);
    const bag = op.opts.bagexpansion || 'bag';
    const limit = op.limit ? constEval(op.limit, scope, ctx).v : Infinity;
    const cols = t.columns.map(c => ({ name: c.name, type: c.type }));
    const targets = items.map(it => {
      const type = it.toType || 'dynamic';
      let idx = cols.findIndex(c => c.name === it.name);
      if (idx >= 0) cols[idx] = { name: it.name, type }; else { cols.push({ name: it.name, type }); idx = cols.length - 1; }
      return idx;
    });
    let idxCol = -1;
    if (op.opts.itemindex) { cols.push({ name: op.opts.itemindex, type: 'long' }); idxCol = cols.length - 1; }
    const out = [], n = cols.length, rows = t.rows;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const lists = items.map(it => { let v = it.f(r, i, rows); if (it.srcType !== 'dynamic' && it.srcType !== 'string') return [v]; return expandValue(v, bag); });
      let m = 0; for (const l of lists) if (l.length > m) m = l.length;
      if (m > limit) m = limit;
      for (let k = 0; k < m; k++) {
        const nr = r.slice(); nr.length = n;
        items.forEach((it, j) => { const l = lists[j]; let v = k < l.length ? l[k] : null; if (v === undefined) v = null; if (it.toType) v = K.castDynamic(v, it.toType); nr[targets[j]] = v; });
        if (idxCol >= 0) nr[idxCol] = k;
        for (let q = 0; q < n; q++) if (nr[q] === undefined) nr[q] = null;
        out.push(nr);
      }
      if (out.length > MAX_ROWS) err('mv-expand produced too many rows');
    }
    return tbl(cols, out);
  }
  function doMvApply(t, op, scope, ctx) {
    const items = mvPrepare(t, op, scope, ctx);
    const bag = op.opts.bagexpansion || 'bag';
    const limit = op.limit ? constEval(op.limit, scope, ctx).v : Infinity;
    const subCols = items.map(it => ({ name: it.name, type: it.toType || 'dynamic' }));
    if (op.opts.itemindex) subCols.push({ name: op.opts.itemindex, type: 'long' });
    const proto = applyOps(tbl(subCols, []), op.ops, scope, ctx);
    const outNames = new Set(proto.columns.map(c => c.name));
    const replaced = new Set(items.filter(it => it.replaces).map(it => it.name));
    const keepIdx = [];
    t.columns.forEach((c, i) => { if (!outNames.has(c.name) && !replaced.has(c.name)) keepIdx.push(i); });
    const cols = keepIdx.map(i => ({ name: t.columns[i].name, type: t.columns[i].type })).concat(proto.columns.map(c => ({ name: c.name, type: c.type })));
    const out = [], rows = t.rows;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const lists = items.map(it => { const v = it.f(r, i, rows); if (it.srcType !== 'dynamic' && it.srcType !== 'string') return [v]; return expandValue(v, bag); });
      let m = 0; for (const l of lists) if (l.length > m) m = l.length;
      if (m > limit) m = limit;
      const sub = [];
      for (let k = 0; k < m; k++) {
        const sr = items.map((it, j) => { let v = k < lists[j].length ? lists[j][k] : null; if (v === undefined) v = null; return it.toType ? K.castDynamic(v, it.toType) : v; });
        if (op.opts.itemindex) sr.push(k);
        sub.push(sr);
      }
      const res = applyOps(tbl(subCols, sub), op.ops, scope, ctx);
      const base = keepIdx.map(q => r[q]);
      const map = proto.columns.map(c => K.colIndex(res, c.name));
      for (const rr of res.rows) out.push(base.concat(map.map(q => q >= 0 ? rr[q] : null)));
    }
    return tbl(cols, out);
  }

  // ----------------------------------------------------------------- parse / parse-kv
  const TYPE_RX = { long: '(-?\\d+)', int: '(-?\\d+)', real: '(-?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][+-]?\\d+)?|NaN|-?Infinity)', decimal: '(-?(?:\\d+\\.?\\d*|\\.\\d+))', bool: '(true|false|True|False|TRUE|FALSE|1|0)', guid: '([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})' };
  const escRx = (s) => s.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&');
  function doParse(t, op, scope, ctx) {
    const env = makeEnv(t.columns, scope, ctx);
    const src = K.asString(compile(op.src, env));
    const kind = op.kind, flags = op.flags || '';
    if (!['simple', 'regex', 'relaxed'].includes(kind)) err('parse: unknown kind "' + kind + '"', op.pos);
    const ungreedy = flags.indexOf('U') >= 0;
    const any = kind === 'regex' && flags.indexOf('s') < 0 ? '.' : '[\\s\\S]';
    let rx = '^';
    const capCols = [];
    const parts = op.parts;
    parts.forEach((p, k) => {
      const last = k === parts.length - 1;
      if (p.lit !== undefined) { rx += kind === 'regex' ? K.regex(p.lit).source : escRx(p.lit); return; }
      if (p.star) { rx += last ? any + '*' : any + '*?'; return; }
      capCols.push(p);
      const g = '(?<__c' + (capCols.length - 1) + '>';   // named groups: user regex groups can't shift captures
      if (p.type === 'string' || kind === 'relaxed' || !TYPE_RX[p.type]) {
        if (kind === 'regex') rx += ungreedy ? g + any + '*?)' : g + any + '*)';
        else rx += last ? g + any + '*)' : g + any + '*?)';
      } else rx += g + TYPE_RX[p.type].slice(1);
    });
    if (kind !== 'regex' || ungreedy) { /* end not anchored unless last element is a column */ }
    const last = parts[parts.length - 1];
    if (last && (last.col !== undefined)) rx += '$';
    let jsFlags = '';
    if (flags.indexOf('i') >= 0) jsFlags += 'i';
    if (flags.indexOf('m') >= 0) jsFlags += 'm';
    if (kind === 'regex' && flags.indexOf('s') >= 0) jsFlags += 's';
    let re;
    try { re = new RegExp(rx, jsFlags); } catch (e) { err('parse: invalid pattern (' + e.message + ')', op.pos); }
    const cols = t.columns.map(c => ({ name: c.name, type: c.type }));
    const targets = capCols.map(p => { let idx = cols.findIndex(c => c.name === p.col); if (idx >= 0) cols[idx] = { name: p.col, type: p.type }; else { cols.push({ name: p.col, type: p.type }); idx = cols.length - 1; } return idx; });
    const filter = op.op === 'parse-where';
    const out = [], n = cols.length, f = src.f, rows = t.rows;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const nr = r.slice(); nr.length = n;
      const m = re.exec(f(r, i, rows));
      let ok = !!m;
      const vals = capCols.map((p, k) => {
        if (!m) return nullFor(p.type);
        const cap = m.groups ? m.groups['__c' + k] : undefined;
        const s = cap === undefined ? '' : cap;
        if (p.type === 'string') return s;
        const v = K.castDynamic(s, p.type);
        if (v === null) { if (kind !== 'relaxed') ok = false; }
        return v;
      });
      if (!ok && filter) continue;
      capCols.forEach((p, k) => { nr[targets[k]] = ok || kind === 'relaxed' ? vals[k] : nullFor(p.type); });
      for (let q = 0; q < n; q++) if (nr[q] === undefined) nr[q] = null;
      out.push(nr);
    }
    return tbl(cols, out);
  }
  function doParseKv(t, op, scope, ctx) {
    const env = makeEnv(t.columns, scope, ctx);
    const src = K.asString(compile(op.src, env)).f;
    const p = op.props;
    const pairD = p.pair_delimiter !== undefined ? String(p.pair_delimiter) : null;
    const kvD = p.kv_delimiter !== undefined ? String(p.kv_delimiter) : null;
    const quote = p.quote !== undefined ? String(p.quote) : null;
    const escape = p.escape !== undefined ? String(p.escape) : null;
    const greedy = p.greedy === true || p.greedy === 'true';
    let rx = null;
    if (p.regex) rx = new RegExp(K.regex(String(p.regex)).source, 'g');
    const extract = (s) => {
      const out = {};
      if (rx) { rx.lastIndex = 0; let m; while ((m = rx.exec(s))) { if (m[0] === '') { rx.lastIndex++; continue; } if (m.length >= 3 && !(m[1] in out)) out[m[1]] = m[2]; } return out; }
      if (!pairD && !kvD) {
        // auto mode: key=value or key:value separated by spaces, commas or semicolons
        const re = /([\w.\-@$]+)\s*[=:]\s*("([^"]*)"|'([^']*)'|[^\s,;]*)/g; let m;
        while ((m = re.exec(s))) { if (!(m[1] in out)) out[m[1]] = m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : m[2]; }
        return out;
      }
      const pd = pairD || ' ', kd = kvD || '=';
      let i = 0; const n = s.length;
      while (i < n) {
        while (i < n && s.startsWith(pd, i)) i += pd.length;
        let k = '';
        while (i < n && !s.startsWith(kd, i) && !s.startsWith(pd, i)) k += s[i++];
        if (!s.startsWith(kd, i)) { continue; }
        i += kd.length;
        let v = '';
        if (quote && quote.indexOf(s[i]) >= 0) {
          const q = s[i++];
          while (i < n && s[i] !== q) { if (escape && s[i] === escape && i + 1 < n) { v += s[i + 1]; i += 2; continue; } v += s[i++]; }
          i++;
        } else if (greedy) {
          // value runs until the next "pd key kd" sequence
          let j = i;
          for (;;) { const nx = s.indexOf(pd, j); if (nx < 0) { v = s.slice(i); i = n; break; } const after = s.indexOf(kd, nx + pd.length); const nextPd = s.indexOf(pd, nx + pd.length); if (after >= 0 && (nextPd < 0 || after < nextPd)) { v = s.slice(i, nx); i = nx; break; } j = nx + pd.length; }
        } else { while (i < n && !s.startsWith(pd, i)) v += s[i++]; }
        k = k.trim(); v = v.trim();
        if (k && !(k in out)) out[k] = v;
      }
      return out;
    };
    const cols = t.columns.map(c => ({ name: c.name, type: c.type }));
    const targets = op.cols.map(c => { let idx = cols.findIndex(x => x.name === c.name); if (idx >= 0) cols[idx] = { name: c.name, type: c.type }; else { cols.push({ name: c.name, type: c.type }); idx = cols.length - 1; } return idx; });
    const n = cols.length, rows = t.rows;
    const out = rows.map((r, i) => {
      const nr = r.slice(); nr.length = n;
      const kv = extract(src(r, i, rows));
      op.cols.forEach((c, k) => { const v = kv[c.name]; nr[targets[k]] = v === undefined ? nullFor(c.type) : (c.type === 'string' ? v : c.type === 'dynamic' ? K.parseJsonValue(v) : K.castDynamic(v, c.type)); });
      for (let q = 0; q < n; q++) if (nr[q] === undefined) nr[q] = null;
      return nr;
    });
    return tbl(cols, out);
  }

  // ----------------------------------------------------------------- make-series
  function doMakeSeries(t, op, scope, ctx) {
    const env = makeEnv(t.columns, scope, ctx);
    const axis = compile(op.axis, env);
    const axisName = K.exprName(op.axis) || 'Column1';
    const step = constEval(op.step, scope, ctx, 'make-series step');
    const from = op.from ? constEval(op.from, scope, ctx, 'make-series from').v : null;
    const to = op.to ? constEval(op.to, scope, ctx, 'make-series to').v : null;
    const st = step.v;
    if (!st || st <= 0) err('make-series: step must be positive', op.pos);
    const taken = new Set();
    const keys = op.by.map(b => { const c = compile(b.expr, env); let name = b.name || K.exprName(b.expr) || nextColName(taken); name = K.uniqueName(name, taken); taken.add(name); return { f: c.f, name, t: c.t }; });
    const slots = [];
    const register = (node) => {
      const spec = K.AGG[node.name];
      const args = node.args.map(x => x.k === 'star' ? { isStar: true, t: 'dynamic', f: () => null } : compile(x, env));
      const inst = spec.make(args, env, node); slots.push(inst);
      const k = slots.length - 1; return { f: (sv) => sv[k], t: inst.t };
    };
    const postEnv = makeEnv([], scope, ctx, { agg: register });
    const aggs = op.aggs.map(a => {
      const post = compile(a.expr, postEnv);
      let name = a.name || (a.expr.k === 'call' && K.AGG[a.expr.name] ? K.aggName(a.expr) : nextColName(taken));
      name = K.uniqueName(name, taken); taken.add(name);
      const def = a.def ? constEval(a.def, scope, ctx, 'default').v : 0;
      return { name, f: post.f, t: post.t, def };
    });
    const axName = K.uniqueName(axisName, taken);
    const ns = slots.length;
    const groups = new Map();
    const rows = t.rows, af = axis.f;
    const binOf = op.inRange ? (v) => Math.floor(v / st) * st : (from !== null ? (v) => from + Math.floor((v - from) / st) * st : (v) => Math.floor(v / st) * st);
    const hiBound = op.inRange ? (to === null ? null : Math.floor(to / st) * st + st) : to;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      const av = af(r, i, rows);
      if (av === null || av === undefined) continue;
      if (from !== null && av < (op.inRange ? Math.floor(from / st) * st : from)) continue;
      const b = binOf(av);
      if (hiBound !== null && b >= hiBound) continue;
      const kv = keys.map(k => k.f(r, i, rows));
      const key = kv.map(typeTag).join('\u0001');
      let g = groups.get(key);
      if (!g) { g = { kv, bins: new Map(), min: b, max: b }; groups.set(key, g); }
      if (b < g.min) g.min = b; if (b > g.max) g.max = b;
      let bs = g.bins.get(b);
      if (!bs) { bs = new Array(ns); for (let s = 0; s < ns; s++) bs[s] = slots[s].init(); g.bins.set(b, bs); }
      for (let s = 0; s < ns; s++) slots[s].add(bs[s], r, i, rows);
    }
    if (!groups.size && op.kind === 'nonempty' && !keys.length && from !== null && to !== null) groups.set('', { kv: [], bins: new Map(), min: from, max: to - st });
    const isTime = axis.t === 'datetime', isTs = axis.t === 'timespan';
    const fmtAxis = isTime ? K.fmtDatetime : isTs ? K.fmtTimespan : (x) => x;
    const out = [];
    for (const g of groups.values()) {
      const start = from !== null ? (op.inRange ? Math.floor(from / st) * st : from) : g.min;
      const end = hiBound !== null ? hiBound : g.max + st;
      const n = Math.min(1048576, Math.max(0, Math.ceil((end - start) / st - 1e-9)));
      const axisArr = new Array(n);
      const arrs = aggs.map(() => new Array(n));
      for (let k = 0; k < n; k++) {
        const b = start + k * st;
        axisArr[k] = fmtAxis(b);
        const bs = g.bins.get(b);
        if (bs) { const sv = bs.map((s, q) => slots[q].result(s)); aggs.forEach((a, j) => { let v = a.f(sv, 0, null); if (a.t === 'datetime') v = K.fmtDatetime(v); else if (a.t === 'timespan') v = K.fmtTimespan(v); arrs[j][k] = v === undefined ? null : v; }); }
        else aggs.forEach((a, j) => { arrs[j][k] = a.def; });
      }
      out.push(g.kv.concat(arrs, [axisArr]));
    }
    const cols = keys.map(k => ({ name: k.name, type: k.t })).concat(aggs.map(a => ({ name: a.name, type: 'dynamic' })), [{ name: axName, type: 'dynamic' }]);
    return tbl(cols, out);
  }

  // ----------------------------------------------------------------- top-nested
  function doTopNested(t, op, scope, ctx) {
    const env = makeEnv(t.columns, scope, ctx);
    const levels = op.levels.map((lv, k) => {
      const c = compile(lv.expr, env);
      const name = lv.name || K.exprName(lv.expr) || ('Column' + (k + 1));
      const aggNode = lv.agg;
      if (aggNode.k !== 'call' || !K.AGG[aggNode.name]) err('top-nested: "by" must be an aggregation such as count() or sum(x)', op.pos);
      const spec = K.AGG[aggNode.name];
      const args = aggNode.args.map(x => compile(x, env));
      return { f: c.f, t: c.t, name, aggName: lv.aggName || ('aggregated_' + name), spec, args, aggNode, n: lv.n ? constEval(lv.n, scope, ctx).v : null, others: lv.others ? constEval(lv.others, scope, ctx).v : undefined, dir: lv.dir };
    });
    const cols = [];
    levels.forEach(lv => { cols.push({ name: lv.name, type: lv.t }); cols.push({ name: lv.aggName, type: lv.spec.make(lv.args, env, lv.aggNode).t }); });
    const out = [];
    const rec = (rows, depth, prefix) => {
      if (depth === levels.length) { out.push(prefix); return; }
      const lv = levels[depth];
      const inst = lv.spec.make(lv.args, env, lv.aggNode);
      const groups = new Map();
      rows.forEach(({ r, i }) => { const v = lv.f(r, i, t.rows); const k = K.groupKey(v); let g = groups.get(k); if (!g) { g = { v, st: inst.init(), rows: [] }; groups.set(k, g); } inst.add(g.st, r, i, t.rows); g.rows.push({ r, i }); });
      let arr = Array.from(groups.values()).map(g => ({ v: g.v, a: inst.result(g.st), rows: g.rows }));
      arr.sort((x, y) => { const c = K.cmpValues(x.a, y.a); return lv.dir === 'asc' ? c : -c; });
      let rest = [];
      if (lv.n !== null && arr.length > lv.n) { rest = arr.slice(lv.n); arr = arr.slice(0, lv.n); }
      for (const g of arr) rec(g.rows, depth + 1, prefix.concat([g.v, g.a]));
      if (lv.others !== undefined && rest.length) {
        const st = inst.init(); const rr = [];
        rest.forEach(g => g.rows.forEach(({ r, i }) => { inst.add(st, r, i, t.rows); rr.push({ r, i }); }));
        const pre = prefix.concat([lv.others, inst.result(st)]);
        for (let d = depth + 1; d < levels.length; d++) pre.push(levels[d].others !== undefined ? levels[d].others : null, null);
        out.push(pre);
      }
    };
    rec(t.rows.map((r, i) => ({ r, i })), 0, []);
    return tbl(cols, out);
  }

  // ----------------------------------------------------------------- scan
  function doScan(t, op, scope, ctx) {
    // Documented scan logic: each record is checked against every step from last to first.
    // Check 1: previous step has an active sequence and the record meets this step's condition ->
    //          the previous sequence is promoted to this step (previous state cleared).
    // Check 2: this step has an active sequence (or is the first step) and the record meets the
    //          condition -> the step's own state is replaced (first step with empty state = new match).
    const declared = op.declare.map(d => ({ name: d.name, type: d.type, def: d.def ? K.castTo(constEval(d.def, scope, ctx), d.type).v : nullFor(d.type) }));
    const baseCols = t.columns.map(c => ({ name: c.name, type: c.type }));
    const declCols = declared.map(d => ({ name: d.name, type: d.type }));
    const nBase = baseCols.length, nDecl = declCols.length;
    const stepNames = op.steps.map(s => s.name);
    const recCols = baseCols.concat(declCols);
    // combined evaluation row: [current record base..., current declared..., then for each step: base+declared]
    const combCols = baseCols.filter(c => !declared.some(d => d.name === c.name)).length === nBase ? recCols.slice() : recCols.slice();
    stepNames.forEach(sn => recCols.forEach(c => combCols.push({ name: sn + '.' + c.name, type: c.type })));
    const env = makeEnv(combCols, scope, ctx);
    const steps = op.steps.map(s => ({
      name: s.name, output: String(s.output || 'all').toLowerCase(),
      pred: K.asBool(compile(s.pred, env), s.pred.pos).f,
      assigns: s.assigns.map(a => {
        const di = declared.findIndex(d => d.name === a.name);
        if (di < 0) err('scan: "' + a.name + '" must be declared in the declare clause', op.pos);
        return { di, f: K.castTo(compile(a.expr, env), declared[di].type).f };
      })
    }));
    const emptyRec = baseCols.map(c => nullFor(c.type)).concat(declared.map(d => d.def));
    const defaults = declared.map(d => d.def);
    const matchIdCol = op.opts.with_match_id || null;
    const outCols = baseCols.concat(declCols, matchIdCol ? [{ name: matchIdCol, type: 'long' }] : []);
    const n = steps.length;
    const state = new Array(n).fill(null);   // { recs: { stepName: rec }, id }
    const pendingLast = new Array(n).fill(null);
    const out = [];
    let matchId = 0;
    const rows = t.rows;
    const build = (r, st, latestDecl) => {
      const comb = r.slice(0, nBase).concat(latestDecl);
      for (const sn of stepNames) { const rec = st && st.recs[sn]; const src = rec || emptyRec; for (let q = 0; q < src.length; q++) comb.push(src[q]); }
      return comb;
    };
    const emit = (k, row) => {
      const o = steps[k].output;
      if (o === 'none') return;
      if (o === 'last') { pendingLast[k] = row; return; }
      out.push(row);
    };
    const flushLast = (k) => { if (pendingLast[k]) { out.push(pendingLast[k]); pendingLast[k] = null; } };
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      for (let k = n - 1; k >= 0; k--) {
        const s = steps[k];
        let matched = false;
        if (k > 0 && state[k - 1]) {
          const st = state[k - 1];
          const latest = st.recs[stepNames[k - 1]].slice(nBase);
          const comb = build(r, st, latest);
          if (s.pred(comb, i, rows) === true) {
            const nd = latest.slice();
            for (const a of s.assigns) nd[a.di] = a.f(comb, i, rows);
            const recs = Object.assign({}, st.recs); recs[s.name] = r.slice(0, nBase).concat(nd);
            flushLast(k - 1);
            state[k] = { recs, id: st.id };
            state[k - 1] = null;
            emit(k, r.slice(0, nBase).concat(nd, matchIdCol ? [st.id] : []));
            matched = true;
          }
        }
        if (!matched && (state[k] || k === 0)) {
          const st = state[k];
          const latest = st ? st.recs[s.name].slice(nBase) : defaults.slice();
          const comb = build(r, st, latest);
          if (s.pred(comb, i, rows) === true) {
            const nd = latest.slice();
            for (const a of s.assigns) nd[a.di] = a.f(comb, i, rows);
            const id = st ? st.id : matchId++;
            const recs = Object.assign({}, st ? st.recs : {}); recs[s.name] = r.slice(0, nBase).concat(nd);
            state[k] = { recs, id };
            emit(k, r.slice(0, nBase).concat(nd, matchIdCol ? [id] : []));
          }
        }
      }
    }
    for (let k = 0; k < n; k++) flushLast(k);
    return tbl(outCols, out);
  }

  // ----------------------------------------------------------------- evaluate plugins
  function inferType(vals) {
    let t = null;
    for (const v of vals) {
      if (v === null || v === undefined) continue;
      let vt = typeof v === 'string' ? 'string' : typeof v === 'boolean' ? 'bool' : typeof v === 'number' ? (Number.isInteger(v) ? 'long' : 'real') : 'dynamic';
      if (t === null) t = vt; else if (t !== vt) { if ((t === 'long' && vt === 'real') || (t === 'real' && vt === 'long')) t = 'real'; else return 'dynamic'; }
    }
    return t || 'dynamic';
  }
  K.inferValueType = inferType;
  function doEvaluate(t, op, scope, ctx) {
    const call = op.call, name = call.name;
    const env = makeEnv(t.columns, scope, ctx);
    switch (name) {
      case 'bag_unpack': {
        if (!call.args.length) err('bag_unpack(column [, prefix])', op.pos);
        const c = K.asDynamic(compile(call.args[0], env));
        const pos = call.args.slice(1).filter(a => !a.argName);
        const named = {}; call.args.slice(1).forEach(a => { if (a.argName) named[a.argName] = a; });
        const prefix = pos[0] ? constEval(pos[0], scope, ctx).v || '' : (named.OutputColumnPrefix ? constEval(named.OutputColumnPrefix, scope, ctx).v : '');
        const conflict = pos[1] ? constEval(pos[1], scope, ctx).v : (named.columnsConflict ? constEval(named.columnsConflict, scope, ctx).v : 'error');
        const ignored = new Set((pos[2] ? constEval(pos[2], scope, ctx).v : (named.ignoredProperties ? constEval(named.ignoredProperties, scope, ctx).v : [])) || []);
        const srcIdx = call.args[0].k === 'col' ? K.colIndex(t, call.args[0].name) : -1;
        const bags = t.rows.map((r, i) => { const v = c.f(r, i, t.rows); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; });
        const keys = []; const seen = new Set();
        for (const b of bags) for (const k of Object.keys(b)) if (!seen.has(k) && !ignored.has(k)) { seen.add(k); keys.push(k); }
        let keepIdx = t.columns.map((cc, i) => i).filter(i => i !== srcIdx);
        const existing = new Set(keepIdx.map(i => t.columns[i].name));
        const newCols = [];
        for (const k of keys) {
          const nm = prefix + k;
          if (existing.has(nm)) {
            if (conflict === 'keep_source') continue;
            if (conflict === 'replace_source') { keepIdx = keepIdx.filter(i => t.columns[i].name !== nm); }
            else err('bag_unpack: column "' + nm + '" already exists (use columnsConflict="replace_source" or "keep_source")', op.pos);
          }
          newCols.push({ key: k, name: nm });
        }
        const types = newCols.map(nc => inferType(bags.map(b => b[nc.key])));
        const cols = keepIdx.map(i => ({ name: t.columns[i].name, type: t.columns[i].type })).concat(newCols.map((nc, j) => ({ name: nc.name, type: types[j] })));
        const rows = t.rows.map((r, i) => keepIdx.map(q => r[q]).concat(newCols.map((nc, j) => { const v = bags[i][nc.key]; return v === undefined ? nullFor(types[j]) : (types[j] === 'string' && v === null ? '' : v); })));
        return tbl(cols, rows);
      }
      case 'pivot': {
        if (!call.args.length) err('pivot(column [, aggregation] [, groupColumns...])', op.pos);
        const pc = compile(call.args[0], env);
        let aggNode = { k: 'call', name: 'count', args: [] }, rest = call.args.slice(1);
        if (rest[0] && rest[0].k === 'call' && K.AGG[rest[0].name]) { aggNode = rest[0]; rest = rest.slice(1); }
        const groupCols = rest.map(a => { if (a.k !== 'col') err('pivot: group-by arguments must be column names', op.pos); return a.name; });
        const pivotVals = []; const pv = new Map();
        t.rows.forEach((r, i) => { const v = K.toStr(pc.f(r, i, t.rows), pc.t); if (!pv.has(v)) { pv.set(v, pivotVals.length); pivotVals.push(v); } });
        const s = doSummarize(t, { aggs: [{ name: '__v', expr: aggNode }], by: groupCols.map(g => ({ name: g, expr: { k: 'col', name: g, pos: op.pos } })).concat([{ name: '__p', expr: { k: 'call', name: 'tostring', args: [call.args[0]], pos: op.pos } }]), opts: {} }, scope, ctx);
        const ng = groupCols.length, vt = s.columns[s.columns.length - 1].type;
        const m = new Map();
        for (const r of s.rows) {
          const gk = r.slice(0, ng).map(typeTag).join('\u0001');
          let e = m.get(gk); if (!e) { e = { g: r.slice(0, ng), vals: new Array(pivotVals.length).fill(null) }; m.set(gk, e); }
          e.vals[pv.get(r[ng])] = r[ng + 1];
        }
        if (!m.size && !ng) m.set('', { g: [], vals: new Array(pivotVals.length).fill(null) });
        const cols = s.columns.slice(0, ng).concat(pivotVals.map(v => ({ name: v === '' ? 'Column1' : v, type: vt })));
        const def = vt === 'long' || vt === 'int' ? 0 : null;
        return tbl(cols, Array.from(m.values()).map(e => e.g.concat(e.vals.map(v => v === null ? def : v))));
      }
      case 'narrow': {
        const rows = [];
        t.rows.forEach((r, i) => t.columns.forEach((c, j) => rows.push([i, c.name, K.toStr(r[j], c.type)])));
        return tbl([{ name: 'Row', type: 'int' }, { name: 'Column', type: 'string' }, { name: 'Value', type: 'string' }], rows);
      }
      case 'ipv4_lookup': case 'ipv6_lookup': {
        if (call.args.length < 3) err(name + '(LookupTable, SourceIPColumn, IPRangeColumn [, return_unmatched])', op.pos);
        const L = evalTabular(call.args[0], scope, ctx);
        const srcC = K.asString(compile(call.args[1], env));
        if (call.args[2].k !== 'col') err(name + ': IPRangeColumn must be a column of the lookup table', op.pos);
        const ri = K.colIndex(L, call.args[2].name);
        if (ri < 0) err(name + ': lookup table has no column "' + call.args[2].name + '"', op.pos);
        const unmatched = call.args[3] ? constEval(call.args[3], scope, ctx).v === true : false;
        const inRange = name === 'ipv4_lookup' ? K.FN.ipv4_is_in_range.fn : K.FN.ipv6_is_in_range.fn;
        const taken = new Set(t.columns.map(c => c.name));
        const lcols = L.columns.map(c => { const nm = K.uniqueName(c.name, taken); taken.add(nm); return { name: nm, type: c.type }; });
        const ranges = L.rows.map(r => K.toStr(r[ri], L.columns[ri].type));
        const lnull = L.columns.map(c => nullFor(c.type));
        // fast path for ipv4: sort ranges by start
        const out = [];
        t.rows.forEach((r, i) => {
          const ip = srcC.f(r, i, t.rows);
          let hit = false;
          for (let k = 0; k < ranges.length; k++) if (inRange(ip, ranges[k]) === true) { out.push(r.concat(L.rows[k])); hit = true; }
          if (!hit && unmatched) out.push(r.concat(lnull));
        });
        return tbl(t.columns.concat(lcols), out);
      }
      case 'schema_merge': case 'autocluster': case 'basket': case 'diffpatterns': case 'python': case 'r': case 'sql_request': case 'cosmosdb_sql_request': case 'http_request': case 'http_request_post':
      case 'sequence_detect': case 'funnel_sequence': case 'active_users_count': case 'dcount_intersect': case 'session_count': case 'rolling_percentile': case 'preview': case 'infer_storage_schema':
        err('evaluate ' + name + '() is not available in KQL Local' + (/request|python|^r$/.test(name) ? ' (it would require network access or a sandbox)' : ''), op.pos);
    }
    err('Unknown plugin "' + name + '" for evaluate (supported: bag_unpack, pivot, narrow, ipv4_lookup, ipv6_lookup)', op.pos);
  }

  // ===================================================================== entry point
  K.run = function (text, db, options) {
    options = options || {};
    const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
    const ast = K.parse(text);
    const ctx = { db: db instanceof Map ? db : new Map(Object.entries(db || {})), now: options.now || Date.now(), warnings: [], depth: 0, external: options.external || null };
    const scope = new K.Scope(null);
    const tables = [];
    for (const st of ast.stmts) {
      if (st.k === 'let') { K.execLet(st, scope, ctx); continue; }
      if (st.k === 'set') continue;
      if (st.k === 'declare') { for (const p of st.params) { if (p.def) { const c = compile(p.def, makeEnv([], scope, ctx)); scope.set(p.name, { kind: 'scalar', v: c.v, t: p.type }); } } continue; }
      if (!K.isTabularNode(st.q, scope, ctx)) {
        // scalar expression statement: be helpful
        err('A query must end with a tabular expression. To evaluate a scalar, use: print ' + text.slice(st.q.pos, st.q.pos + 40).split('\n')[0], st.q.pos);
      }
      const t = K.evalTabular(st.q, scope, ctx);
      if (t.multi) t.multi.forEach(m => tables.push(Object.assign({ name: m.name }, m.table)));
      else tables.push(t);
    }
    if (!tables.length) err('The query has no tabular expression to return (it only contains let statements)');
    tables.forEach((t, i) => { if (!t.name) t.name = tables.length > 1 ? 'Table_' + i : 'PrimaryResult'; });
    const t1 = (typeof performance !== 'undefined' ? performance : Date).now();
    return { tables, warnings: ctx.warnings, elapsedMs: t1 - t0 };
  };
})(globalThis.KQL = globalThis.KQL || {});
