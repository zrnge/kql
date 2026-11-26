/* KQL Local — aggregation functions, window functions and special scalar forms */
(function (K) {
  'use strict';
  const err = K.err, konst = K.konst;
  const isNull = (v) => v === null || v === undefined;

  // ===================================================================== aggregates
  // spec.make(args /*compiled vs input env*/, env, node) -> { t, init(), add(st, r, i, rows), result(st) }
  // spec.name(node) -> default output column name
  const AGG = K.AGG;
  const argName = (node, k) => { const n = node.args[k || 0] ? K.exprName(node.args[k || 0]) : null; return n || ''; };
  const agg = (names, spec) => { for (const n of names.split(',')) AGG[n.trim()] = spec; };
  K.aggName = (node) => { const s = AGG[node.name]; return s && s.name ? s.name(node) : node.name + '_' + argName(node); };

  const cond = (c, pos) => K.asBool(c, pos).f;
  agg('count', { min: 0, max: 1, name: () => 'count_', make: (a) => ({ t: 'long', init: () => [0], add: (s) => { s[0]++; }, result: (s) => s[0] }) });
  agg('countif', { min: 1, max: 1, name: () => 'countif_', make: (a, env, node) => { const p = cond(a[0], node.pos); return { t: 'long', init: () => [0], add: (s, r, i, rows) => { if (p(r, i, rows) === true) s[0]++; }, result: (s) => s[0] }; } });
  const sumLike = (useIf) => ({ min: useIf ? 2 : 1, max: useIf ? 2 : 1, name: (node) => (useIf ? 'sumif_' : 'sum_') + argName(node), make: (a, env, node) => {
    let x = a[0]; if (x.t === 'dynamic' || x.t === 'string' || x.t === 'bool') x = K.asNumber(x);
    const f = x.f, p = useIf ? cond(a[1], node.pos) : null;
    const t = K.isIntType(x.t) ? 'long' : x.t === 'timespan' ? 'timespan' : x.t === 'decimal' ? 'decimal' : 'real';
    if (!(K.isNumType(x.t) || x.t === 'timespan')) err('sum() is not defined for ' + x.t, node.pos);
    return { t, init: () => [0, 0], add: (s, r, i, rows) => { if (p && p(r, i, rows) !== true) return; const v = f(r, i, rows); if (v !== null && v !== undefined && !Number.isNaN(v)) { s[0] += v; s[1]++; } }, result: (s) => s[1] ? s[0] : (t === 'long' ? 0 : null) };
  } });
  agg('sum', sumLike(false)); agg('sumif', sumLike(true));
  const avgLike = (useIf) => ({ min: useIf ? 2 : 1, max: useIf ? 2 : 1, name: (node) => (useIf ? 'avgif_' : 'avg_') + argName(node), make: (a, env, node) => {
    let x = a[0]; if (!(K.isNumType(x.t) || x.t === 'timespan' || x.t === 'datetime')) x = K.asNumber(x);
    const f = x.f, p = useIf ? cond(a[1], node.pos) : null;
    const t = x.t === 'timespan' ? 'timespan' : x.t === 'datetime' ? 'datetime' : 'real';
    return { t, init: () => [0, 0], add: (s, r, i, rows) => { if (p && p(r, i, rows) !== true) return; const v = f(r, i, rows); if (v !== null && v !== undefined && !Number.isNaN(v)) { s[0] += v; s[1]++; } }, result: (s) => s[1] ? s[0] / s[1] : null };
  } });
  agg('avg', avgLike(false)); agg('avgif', avgLike(true));
  const minMax = (isMax, useIf) => ({ min: useIf ? 2 : 1, max: useIf ? 2 : 1, name: (node) => (isMax ? 'max' : 'min') + (useIf ? 'if_' : '_') + argName(node), make: (a, env, node) => {
    const x = a[0], f = x.f, p = useIf ? cond(a[1], node.pos) : null, cmp = K.cmpValues;
    return { t: x.t, init: () => [null], add: (s, r, i, rows) => {
      if (p && p(r, i, rows) !== true) return;
      const v = f(r, i, rows); if (v === null || v === undefined || (x.t === 'string' && v === '') || (typeof v === 'number' && Number.isNaN(v))) return;
      const b = s[0];
      if (b === null) s[0] = v; else if (typeof v === 'number' && typeof b === 'number') { if (isMax ? v > b : v < b) s[0] = v; } else { const c = cmp(v, b); if (isMax ? c > 0 : c < 0) s[0] = v; }
    }, result: (s) => s[0] === null && x.t === 'string' ? '' : s[0] };
  } });
  agg('max', minMax(true, false)); agg('min', minMax(false, false)); agg('maxif', minMax(true, true)); agg('minif', minMax(false, true));
  const dcountLike = (useIf, nm) => ({ min: 1, max: useIf ? 3 : 2, name: (node) => nm + argName(node), make: (a, env, node) => {
    const x = a[0], f = x.f, p = useIf ? cond(a[1], node.pos) : null;
    return { t: 'long', init: () => new Set(), add: (s, r, i, rows) => { if (p && p(r, i, rows) !== true) return; const v = f(r, i, rows); if (v === null || v === undefined) return; s.add(K.groupKey(v)); }, result: (s) => s.size };
  } });
  agg('dcount', dcountLike(false, 'dcount_')); agg('dcountif', dcountLike(true, 'dcountif_'));
  agg('count_distinct', dcountLike(false, 'count_distinct_')); agg('count_distinctif', dcountLike(true, 'count_distinctif_'));
  // hll family: we keep exact sets (results are exact, not approximate)
  agg('hll,hll_if', { min: 1, max: 3, name: (node) => 'hll_' + argName(node), make: (a, env, node) => {
    const f = a[0].f, p = node.name === 'hll_if' ? cond(a[1], node.pos) : null;
    return { t: 'dynamic', init: () => new Set(), add: (s, r, i, rows) => { if (p && p(r, i, rows) !== true) return; const v = f(r, i, rows); if (!isNull(v)) s.add(K.groupKey(v)); }, result: (s) => ({ __hll: Array.from(s) }) };
  } });
  agg('hll_merge', { min: 1, max: 64, name: (node) => 'hll_merge_' + argName(node), make: (a) => {
    const fs = a.map(x => x.f);
    return { t: 'dynamic', init: () => new Set(), add: (s, r, i, rows) => { for (const f of fs) { const v = f(r, i, rows); if (v && v.__hll) v.__hll.forEach(x => s.add(x)); } }, result: (s) => ({ __hll: Array.from(s) }) };
  } });
  K.def('dcount_hll', { params: ['dyn'], ret: 'long', fn: (v) => v && v.__hll ? v.__hll.length : null });

  const listLike = (kind, useIf) => ({ min: 1, max: useIf ? 3 : 2, name: (node) => (kind === 'set' ? 'set_' : kind === 'bag' ? 'bag_' : 'list_') + argName(node), make: (a, env, node) => {
    const x = a[0], conv = (v) => K.convert(v, x.t, 'dynamic'), f = x.f;
    const p = useIf ? cond(a[1], node.pos) : null;
    const maxArg = a[useIf ? 2 : 1];
    const maxN = maxArg && maxArg.isConst ? maxArg.v : 1048576;
    const withNulls = node.name === 'make_list_with_nulls';
    if (kind === 'set') return { t: 'dynamic', init: () => new Map(), add: (s, r, i, rows) => { if (p && p(r, i, rows) !== true) return; if (s.size >= maxN) return; let v = f(r, i, rows); if (v === null || v === undefined) return; if (x.t === 'dynamic' && Array.isArray(v)) { for (const e of v) { const k = K.groupKey(e); if (!s.has(k) && s.size < maxN) s.set(k, e); } return; } v = conv(v); const k = K.groupKey(v); if (!s.has(k)) s.set(k, v); }, result: (s) => Array.from(s.values()) };
    if (kind === 'bag') return { t: 'dynamic', init: () => ({}), add: (s, r, i, rows) => { if (p && p(r, i, rows) !== true) return; const v = f(r, i, rows); if (v && typeof v === 'object' && !Array.isArray(v)) for (const k of Object.keys(v)) if (!(k in s)) s[k] = v[k]; }, result: (s) => s };
    return { t: 'dynamic', init: () => [], add: (s, r, i, rows) => { if (p && p(r, i, rows) !== true) return; if (s.length >= maxN) return; const v = f(r, i, rows); if ((v === null || v === undefined) && !withNulls) return; if (x.t === 'dynamic' && Array.isArray(v) && !withNulls) { for (const e of v) if (s.length < maxN) s.push(e); return; } s.push(conv(v)); }, result: (s) => s };
  } });
  agg('make_list,makelist', listLike('list', false)); agg('make_list_if,makelist_if', listLike('list', true)); agg('make_list_with_nulls', listLike('list', false));
  agg('make_set,makeset', listLike('set', false)); agg('make_set_if,makeset_if', listLike('set', true));
  agg('make_bag', listLike('bag', false)); agg('make_bag_if', listLike('bag', true));
  agg('take_any,any', { min: 1, max: 64, name: (node) => node.args.length === 1 && node.args[0].k !== 'star' ? 'any_' + argName(node) : 'any_', make: (a) => {
    const x = a[0], f = x.f;
    return { t: x.t, init: () => [false, null], add: (s, r, i, rows) => { if (s[0]) return; const v = f(r, i, rows); if (v === null || v === undefined || v === '') return; s[0] = true; s[1] = v; }, result: (s) => s[1] === null && x.t === 'string' ? '' : s[1] };
  } });
  agg('take_anyif,anyif', { min: 2, max: 2, name: (node) => 'anyif_' + argName(node), make: (a, env, node) => {
    const x = a[0], f = x.f, p = cond(a[1], node.pos);
    return { t: x.t, init: () => [false, null], add: (s, r, i, rows) => { if (s[0] || p(r, i, rows) !== true) return; const v = f(r, i, rows); if (v === null || v === undefined) return; s[0] = true; s[1] = v; }, result: (s) => s[1] };
  } });
  // percentiles: nearest-rank on the collected values (ADX uses T-Digest; results can differ slightly on big data)
  const collect = (x) => { const g = K.isNumType(x.t) || x.t === 'datetime' || x.t === 'timespan' ? x : K.asNumber(x); return g.f; };
  const pct = (sorted, p) => { if (!sorted.length) return null; let rank = Math.ceil((p / 100) * sorted.length); if (rank < 1) rank = 1; if (rank > sorted.length) rank = sorted.length; return sorted[rank - 1]; };
  K.pct = pct;
  agg('percentile', { min: 2, max: 2, name: (node) => 'percentile_' + argName(node) + '_' + String(node.args[1].v).replace('.', '_'), make: (a, env, node) => {
    const f = collect(a[0]); if (!a[1].isConst) err('percentile(): the percentage must be a constant', node.pos);
    const p = a[1].v;
    return { t: K.isNumType(a[0].t) || a[0].t === 'datetime' || a[0].t === 'timespan' ? a[0].t : 'real', init: () => [], add: (s, r, i, rows) => { const v = f(r, i, rows); if (v !== null && v !== undefined && !Number.isNaN(v)) s.push(v); }, result: (s) => { s.sort((x, y) => x - y); return pct(s, p); } };
  } });
  agg('percentilew', { min: 3, max: 3, name: (node) => 'percentile_' + argName(node) + '_' + String(node.args[2].v).replace('.', '_'), make: (a, env, node) => {
    const f = collect(a[0]), w = K.asNumber(a[1]).f, p = a[2].v;
    return { t: a[0].t, init: () => [], add: (s, r, i, rows) => { const v = f(r, i, rows), ww = w(r, i, rows); if (v !== null && ww > 0) s.push([v, ww]); }, result: (s) => { s.sort((x, y) => x[0] - y[0]); const tot = s.reduce((t, x) => t + x[1], 0); const target = Math.ceil(p / 100 * tot) || 1; let c = 0; for (const [v, ww] of s) { c += ww; if (c >= target) return v; } return s.length ? s[s.length - 1][0] : null; } };
  } });
  agg('percentiles_array', { min: 2, max: 64, name: (node) => 'percentiles_' + argName(node), make: (a, env) => {
    const f = collect(a[0]); let ps = [];
    for (let k = 1; k < a.length; k++) { if (Array.isArray(a[k].v)) ps = ps.concat(a[k].v); else ps.push(a[k].v); }
    const t = a[0].t;
    return { t: 'dynamic', init: () => [], add: (s, r, i, rows) => { const v = f(r, i, rows); if (v !== null && v !== undefined && !Number.isNaN(v)) s.push(v); }, result: (s) => { s.sort((x, y) => x - y); return ps.map(p => K.convert(pct(s, p), t, 'dynamic')); } };
  } });
  const variance = (pop, sq, useIf) => ({ min: useIf ? 2 : 1, max: useIf ? 2 : 1, name: (node) => (sq ? (pop ? 'stdevp_' : (useIf ? 'stdevif_' : 'stdev_')) : (pop ? 'variancep_' : (useIf ? 'varianceif_' : 'variance_'))) + argName(node), make: (a, env, node) => {
    const f = K.asNumber(a[0]).f, p = useIf ? cond(a[1], node.pos) : null;
    return { t: 'real', init: () => [0, 0, 0], add: (s, r, i, rows) => { if (p && p(r, i, rows) !== true) return; const v = f(r, i, rows); if (v === null || v === undefined || Number.isNaN(v)) return; s[0]++; const d = v - s[1]; s[1] += d / s[0]; s[2] += d * (v - s[1]); }, result: (s) => { if (!s[0]) return null; const n = pop ? s[0] : s[0] - 1; const vv = n > 0 ? s[2] / n : 0; return sq ? Math.sqrt(vv) : vv; } };
  } });
  agg('stdev', variance(false, true, false)); agg('stdevif', variance(false, true, true)); agg('stdevp', variance(true, true, false));
  agg('variance', variance(false, false, false)); agg('varianceif', variance(false, false, true)); agg('variancep', variance(true, false, false));
  const binAgg = (op, nm) => ({ min: 1, max: 1, name: (node) => nm + argName(node), make: (a) => {
    const f = a[0].f;
    return { t: 'long', init: () => [null], add: (s, r, i, rows) => { const v = f(r, i, rows); if (v === null || v === undefined) return; const b = BigInt.asIntN(64, BigInt(Math.trunc(v))); s[0] = s[0] === null ? b : op(s[0], b); }, result: (s) => s[0] === null ? null : Number(s[0]) };
  } });
  agg('binary_all_and', binAgg((x, y) => x & y, 'binary_all_and_')); agg('binary_all_or', binAgg((x, y) => x | y, 'binary_all_or_')); agg('binary_all_xor', binAgg((x, y) => x ^ y, 'binary_all_xor_'));
  agg('buildschema', { min: 1, max: 1, name: (node) => 'schema_' + argName(node), make: (a) => {
    const f = a[0].f;
    const tn = (v) => v === null ? null : Array.isArray(v) ? 'array' : typeof v === 'object' ? 'dict' : typeof v === 'number' ? (Number.isInteger(v) ? 'long' : 'real') : typeof v === 'boolean' ? 'bool' : 'string';
    const merge = (schema, v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) { const s = schema && typeof schema === 'object' && !Array.isArray(schema) ? schema : {}; for (const k of Object.keys(v)) s[k] = mergeType(s[k], v[k]); return s; }
      return schema;
    };
    const mergeType = (cur, v) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) return merge(cur && typeof cur === 'object' && !Array.isArray(cur) ? cur : {}, v);
      const t = tn(v); if (t === null) return cur;
      if (cur === undefined) return t;
      if (Array.isArray(cur)) return cur.includes(t) ? cur : cur.concat([t]);
      if (typeof cur === 'string') return cur === t ? cur : [cur, t];
      return cur;
    };
    return { t: 'dynamic', init: () => [{}], add: (s, r, i, rows) => { s[0] = merge(s[0], f(r, i, rows)); }, result: (s) => s[0] };
  } });
  agg('tdigest', { min: 1, max: 2, name: (node) => 'tdigest_' + argName(node), make: (a) => { const f = collect(a[0]); return { t: 'dynamic', init: () => [], add: (s, r, i, rows) => { const v = f(r, i, rows); if (v !== null && v !== undefined) s.push(v); }, result: (s) => ({ __td: s }) }; } });
  agg('tdigest_merge,merge_tdigest', { min: 1, max: 1, name: (node) => 'tdigest_merge_' + argName(node), make: (a) => { const f = a[0].f; return { t: 'dynamic', init: () => [], add: (s, r, i, rows) => { const v = f(r, i, rows); if (v && v.__td) for (const x of v.__td) s.push(x); }, result: (s) => ({ __td: s }) }; } });
  K.def('percentile_tdigest', { min: 2, max: 3, params: ['dyn', 'num', 'any'], ret: 'real', fn: (td, p) => td && td.__td ? pct(td.__td.slice().sort((x, y) => x - y), p) : null });
  K.def('percentile_array_tdigest', { min: 2, max: 64, params: ['dyn', 'dyn'], ret: 'dynamic', fn: function (td) { if (!td || !td.__td) return null; const s = td.__td.slice().sort((x, y) => x - y); const ps = []; for (let k = 1; k < arguments.length; k++) { const v = arguments[k]; if (Array.isArray(v)) ps.push.apply(ps, v); else ps.push(v); } return ps.map(p => pct(s, p)); } });
  K.def('rank_tdigest', { params: ['dyn', 'num'], ret: 'long', fn: (td, v) => td && td.__td ? td.__td.filter(x => x <= v).length : null });

  // multi-output aggregates (handled by summarize directly)
  K.MULTI_AGG = new Set(['arg_max', 'arg_min', 'percentiles', 'percentilesw']);
  agg('arg_max,arg_min,percentiles,percentilesw', { min: 1, max: 255, name: (node) => node.name + '_', make: (a, env, node) => err(node.name + '() must be used at the top level of summarize (e.g. summarize arg_max(TimeGenerated, *) by Computer)', node.pos) });

  // ===================================================================== special scalar forms
  const SP = K.SPECIAL;
  SP.toscalar = (node, env) => {
    if (node.args.length !== 1) err('toscalar() expects one argument', node.pos);
    const a = node.args[0];
    if (K.isTabularNode(a, env.scope, env.ctx)) {
      const t = K.evalTabular(a, env.scope, env.ctx);
      if (!t.columns.length) return konst(null, 'dynamic');
      const ty = t.columns[0].type;
      return konst(t.rows.length ? t.rows[0][0] : (ty === 'string' ? '' : null), ty);
    }
    const c = K.compile(a, env);
    return c;
  };
  SP.materialize = (node) => err('materialize() returns a table; use it in a let statement: let T = materialize(...)', node.pos);
  SP.table = (node) => err('table() returns a table and cannot be used as a scalar', node.pos);
  SP.column_ifexists = (node, env) => {
    if (node.args.length !== 2) err('column_ifexists() expects 2 arguments', node.pos);
    const nm = K.compile(node.args[0], env);
    if (!nm.isConst) err('column_ifexists(): column name must be a constant string', node.pos);
    const name = K.toStr(nm.v, nm.t);
    if (env.map.has(name)) return K.compile({ k: 'col', name, pos: node.pos }, env);
    return K.compile(node.args[1], env);
  };
  SP.pack_all = SP.bag_pack_all = (node, env) => {
    const ignore = node.args.length ? K.compile(node.args[0], env).v === true : false;
    const cols = env.cols.map((c, idx) => ({ name: c.name, idx, conv: (v) => K.convert(v, c.type, 'dynamic') }));
    return { f: (r) => { const o = {}; for (const c of cols) { const v = c.conv(r[c.idx]); if (ignore && (v === null || v === '')) continue; o[c.name] = v; } return o; }, t: 'dynamic' };
  };
  SP.bag_pack_columns = (node, env) => {
    const items = node.args.map(a => { if (a.k !== 'col') err('bag_pack_columns() expects column names', a.pos); const c = K.compile(a, env); return { name: a.name, f: K.asDynamic(c).f }; });
    return { f: (r, i, rows) => { const o = {}; for (const it of items) o[it.name] = it.f(r, i, rows); return o; }, t: 'dynamic' };
  };
  SP.estimate_data_size = (node, env) => {
    const idxs = node.args.length === 1 && node.args[0].k === 'star' ? env.cols.map((c, i) => i) : node.args.map(a => K.compile(a, env));
    return { f: (r, i, rows) => { let n = 0; for (const x of idxs) { const v = typeof x === 'number' ? r[x] : x.f(r, i, rows); n += v === null ? 0 : typeof v === 'string' ? v.length * 2 : typeof v === 'object' ? K.dynToJson(v).length : 8; } return n; }, t: 'long' };
  };
  SP.ingestion_time = () => konst(null, 'datetime');
  SP.current_principal = SP.current_principal_details = SP.current_cluster_endpoint = SP.current_database = () => konst('', 'string');
  SP.cursor_current = SP.current_cursor = () => konst('', 'string');
  SP.getschema = (node) => err('getschema is a query operator: T | getschema', node.pos);
  SP.typeof = (node) => err('typeof() can only be used as an argument (e.g. extract(..., typeof(long)))', node.pos);

  // ----- window functions (require serialized input — rows are processed in order)
  SP.row_number = (node, env) => {
    const a = node.args.map(x => K.compile(x, env));
    const start = a[0] ? a[0].v : 1;
    const restart = a[1] ? K.asBool(a[1]).f : null;
    let n = null, last = -2;
    return { f: (r, i, rows) => { if (n === null || (restart && restart(r, i, rows) === true) || i !== last + 1 && i === 0) n = start; else n++; last = i; return n; }, t: 'long', window: true };
  };
  SP.row_cumsum = (node, env) => {
    const x = K.compile(node.args[0], env), restart = node.args[1] ? K.asBool(K.compile(node.args[1], env)).f : null;
    const f = x.f; let s = 0, first = true;
    return { f: (r, i, rows) => { if (first || (restart && restart(r, i, rows) === true)) { s = 0; first = false; } const v = f(r, i, rows); if (v !== null && v !== undefined) s += v; return s; }, t: K.isIntType(x.t) ? 'long' : x.t === 'timespan' ? 'timespan' : 'real', window: true };
  };
  SP.row_rank_dense = (node, env) => {
    const x = K.compile(node.args[0], env), restart = node.args[1] ? K.asBool(K.compile(node.args[1], env)).f : null, f = x.f;
    let rank = 0, prev, first = true;
    return { f: (r, i, rows) => { const v = f(r, i, rows); if (first || (restart && restart(r, i, rows) === true)) { rank = 1; first = false; } else if (K.cmpValues(v, prev) !== 0) rank++; prev = v; return rank; }, t: 'long', window: true };
  };
  SP.row_rank_min = (node, env) => {
    const x = K.compile(node.args[0], env), restart = node.args[1] ? K.asBool(K.compile(node.args[1], env)).f : null, f = x.f;
    let rank = 0, pos = 0, prev, first = true;
    return { f: (r, i, rows) => { const v = f(r, i, rows); if (first || (restart && restart(r, i, rows) === true)) { pos = 1; rank = 1; first = false; } else { pos++; if (K.cmpValues(v, prev) !== 0) rank = pos; } prev = v; return rank; }, t: 'long', window: true };
  };
  const prevNext = (dir) => (node, env) => {
    if (!node.args.length) err(node.name + '() expects a column argument', node.pos);
    const x = K.compile(node.args[0], env), f = x.f;
    const off = node.args[1] ? K.compile(node.args[1], env).v : 1;
    let def = null;
    if (node.args[2]) { const d = K.castTo(K.compile(node.args[2], env), x.t); def = d.v; }
    const t = x.t;
    const empty = t === 'string' ? '' : null;
    return { f: (r, i, rows) => { if (!rows) return def === null ? empty : def; const j = i + dir * off; if (j < 0 || j >= rows.length) return def === null ? empty : def; return f(rows[j], j, rows); }, t, window: true };
  };
  SP.prev = prevNext(-1);
  SP.next = prevNext(1);
  SP.row_window_session = (node, env) => {
    const x = K.compile(node.args[0], env), f = x.f;
    const maxFirst = K.compile(node.args[1], env).v, maxNb = K.compile(node.args[2], env).v;
    const restart = node.args[3] ? K.asBool(K.compile(node.args[3], env)).f : null;
    let start = null, last = null;
    return { f: (r, i, rows) => {
      const v = f(r, i, rows);
      if (v === null) return null;
      if (start === null || (restart && restart(r, i, rows) === true) || Math.abs(v - start) > maxFirst || Math.abs(v - last) > maxNb) start = v;
      last = v; return start;
    }, t: 'datetime', window: true };
  };

  // ----- multi-column series functions in scalar position return a bag
  SP.series_stats = (node, env) => { const c = K.asDynamic(K.compile(node.args[0], env)), f = c.f; return { f: (r, i, rows) => K.seriesStats(f(r, i, rows)), t: 'dynamic', multi: 'series_stats' }; };
  SP.series_fit_line = (node, env) => { const c = K.asDynamic(K.compile(node.args[0], env)), f = c.f; return { f: (r, i, rows) => K.fitLine(f(r, i, rows)), t: 'dynamic', multi: 'series_fit_line' }; };
  SP.series_decompose = (node, env) => {
    const a = node.args.map(x => K.compile(x, env)); const f = K.asDynamic(a[0]).f;
    const season = a[1] ? a[1].v : null, trend = a[2] ? a[2].v : null;
    return { f: (r, i, rows) => { const d = K.decompose(f(r, i, rows), season, trend); return d ? { baseline: d.baseline, seasonal: d.seasonal, trend: d.trend, residual: d.residual } : null; }, t: 'dynamic', multi: 'series_decompose' };
  };
  SP.series_decompose_anomalies = (node, env) => {
    const a = node.args.map(x => K.compile(x, env)); const f = K.asDynamic(a[0]).f;
    const th = a[1] ? a[1].v : null, season = a[2] ? a[2].v : null, trend = a[3] ? a[3].v : null;
    K.warn(env, 'series_decompose_anomalies() is an approximation of the ADX algorithm (autocorrelation season detection + Tukey fences); scores may differ from Azure', node.pos);
    return { f: (r, i, rows) => K.anomalies(f(r, i, rows), th, season, trend), t: 'dynamic', multi: 'series_decompose_anomalies' };
  };
  SP.series_decompose_forecast = (node, env) => {
    const a = node.args.map(x => K.compile(x, env)); const f = K.asDynamic(a[0]).f; const pts = a[1] ? a[1].v : 0;
    return { f: (r, i, rows) => {
      const src = f(r, i, rows); if (!Array.isArray(src)) return null;
      const hist = src.slice(0, src.length - pts);
      const d = K.decompose(hist, a[2] ? a[2].v : null, a[3] ? a[3].v || 'linefit' : 'linefit');
      if (!d) return null;
      const fit = K.fitLine(hist);
      const out = d.baseline.slice();
      for (let k = hist.length; k < src.length; k++) out.push(fit.interception + fit.slope * k + (d.period ? d.seasonal[k % d.period] || 0 : 0));
      return out;
    }, t: 'dynamic' };
  };
  K.MULTI_COLS = {
    series_stats: ['min', 'min_idx', 'max', 'max_idx', 'avg', 'stdev', 'variance'],
    series_fit_line: ['rsquare', 'slope', 'variance', 'rvariance', 'interception', 'line_fit'],
    series_decompose: ['baseline', 'seasonal', 'trend', 'residual'],
    series_decompose_anomalies: ['ad_flag', 'ad_score', 'baseline']
  };
  K.MULTI_TYPES = { min: 'real', min_idx: 'long', max: 'real', max_idx: 'long', avg: 'real', stdev: 'real', variance: 'real', rsquare: 'real', slope: 'real', rvariance: 'real', interception: 'real' };
})(globalThis.KQL = globalThis.KQL || {});
