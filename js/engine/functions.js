/* KQL Local — scalar function library */
(function (K) {
  'use strict';
  const def = K.def, err = K.err, konst = K.konst;
  const DAY = 86400000, HOUR = 3600000, MIN = 60000, SEC = 1000, TICK = 1e-3; // 'end of' offset: 1us (100ns is below double precision for epoch-ms)
  const isNull = (v) => v === null || v === undefined;
  const nn = (f) => function () { for (let i = 0; i < arguments.length; i++) if (isNull(arguments[i])) return null; return f.apply(null, arguments); };
  const num = (t) => K.isNumType(t);
  const toStrAny = (v, t) => K.toStr(v, t);

  // ===================================================================== type conversion
  K.def('tostring', { min: 1, max: 1, compile: (a) => K.asString(a[0]) });
  const castFn = (target) => ({ min: 1, max: 1, compile: (a, env, node) => {
    const c = a[0];
    if (c.t === target) return c;
    if (target === 'long' || target === 'int') {
      if (c.t === 'string' || c.t === 'dynamic') { const f = c.f, ro = target === 'int'; return { f: (r, i, rows) => { const v = f(r, i, rows); if (typeof v === 'number') return isFinite(v) ? Math.trunc(v) : null; if (typeof v === 'boolean') return v ? 1 : 0; const n = K.toNumber(typeof v === 'string' ? v : null); return n === null || !isFinite(n) ? null : Math.trunc(n); }, t: target }; }
    }
    if (target === 'datetime' && (c.t === 'string' || c.t === 'dynamic')) { const f = c.f; const g = (r, i, rows) => { const v = f(r, i, rows); return typeof v === 'string' ? K.parseDatetime(v) : null; }; return c.isConst ? konst(g(null), 'datetime') : { f: g, t: 'datetime' }; }
    if (target === 'timespan' && (c.t === 'string' || c.t === 'dynamic')) { const f = c.f; const g = (r, i, rows) => { const v = f(r, i, rows); return typeof v === 'string' ? K.parseTimespan(v) : (typeof v === 'number' ? v / 1e4 : null); }; return c.isConst ? konst(g(null), 'timespan') : { f: g, t: 'timespan' }; }
    if (target === 'bool' && c.t === 'dynamic') { const f = c.f; return { f: (r, i, rows) => K.toBool(f(r, i, rows)), t: 'bool' }; }
    return K.castTo(c, target);
  } });
  K.def('toint', castFn('int'));
  K.def('tolong', castFn('long'));
  K.def('toreal,todouble', castFn('real'));
  K.def('todecimal', castFn('decimal'));
  K.def('tobool,toboolean', castFn('bool'));
  K.def('todatetime', castFn('datetime'));
  K.def('totimespan,totime', castFn('timespan'));
  K.def('toguid', castFn('guid'));
  const parseJson = (v) => {
    if (typeof v !== 'string') return v === undefined ? null : v;
    const s = v.trim();
    if (s === '') return null;
    try { return JSON.parse(s); } catch (e) { return v; }
  };
  K.parseJsonValue = parseJson;
  K.def('todynamic,parse_json,toobject', { min: 1, max: 1, compile: (a) => {
    const c = a[0], f = c.f;
    if (c.t === 'dynamic') { const g = (r, i, rows) => parseJson(f(r, i, rows)); return c.isConst ? konst(g(null), 'dynamic') : { f: g, t: 'dynamic' }; }
    if (c.t === 'string') { if (c.isConst) return konst(parseJson(c.v), 'dynamic'); return { f: (r, i, rows) => parseJson(f(r, i, rows)), t: 'dynamic' }; }
    return K.asDynamic(c);
  } });
  K.def('dynamic_to_json', { params: ['dyn'], ret: 'string', fn: (v) => isNull(v) ? '' : K.dynToJson(v) });
  K.def('gettype', { min: 1, max: 1, compile: (a) => {
    const c = a[0];
    if (c.t !== 'dynamic') return konst(c.t === 'bool' ? 'bool' : c.t, 'string');
    const f = c.f;
    return { f: (r, i, rows) => { const v = f(r, i, rows); if (v === null || v === undefined) return 'null'; if (Array.isArray(v)) return 'array'; switch (typeof v) { case 'object': return 'dictionary'; case 'string': return 'string'; case 'boolean': return 'bool'; case 'number': return Number.isInteger(v) ? (Math.abs(v) < 2147483648 ? 'int' : 'long') : 'real'; } return 'string'; }, t: 'string' };
  } });

  // ===================================================================== null / emptiness
  K.def('isnull', { min: 1, max: 1, compile: (a) => { const c = a[0], f = c.f; if (c.t === 'string') return konst(false, 'bool'); return { f: (r, i, rows) => isNull(f(r, i, rows)), t: 'bool' }; } });
  K.def('isnotnull', { min: 1, max: 1, compile: (a) => { const c = a[0], f = c.f; if (c.t === 'string') return konst(true, 'bool'); return { f: (r, i, rows) => !isNull(f(r, i, rows)), t: 'bool' }; } });
  const emptyF = (v) => isNull(v) || v === '';
  K.def('isempty', { min: 1, max: 1, compile: (a) => { const f = a[0].f; return { f: (r, i, rows) => emptyF(f(r, i, rows)), t: 'bool' }; } });
  K.def('isnotempty,notempty', { min: 1, max: 1, compile: (a) => { const f = a[0].f; return { f: (r, i, rows) => !emptyF(f(r, i, rows)), t: 'bool' }; } });
  K.def('notnull', K.FN.isnotnull);
  K.def('coalesce', { min: 1, max: 64, compile: (a, env, node) => {
    const t = K.commonType(a.map(x => x.t), node.pos);
    const cs = a.map(x => K.castTo(x, t));
    const fs = cs.map(x => x.f);
    return { f: (r, i, rows) => { for (const g of fs) { const v = g(r, i, rows); if (!isNull(v) && v !== '') return v; } return t === 'string' ? '' : null; }, t };
  } });
  K.def('isnan', { params: ['num'], ret: 'bool', fn: (v) => isNull(v) ? null : Number.isNaN(v) });
  K.def('isinf', { params: ['num'], ret: 'bool', fn: (v) => isNull(v) ? null : (v === Infinity || v === -Infinity) });
  K.def('isfinite', { params: ['num'], ret: 'bool', fn: (v) => isNull(v) ? null : isFinite(v) });

  // ===================================================================== conditionals
  K.def('iff,iif', { min: 3, max: 3, compile: (a, env, node) => {
    const c = K.asBool(a[0], node.args[0].pos);
    const t = K.commonType([a[1].t, a[2].t], node.pos);
    const x = K.castTo(a[1], t), y = K.castTo(a[2], t);
    const fc = c.f, fx = x.f, fy = y.f;
    if (c.isConst) return c.v ? x : y;
    return { f: (r, i, rows) => fc(r, i, rows) === true ? fx(r, i, rows) : fy(r, i, rows), t };
  } });
  K.def('case', { min: 3, max: 255, compile: (a, env, node) => {
    if (a.length % 2 !== 1) err('case() expects pairs of predicate/value followed by an else value', node.pos);
    const vals = [];
    for (let k = 1; k < a.length; k += 2) vals.push(a[k].t);
    vals.push(a[a.length - 1].t);
    const t = K.commonType(vals, node.pos);
    const preds = [], outs = [];
    for (let k = 0; k + 1 < a.length; k += 2) { preds.push(K.asBool(a[k], node.args[k].pos).f); outs.push(K.castTo(a[k + 1], t).f); }
    const el = K.castTo(a[a.length - 1], t).f;
    return { f: (r, i, rows) => { for (let k = 0; k < preds.length; k++) if (preds[k](r, i, rows) === true) return outs[k](r, i, rows); return el(r, i, rows); }, t };
  } });
  K.def('not', { min: 1, max: 1, compile: (a, env, node) => { const b = K.asBool(a[0], node.pos), f = b.f; return { f: (r, i, rows) => { const v = f(r, i, rows); return v === null ? null : !v; }, t: 'bool' }; } });
  const minmaxOf = (isMax) => ({ min: 2, max: 64, compile: (a, env, node) => {
    const t = K.commonType(a.map(x => x.t), node.pos);
    const fs = a.map(x => K.castTo(x, t).f);
    return { f: (r, i, rows) => { let best = null; for (const g of fs) { const v = g(r, i, rows); if (isNull(v)) continue; if (best === null || (isMax ? K.cmpValues(v, best) > 0 : K.cmpValues(v, best) < 0)) best = v; } return best; }, t };
  } });
  K.def('max_of', minmaxOf(true));
  K.def('min_of', minmaxOf(false));

  // ===================================================================== math
  const mathRet = (a) => 'real';
  const m1 = (name, fn) => K.def(name, { params: ['num'], ret: 'real', fn: nn(fn) });
  m1('sqrt', Math.sqrt); m1('exp', Math.exp); m1('exp2', (x) => Math.pow(2, x)); m1('exp10', (x) => Math.pow(10, x));
  m1('log', Math.log); m1('log2', Math.log2); m1('log10', Math.log10); m1('log1p', Math.log1p);
  m1('sin', Math.sin); m1('cos', Math.cos); m1('tan', Math.tan); m1('asin', Math.asin); m1('acos', Math.acos); m1('atan', Math.atan);
  m1('cot', (x) => 1 / Math.tan(x)); m1('degrees', (x) => x * 180 / Math.PI); m1('radians', (x) => x * Math.PI / 180);
  m1('gamma', (x) => gamma(x)); m1('loggamma', (x) => Math.log(Math.abs(gamma(x))));
  function gamma(z) {
    if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gamma(1 - z));
    z -= 1;
    const g = 7, c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    let x = c[0]; for (let i = 1; i < g + 2; i++) x += c[i] / (z + i);
    const t = z + g + 0.5;
    return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
  }
  K.def('atan2', { params: ['num', 'num'], ret: 'real', fn: nn(Math.atan2) });
  K.def('pow', { params: ['num', 'num'], ret: 'real', fn: nn(Math.pow) });
  K.def('pi', { params: [], ret: 'real', fn: () => Math.PI });
  K.def('rand', { min: 0, max: 1, params: ['num'], ret: (a) => a.length ? 'long' : 'real', volatile: true, fn: (n) => n === undefined ? Math.random() : Math.floor(Math.random() * n) });
  K.def('abs', { params: ['num'], ret: (a) => a[0].t === 'timespan' ? 'timespan' : (num(a[0].t) ? a[0].t : 'real'), fn: nn(Math.abs) });
  K.def('sign', { params: ['num'], ret: (a) => num(a[0].t) ? a[0].t : 'real', fn: nn(Math.sign) });
  K.def('ceiling', { params: ['num'], ret: (a) => num(a[0].t) ? a[0].t : 'real', fn: nn(Math.ceil) });
  const roundTo = (x, p) => {
    if (isNull(x)) return null;
    p = isNull(p) ? 0 : p;
    const f = Math.pow(10, p);
    const s = x < 0 ? -1 : 1;
    const v = Math.abs(x) * f;
    return s * Math.round(v + v * 1e-15 + 1e-12) / f;
  };
  K.roundTo = roundTo;
  K.def('round', { min: 1, max: 2, params: ['num', 'long'], ret: (a) => K.isIntType(a[0].t) ? a[0].t : 'real', fn: roundTo });
  K.def('isfinite', K.FN.isfinite);

  // bin / floor
  const binFn = { min: 2, max: 2, compile: (a, env, node) => {
    let x = a[0], s = a[1];
    if (x.t === 'dynamic' || x.t === 'string') x = K.asNumber(x);
    const fx = x.f, fs = s.f;
    if (x.t === 'datetime') {
      if (s.t !== 'timespan') { if (num(s.t)) { const g = fs; s = { f: (r, i, rows) => { const v = g(r, i, rows); return v === null ? null : v * DAY; }, t: 'timespan', isConst: s.isConst, v: s.isConst ? s.v * DAY : undefined }; } else err('bin(datetime, size) requires a timespan size', node.pos); }
      const g = s.f;
      if (s.isConst) { const sz = s.v; if (!sz) return { f: () => null, t: 'datetime' }; return { f: (r, i, rows) => { const v = fx(r, i, rows); return v === null ? null : Math.floor(v / sz) * sz; }, t: 'datetime' }; }
      return { f: (r, i, rows) => { const v = fx(r, i, rows), sz = g(r, i, rows); return v === null || !sz ? null : Math.floor(v / sz) * sz; }, t: 'datetime' };
    }
    if (x.t === 'timespan' || num(x.t)) {
      const t = x.t === 'timespan' ? 'timespan' : (K.isIntType(x.t) && K.isIntType(s.t) ? x.t : (x.t === 'decimal' ? 'decimal' : (K.isIntType(x.t) && s.t === 'real' && s.isConst && Number.isInteger(s.v) ? x.t : 'real')));
      const sf = s.t === 'timespan' || num(s.t) ? fs : K.asNumber(s).f;
      return { f: (r, i, rows) => { const v = fx(r, i, rows), sz = sf(r, i, rows); if (v === null || sz === null || sz === 0) return null; return Math.floor(v / sz) * sz; }, t };
    }
    err('bin() is not defined for ' + x.t, node.pos);
  } };
  K.def('bin,floor', binFn);
  K.def('bin_at', { min: 3, max: 3, compile: (a, env, node) => {
    const x = a[0], s = a[1], z = a[2];
    const fx = x.f, fs = s.f, fz = z.f;
    return { f: (r, i, rows) => { const v = fx(r, i, rows), sz = fs(r, i, rows), at = fz(r, i, rows); if (v === null || !sz || at === null) return null; return at + Math.floor((v - at) / sz) * sz; }, t: x.t };
  } });

  // bitwise (via BigInt for 64-bit semantics)
  const big = (x) => BigInt.asIntN(64, BigInt(Math.trunc(x)));
  const b2n = (b) => Number(BigInt.asIntN(64, b));
  K.def('binary_and', { params: ['long', 'long'], ret: 'long', fn: nn((a, b) => b2n(big(a) & big(b))) });
  K.def('binary_or', { params: ['long', 'long'], ret: 'long', fn: nn((a, b) => b2n(big(a) | big(b))) });
  K.def('binary_xor', { params: ['long', 'long'], ret: 'long', fn: nn((a, b) => b2n(big(a) ^ big(b))) });
  K.def('binary_not', { params: ['long'], ret: 'long', fn: nn((a) => b2n(~big(a))) });
  K.def('binary_shift_left', { params: ['long', 'long'], ret: 'long', fn: nn((a, b) => b2n(big(a) << BigInt(b))) });
  K.def('binary_shift_right', { params: ['long', 'long'], ret: 'long', fn: nn((a, b) => b2n(big(a) >> BigInt(b))) });
  K.def('bitset_count_ones', { params: ['long'], ret: 'long', fn: nn((a) => { let x = BigInt.asUintN(64, BigInt(Math.trunc(a))), c = 0; while (x) { c += Number(x & 1n); x >>= 1n; } return c; }) });

  // ===================================================================== strings
  K.def('strlen', { params: ['str'], ret: 'long', fn: (s) => { let n = 0; for (const _ of s) n++; return n; } });
  K.def('string_size', { params: ['str'], ret: 'long', fn: (s) => K.utf8(s).length });
  K.def('tolower', { params: ['str'], ret: 'string', fn: (s) => s.toLowerCase() });
  K.def('toupper', { params: ['str'], ret: 'string', fn: (s) => s.toUpperCase() });
  K.def('reverse', { params: ['str'], ret: 'string', fn: (s) => Array.from(s).reverse().join('') });
  K.def('substring', { min: 2, max: 3, params: ['str', 'long', 'long'], ret: 'string', fn: (s, st, len) => {
    if (st === null) return '';
    const cps = Array.from(s);
    if (st < 0) st = 0;
    if (len === undefined || len === null) return cps.slice(st).join('');
    if (len < 0) return '';
    return cps.slice(st, st + len).join('');
  } });
  K.def('strcat', { min: 1, max: 64, compile: (a) => {
    const ss = a.map(x => K.asString(x));
    if (ss.every(x => x.isConst)) return konst(ss.map(x => x.v).join(''), 'string');
    const fs = ss.map(x => x.f);
    if (fs.length === 2) { const x = fs[0], y = fs[1]; return { f: (r, i, rows) => x(r, i, rows) + y(r, i, rows), t: 'string' }; }
    return { f: (r, i, rows) => { let s = ''; for (const g of fs) s += g(r, i, rows); return s; }, t: 'string' };
  } });
  K.def('strcat_delim', { min: 3, max: 65, compile: (a) => {
    const ss = a.map(x => K.asString(x)), fs = ss.map(x => x.f);
    return { f: (r, i, rows) => { const d = fs[0](r, i, rows); const out = []; for (let k = 1; k < fs.length; k++) out.push(fs[k](r, i, rows)); return out.join(d); }, t: 'string' };
  } });
  K.def('strcat_array', { params: ['dyn', 'str'], ret: 'string', fn: (arr, d) => Array.isArray(arr) ? arr.map(K.dynToString).join(d) : '' });
  K.def('strrep', { min: 2, max: 3, params: ['str', 'long', 'str'], ret: 'string', fn: (s, n, d) => { if (n === null || n <= 0) return ''; n = Math.min(n, 1024); const arr = new Array(n).fill(s); return arr.join(d || ''); } });
  K.def('split', { min: 2, max: 3, params: ['str', 'str', 'long'], ret: 'dynamic', fn: (s, d, idx) => {
    const parts = d === '' ? [s] : s.split(d);
    if (idx !== undefined && idx !== null) { if (idx < 0 || idx >= parts.length) return []; return [parts[idx]]; }
    return parts;
  } });
  K.def('replace_string', { params: ['str', 'str', 'str'], ret: 'string', fn: (s, a, b) => a === '' ? s : s.split(a).join(b) });
  K.def('replace_strings', { params: ['str', 'dyn', 'dyn'], ret: 'string', fn: (s, looks, reps) => {
    if (!Array.isArray(looks) || !Array.isArray(reps)) return s;
    let out = '', i = 0;
    while (i < s.length) {
      let hit = -1, len = 0;
      for (let k = 0; k < looks.length; k++) { const l = String(looks[k]); if (l && s.startsWith(l, i) && l.length > len) { hit = k; len = l.length; } }
      if (hit >= 0) { out += K.dynToString(reps[hit]); i += len; } else out += s[i++];
    }
    return out;
  } });
  const rewrite = (rep) => String(rep).replace(/\$/g, '$$$$').replace(/\\(\d)/g, '$$$1');
  const replaceRegex = { min: 3, max: 3, compile: (a, env, node) => {
    const rx = K.constRegex(a[1], node.args[1].pos);
    const g = new RegExp(rx.source, rx.flags + 'g');
    const s = K.asString(a[0]).f, rep = K.asString(a[2]);
    if (rep.isConst) { const rw = rewrite(rep.v); return { f: (r, i, rows) => s(r, i, rows).replace(g, rw), t: 'string' }; }
    const rf = rep.f;
    return { f: (r, i, rows) => s(r, i, rows).replace(g, rewrite(rf(r, i, rows))), t: 'string' };
  } };
  K.def('replace_regex', replaceRegex);
  K.def('replace', { min: 3, max: 3, compile: (a, env, node) => { // legacy: replace(regex, rewrite, text)
    return replaceRegex.compile([a[2], a[0], a[1]], env, { args: [node.args[2], node.args[0], node.args[1]], pos: node.pos });
  } });
  const trimFn = (start, end) => ({ min: 2, max: 2, compile: (a, env, node) => {
    const rx = K.constRegex(a[0], node.args[0].pos);
    const src = rx.source;
    const rs = start ? new RegExp('^(?:' + src + ')+', rx.flags) : null;
    const re = end ? new RegExp('(?:' + src + ')+$', rx.flags) : null;
    const f = K.asString(a[1]).f;
    return { f: (r, i, rows) => { let s = f(r, i, rows); if (rs) s = s.replace(rs, ''); if (re) s = s.replace(re, ''); return s; }, t: 'string' };
  } });
  K.def('trim', trimFn(true, true));
  K.def('trim_start', trimFn(true, false));
  K.def('trim_end', trimFn(false, true));
  K.def('indexof', { min: 2, max: 5, params: ['str', 'str', 'long', 'long', 'long'], ret: 'long', fn: (s, look, start, length, occ) => {
    start = isNull(start) ? 0 : start; if (start < 0) start = Math.max(0, s.length + start);
    let hay = s;
    if (!isNull(length) && length >= 0) hay = s.slice(0, start + length + 1); // inclusive range [start, start+length]
    occ = isNull(occ) ? 1 : occ;
    if (occ <= 0) return null;
    let idx = start - 1;
    for (let k = 0; k < occ; k++) { idx = hay.indexOf(look, idx + 1); if (idx < 0) return -1; }
    return idx;
  } });
  K.def('indexof_regex', { min: 2, max: 5, compile: (a, env, node) => {
    const rx = K.constRegex(a[1], node.args[1].pos);
    const g = new RegExp(rx.source, rx.flags + 'g');
    const s = K.asString(a[0]).f, st = a[2] ? a[2].f : () => 0, oc = a[4] ? a[4].f : () => 1;
    return { f: (r, i, rows) => { const str = s(r, i, rows); g.lastIndex = st(r, i, rows) || 0; let m, n = oc(r, i, rows) || 1; while ((m = g.exec(str))) { if (--n === 0) return m.index; if (m[0] === '') g.lastIndex++; } return -1; }, t: 'long' };
  } });
  K.def('countof', { min: 2, max: 3, compile: (a, env, node) => {
    const s = K.asString(a[0]).f, look = K.asString(a[1]);
    const kind = a[2] ? K.toStr(a[2].v, a[2].t) : 'normal';
    if (kind === 'regex') {
      const rx = K.constRegex(look, node.args[1].pos), g = new RegExp(rx.source, rx.flags + 'g');
      return { f: (r, i, rows) => { const str = s(r, i, rows); const m = str.match(g); return m ? m.length : 0; }, t: 'long' };
    }
    const lf = look.f;
    return { f: (r, i, rows) => { const str = s(r, i, rows), l = lf(r, i, rows); if (!l) return 0; let c = 0, idx = str.indexOf(l); while (idx >= 0) { c++; idx = str.indexOf(l, idx + 1); } return c; }, t: 'long' };
  } });
  K.def('extract', { min: 3, max: 4, compile: (a, env, node) => {
    const rx = K.constRegex(a[0], node.args[0].pos);
    const grp = a[1], s = K.asString(a[2]).f;
    const t = a[3] && a[3].isType ? a[3].t : 'string';
    if (!grp.isConst) err('extract(): capture group must be a constant', node.pos);
    const gi = grp.v;
    return { f: (r, i, rows) => { const m = rx.exec(s(r, i, rows)); if (!m) return t === 'string' ? '' : null; const v = m[gi]; if (v === undefined) return t === 'string' ? '' : null; return t === 'string' ? v : K.castDynamic(v, t); }, t };
  } });
  K.def('extract_all', { min: 2, max: 3, compile: (a, env, node) => {
    const rx = K.constRegex(a[0], node.args[0].pos), g = new RegExp(rx.source, rx.flags + 'g');
    let groups = null, src;
    if (a.length === 3) { groups = a[1].v; src = K.asString(a[2]).f; } else src = K.asString(a[1]).f;
    return { f: (r, i, rows) => {
      const str = src(r, i, rows); const out = []; let m; g.lastIndex = 0;
      while ((m = g.exec(str))) {
        if (m[0] === '') { g.lastIndex++; }
        if (groups) out.push(groups.map(gi => typeof gi === 'string' ? (m.groups ? m.groups[gi] : null) : m[gi]).map(x => x === undefined ? null : x));
        else if (m.length > 2) out.push(m.slice(1).map(x => x === undefined ? null : x));
        else out.push(m.length === 2 ? (m[1] === undefined ? null : m[1]) : m[0]);
      }
      return out.length ? out : null;
    }, t: 'dynamic' };
  } });
  K.def('extract_json,extractjson', { min: 2, max: 3, compile: (a, env, node) => {
    const path = K.toStr(a[0].v, a[0].t);
    const steps = jsonPath(path, node.pos);
    const src = a[1], f = src.f, isStr = src.t === 'string';
    const t = a[2] && a[2].isType ? a[2].t : 'string';
    return { f: (r, i, rows) => {
      let v = f(r, i, rows);
      if (isStr) { try { v = JSON.parse(v); } catch (e) { return t === 'string' ? '' : null; } }
      for (const s of steps) { v = K.dynGet(v, s); if (v === null) break; }
      return t === 'string' ? K.dynToString(v) : t === 'dynamic' ? v : K.castDynamic(v, t);
    }, t };
  } });
  function jsonPath(p, pos) {
    const steps = [];
    let i = 0;
    if (p[0] === '$') i = 1; else err('JSONPath must start with "$"', pos);
    while (i < p.length) {
      if (p[i] === '.') { i++; let st = i; while (i < p.length && p[i] !== '.' && p[i] !== '[') i++; steps.push(p.slice(st, i)); continue; }
      if (p[i] === '[') {
        i++;
        if (p[i] === "'" || p[i] === '"') { const q = p[i++]; const st = i; while (i < p.length && p[i] !== q) i++; steps.push(p.slice(st, i)); i += 2; continue; }
        const st = i; while (i < p.length && p[i] !== ']') i++; steps.push(parseInt(p.slice(st, i), 10)); i++; continue;
      }
      err('Unsupported JSONPath: ' + p, pos);
    }
    return steps;
  }
  K.jsonPath = jsonPath;
  K.def('translate', { params: ['str', 'str', 'str'], ret: 'string', fn: (search, rep, s) => {
    const from = Array.from(search), to = Array.from(rep);
    const map = new Map();
    from.forEach((c, k) => { if (!map.has(c)) map.set(c, to.length ? (k < to.length ? to[k] : to[to.length - 1]) : ''); });
    let out = ''; for (const c of s) out += map.has(c) ? map.get(c) : c; return out;
  } });
  K.def('strcmp', { params: ['str', 'str'], ret: 'long', fn: (a, b) => a < b ? -1 : a > b ? 1 : 0 });
  K.def('isascii', { params: ['str'], ret: 'bool', fn: (s) => /^[\x00-\x7f]*$/.test(s) });
  K.def('isutf8', { params: ['str'], ret: 'bool', fn: (s) => !/[\ud800-\udfff]/.test(s.replace(/[\ud800-\udbff][\udc00-\udfff]/g, '')) });
  K.def('unicode_codepoints_from_string', { params: ['str'], ret: 'dynamic', fn: (s) => Array.from(s).map(c => c.codePointAt(0)) });
  K.def('unicode_codepoints_to_string,make_string', { min: 1, max: 64, params: ['dyn'], ret: 'string', fn: function () {
    const out = [];
    for (const a of arguments) { if (Array.isArray(a)) a.forEach(x => out.push(x)); else if (typeof a === 'number') out.push(a); }
    try { return String.fromCodePoint.apply(null, out.filter(x => typeof x === 'number')); } catch (e) { return ''; }
  } });
  K.def('regex_quote', { params: ['str'], ret: 'string', fn: (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') });
  K.def('tohex', { min: 1, max: 2, params: ['long', 'long'], ret: 'string', fn: (n, w) => { if (n === null) return ''; let s = n < 0 ? BigInt.asUintN(64, BigInt(n)).toString(16) : n.toString(16); if (w) while (s.length < w) s = '0' + s; return s; } });
  K.def('format_bytes', { min: 1, max: 3, params: ['num', 'long', 'str'], ret: 'string', fn: (n, prec, unit) => {
    if (n === null) return '';
    const units = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
    let k = 0;
    if (unit) { k = units.findIndex(u => u.toLowerCase() === unit.toLowerCase()); if (k < 0) k = 0; }
    else while (Math.abs(n) >= 1024 * Math.pow(1024, k) && k < units.length - 1) k++;
    const v = n / Math.pow(1024, k);
    return (isNull(prec) ? Math.round(v) : roundTo(v, prec)).toString() + ' ' + units[k];
  } });

  // ----- encoding
  const dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: false }) : null;
  const b64enc = (bytes) => { let s = ''; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]); return btoa(s); };
  const b64dec = (s) => { try { const bin = atob(String(s).replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, '')); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; } catch (e) { return null; } };
  K.b64dec = b64dec;
  K.def('base64_encode_tostring,base64_encodestring', { params: ['str'], ret: 'string', fn: (s) => b64enc(K.utf8(s)) });
  K.def('base64_decode_tostring,base64_decodestring', { params: ['str'], ret: 'string', fn: (s) => { const b = b64dec(s); return b ? dec.decode(b) : ''; } });
  K.def('base64_decode_toarray', { params: ['str'], ret: 'dynamic', fn: (s) => { const b = b64dec(s); return b ? Array.from(b) : null; } });
  K.def('base64_encode_fromarray', { params: ['dyn'], ret: 'string', fn: (a) => Array.isArray(a) ? b64enc(Uint8Array.from(a.map(x => x & 255))) : '' });
  K.def('base64_decode_toguid', { params: ['str'], ret: 'guid', fn: (s) => { const b = b64dec(s); if (!b || b.length !== 16) return null; const h = (i) => ('0' + b[i].toString(16)).slice(-2); return h(3) + h(2) + h(1) + h(0) + '-' + h(5) + h(4) + '-' + h(7) + h(6) + '-' + h(8) + h(9) + '-' + h(10) + h(11) + h(12) + h(13) + h(14) + h(15); } });
  K.def('base64_encode_fromguid', { min: 1, max: 1, params: ['str'], ret: 'string', fn: (g) => { const s = (g || '').replace(/-/g, ''); if (s.length !== 32) return ''; const by = []; for (let i = 0; i < 16; i++) by.push(parseInt(s.substr(i * 2, 2), 16)); const o = [by[3], by[2], by[1], by[0], by[5], by[4], by[7], by[6]].concat(by.slice(8)); return b64enc(Uint8Array.from(o)); } });
  const urlEnc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)).replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
  K.def('url_encode', { params: ['str'], ret: 'string', fn: (s) => urlEnc(s).replace(/%20/g, '+') });
  K.def('url_encode_component', { params: ['str'], ret: 'string', fn: urlEnc });
  K.def('url_decode', { params: ['str'], ret: 'string', fn: (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { return ''; } } });
  K.def('hash_md5', { params: ['str'], ret: 'string', fn: (s) => K.md5(s) });
  K.def('hash_sha1', { params: ['str'], ret: 'string', fn: (s) => K.sha1(s) });
  K.def('hash_sha256', { params: ['str'], ret: 'string', fn: (s) => K.sha256(s) });
  K.def('hash', { min: 1, max: 2, compile: (a) => {
    const s = K.asString(a[0]).f, m = a[1] ? K.asNumber(a[1]).f : null;
    return { f: (r, i, rows) => { const h = K.hash53(s(r, i, rows)); if (!m) return h; const md = m(r, i, rows); return md ? h % md : null; }, t: 'long' };
  } });
  K.def('hash_combine', { min: 2, max: 64, params: ['long'], ret: 'long', fn: function () { let h = 0; for (const x of arguments) h = K.hash53(String(h) + ':' + String(x)); return h; } });
  K.def('hash_many', { min: 1, max: 64, compile: (a) => { const fs = a.map(x => K.asString(x).f); return { f: (r, i, rows) => K.hash53(fs.map(g => g(r, i, rows)).join('\u0001')), t: 'long' }; } });
  K.def('new_guid', { params: [], ret: 'guid', volatile: true, fn: () => {
    const b = new Uint8Array(16);
    if (globalThis.crypto && globalThis.crypto.getRandomValues) globalThis.crypto.getRandomValues(b); else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, x => ('0' + x.toString(16)).slice(-2)).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  } });

  // ----- parsers
  K.def('parse_url', { params: ['str'], ret: 'dynamic', fn: (s) => {
    let u;
    try { u = new URL(s); } catch (e) { return { Scheme: '', Host: '', Port: '', Path: '', Username: '', Password: '', 'Query Parameters': {}, Fragment: '' }; }
    const q = {};
    u.searchParams.forEach((v, k) => { q[k] = v; });
    return { Scheme: u.protocol.replace(/:$/, ''), Host: u.hostname, Port: u.port, Path: u.pathname, Username: decodeURIComponent(u.username), Password: decodeURIComponent(u.password), 'Query Parameters': q, Fragment: u.hash.replace(/^#/, '') };
  } });
  K.def('parse_urlquery', { params: ['str'], ret: 'dynamic', fn: (s) => {
    const q = {};
    s.replace(/^\?/, '').split('&').forEach(p => { if (!p) return; const k = p.indexOf('='); let key = k < 0 ? p : p.slice(0, k), val = k < 0 ? '' : p.slice(k + 1); try { key = decodeURIComponent(key.replace(/\+/g, ' ')); val = decodeURIComponent(val.replace(/\+/g, ' ')); } catch (e) { } q[key] = val; });
    return { 'Query Parameters': q };
  } });
  K.def('parse_path', { params: ['str'], ret: 'dynamic', fn: (p) => {
    let scheme = '', root = '', rest = p;
    let m = /^([a-zA-Z][\w+.-]*):\/\//.exec(rest);
    if (m && m[1].length > 1) { scheme = m[1]; rest = rest.slice(m[0].length); const k = rest.indexOf('/'); root = k < 0 ? rest : rest.slice(0, k); }
    else if ((m = /^([a-zA-Z]:)/.exec(rest))) root = m[1];
    else if ((m = /^(\\\\[^\\]+)/.exec(rest))) root = m[1];
    const sep = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
    const dirPath = sep >= 0 ? p.slice(0, sep) : '';
    let fname = sep >= 0 ? p.slice(sep + 1) : p;
    let ads = '';
    const colon = fname.indexOf(':');
    if (colon > 0) { ads = fname.slice(colon + 1); fname = fname.slice(0, colon); }
    const dsep = Math.max(dirPath.lastIndexOf('\\'), dirPath.lastIndexOf('/'));
    const dot = fname.lastIndexOf('.');
    return { Scheme: scheme, RootPath: root, DirectoryPath: dirPath, DirectoryName: dsep >= 0 ? dirPath.slice(dsep + 1) : dirPath, Filename: fname, Extension: dot > 0 ? fname.slice(dot + 1) : '', AlternateDataStreamName: ads };
  } });
  K.def('parse_csv', { params: ['str'], ret: 'dynamic', fn: (s) => (K.parseCsvLine ? K.parseCsvLine(s, ',') : s.split(',')) });
  K.def('parse_command_line', { min: 2, max: 2, params: ['str', 'str'], ret: 'dynamic', fn: (s) => {
    const args = []; let i = 0; const n = s.length;
    while (i < n) {
      while (i < n && (s[i] === ' ' || s[i] === '\t')) i++;
      if (i >= n) break;
      let cur = '', inQ = false;
      while (i < n) {
        const c = s[i];
        if (!inQ && (c === ' ' || c === '\t')) break;
        if (c === '\\') {
          let bs = 0; while (i < n && s[i] === '\\') { bs++; i++; }
          if (s[i] === '"') { cur += '\\'.repeat(bs >> 1); if (bs % 2) { cur += '"'; i++; } }
          else cur += '\\'.repeat(bs);
          continue;
        }
        if (c === '"') { if (inQ && s[i + 1] === '"') { cur += '"'; i += 2; continue; } inQ = !inQ; i++; continue; }
        cur += c; i++;
      }
      args.push(cur);
    }
    return args;
  } });
  K.def('parse_version', { params: ['str'], ret: 'decimal', fn: (s) => {
    const p = s.trim().split('.');
    if (p.length < 2 || p.length > 4 || !p.every(x => /^\d{1,8}$/.test(x))) return null;
    while (p.length < 4) p.push('0');
    // NOTE: returned as a double; exact for versions with parts < 1000
    return p.reduce((acc, x) => acc * 1e8 + parseInt(x, 10), 0);
  } });
  K.def('parse_xml', { params: ['str'], ret: 'dynamic', fn: (s) => K.parseXml ? K.parseXml(s) : null });
  K.def('parse_user_agent', { min: 2, max: 2, params: ['str', 'any'], ret: 'dynamic', fn: (ua) => {
    const b = (re) => { const m = re.exec(ua); return m ? m : null; };
    let browser = { Family: 'Other', MajorVersion: '', MinorVersion: '', Patch: '' };
    const tests = [[/Edg\/(\d+)\.(\d+)\.?(\d+)?/, 'Edge'], [/OPR\/(\d+)\.(\d+)\.?(\d+)?/, 'Opera'], [/Firefox\/(\d+)\.(\d+)\.?(\d+)?/, 'Firefox'], [/Chrome\/(\d+)\.(\d+)\.?(\d+)?/, 'Chrome'], [/Version\/(\d+)\.(\d+)\.?(\d+)?.*Safari/, 'Safari'], [/MSIE (\d+)\.(\d+)/, 'IE'], [/Trident\/.*rv:(\d+)\.(\d+)/, 'IE'], [/curl\/(\d+)\.(\d+)\.?(\d+)?/, 'curl'], [/python-requests\/(\d+)\.(\d+)\.?(\d+)?/, 'Python Requests']];
    for (const [re, fam] of tests) { const m = b(re); if (m) { browser = { Family: fam, MajorVersion: m[1] || '', MinorVersion: m[2] || '', Patch: m[3] || '' }; break; } }
    let os = { Family: 'Other', MajorVersion: '', MinorVersion: '', Patch: '', PatchMinor: '' };
    const ot = [[/Windows NT (\d+)\.(\d+)/, 'Windows'], [/Mac OS X (\d+)[_.](\d+)[_.]?(\d+)?/, 'Mac OS X'], [/Android (\d+)\.?(\d+)?/, 'Android'], [/(?:iPhone|CPU) OS (\d+)_(\d+)/, 'iOS'], [/Linux/, 'Linux']];
    for (const [re, fam] of ot) { const m = b(re); if (m) { os = { Family: fam, MajorVersion: m[1] || '', MinorVersion: m[2] || '', Patch: m[3] || '', PatchMinor: '' }; break; } }
    const dev = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Generic Smartphone' : 'Other';
    return { Browser: browser, OperatingSystem: os, Device: { Family: dev, Brand: '', Model: '' } };
  } });

  // ===================================================================== datetime
  const D = (ms) => new Date(Math.floor(ms));
  const now = (env) => env.ctx ? env.ctx.now : Date.now();
  K.def('now', { min: 0, max: 1, compile: (a, env) => { const n = now(env); return konst(a.length ? n + (a[0].v || 0) : n, 'datetime'); } });
  K.def('utcnow', K.FN.now);
  K.def('ago', { min: 1, max: 1, compile: (a, env, node) => {
    const c = a[0];
    const n = now(env);
    if (c.isConst) { let v = c.v; if (num(c.t)) v = v * DAY; return konst(v === null ? null : n - v, 'datetime'); }
    const f = c.f, isNum = num(c.t);
    return { f: (r, i, rows) => { const v = f(r, i, rows); return v === null ? null : n - (isNum ? v * DAY : v); }, t: 'datetime' };
  } });
  const dt1 = (name, ret, fn) => K.def(name, { params: ['dt'], ret, fn: nn(fn) });
  const startOfDay = (ms) => Math.floor(ms / DAY) * DAY;
  const startOfWeek = (ms) => { const d = D(ms); return startOfDay(ms) - d.getUTCDay() * DAY; };
  const startOfMonth = (ms, off) => { const d = D(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + (off || 0), 1); };
  const startOfYear = (ms, off) => { const d = D(ms); return Date.UTC(d.getUTCFullYear() + (off || 0), 0, 1); };
  K.def('startofday', { min: 1, max: 2, params: ['dt', 'long'], ret: 'datetime', fn: (ms, o) => isNull(ms) ? null : startOfDay(ms) + (o || 0) * DAY });
  K.def('startofweek', { min: 1, max: 2, params: ['dt', 'long'], ret: 'datetime', fn: (ms, o) => isNull(ms) ? null : startOfWeek(ms) + (o || 0) * 7 * DAY });
  K.def('startofmonth', { min: 1, max: 2, params: ['dt', 'long'], ret: 'datetime', fn: (ms, o) => isNull(ms) ? null : startOfMonth(ms, o) });
  K.def('startofyear', { min: 1, max: 2, params: ['dt', 'long'], ret: 'datetime', fn: (ms, o) => isNull(ms) ? null : startOfYear(ms, o) });
  K.def('endofday', { min: 1, max: 2, params: ['dt', 'long'], ret: 'datetime', fn: (ms, o) => isNull(ms) ? null : startOfDay(ms) + ((o || 0) + 1) * DAY - TICK });
  K.def('endofweek', { min: 1, max: 2, params: ['dt', 'long'], ret: 'datetime', fn: (ms, o) => isNull(ms) ? null : startOfWeek(ms) + ((o || 0) + 1) * 7 * DAY - TICK });
  K.def('endofmonth', { min: 1, max: 2, params: ['dt', 'long'], ret: 'datetime', fn: (ms, o) => isNull(ms) ? null : startOfMonth(ms, (o || 0) + 1) - TICK });
  K.def('endofyear', { min: 1, max: 2, params: ['dt', 'long'], ret: 'datetime', fn: (ms, o) => isNull(ms) ? null : startOfYear(ms, (o || 0) + 1) - TICK });
  dt1('dayofweek', 'timespan', (ms) => D(ms).getUTCDay() * DAY);
  dt1('dayofmonth', 'int', (ms) => D(ms).getUTCDate());
  dt1('dayofyear', 'int', (ms) => Math.floor((startOfDay(ms) - startOfYear(ms)) / DAY) + 1);
  dt1('hourofday', 'int', (ms) => D(ms).getUTCHours());
  dt1('monthofyear,getmonth', 'int', (ms) => D(ms).getUTCMonth() + 1);
  dt1('getyear', 'int', (ms) => D(ms).getUTCFullYear());
  const isoWeek = (ms) => {
    const d = D(ms);
    const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dn = (t.getUTCDay() + 6) % 7;
    t.setUTCDate(t.getUTCDate() - dn + 3);
    const fy = new Date(Date.UTC(t.getUTCFullYear(), 0, 4));
    return 1 + Math.round(((t - fy) / DAY - 3 + ((fy.getUTCDay() + 6) % 7)) / 7);
  };
  dt1('week_of_year,weekofyear', 'int', isoWeek);
  const PART = (p) => String(p).toLowerCase().replace(/s$/, '');
  const datetimePart = (part, ms) => {
    const d = D(ms);
    switch (PART(part)) {
      case 'year': return d.getUTCFullYear();
      case 'quarter': return Math.floor(d.getUTCMonth() / 3) + 1;
      case 'month': return d.getUTCMonth() + 1;
      case 'week_of_year': case 'weekofyear': case 'week': return isoWeek(ms);
      case 'day': return d.getUTCDate();
      case 'dayofyear': return Math.floor((startOfDay(ms) - startOfYear(ms)) / DAY) + 1;
      case 'hour': return d.getUTCHours();
      case 'minute': return d.getUTCMinutes();
      case 'second': return d.getUTCSeconds();
      case 'millisecond': return Math.floor(ms - Math.floor(ms / 1000) * 1000);
      case 'microsecond': return Math.floor((ms - Math.floor(ms / 1000) * 1000) * 1000);
      case 'nanosecond': return Math.floor((ms - Math.floor(ms / 1000) * 1000) * 1e4) * 100;
    }
    return null;
  };
  K.def('datetime_part,datepart', { params: ['str', 'dt'], ret: 'int', fn: (p, ms) => isNull(ms) ? null : datetimePart(p, ms) });
  const addMonths = (ms, n) => {
    const d = D(ms);
    const y = d.getUTCFullYear(), m = d.getUTCMonth() + n;
    const target = new Date(Date.UTC(y, m, 1));
    const dim = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
    const day = Math.min(d.getUTCDate(), dim);
    return Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), day) + (ms - startOfDay(ms));
  };
  const datetimeAdd = (part, n, ms) => {
    switch (PART(part)) {
      case 'year': return addMonths(ms, n * 12);
      case 'quarter': return addMonths(ms, n * 3);
      case 'month': return addMonths(ms, n);
      case 'week': return ms + n * 7 * DAY;
      case 'day': return ms + n * DAY;
      case 'hour': return ms + n * HOUR;
      case 'minute': return ms + n * MIN;
      case 'second': return ms + n * SEC;
      case 'millisecond': return ms + n;
      case 'microsecond': return ms + n / 1000;
      case 'nanosecond': return ms + n / 1e6;
    }
    return null;
  };
  K.def('datetime_add,dateadd', { params: ['str', 'long', 'dt'], ret: 'datetime', fn: nn(datetimeAdd) });
  const unitFloor = (part, ms) => {
    switch (part) {
      case 'week': return startOfWeek(ms) / (7 * DAY);
      case 'day': return Math.floor(ms / DAY);
      case 'hour': return Math.floor(ms / HOUR);
      case 'minute': return Math.floor(ms / MIN);
      case 'second': return Math.floor(ms / SEC);
      case 'millisecond': return Math.floor(ms);
      case 'microsecond': return Math.floor(ms * 1000);
      case 'nanosecond': return Math.floor(ms * 1e4) * 100;
    }
    return null;
  };
  K.def('datetime_diff,datediff', { params: ['str', 'dt', 'dt'], ret: 'long', fn: nn((p, a, b) => {
    const part = PART(p);
    const da = D(a), db = D(b);
    if (part === 'year') return da.getUTCFullYear() - db.getUTCFullYear();
    if (part === 'quarter') return (da.getUTCFullYear() * 4 + Math.floor(da.getUTCMonth() / 3)) - (db.getUTCFullYear() * 4 + Math.floor(db.getUTCMonth() / 3));
    if (part === 'month') return (da.getUTCFullYear() * 12 + da.getUTCMonth()) - (db.getUTCFullYear() * 12 + db.getUTCMonth());
    const x = unitFloor(part, a), y = unitFloor(part, b);
    if (x === null) err('datetime_diff(): unknown period "' + p + '"');
    return Math.round(x - y);
  }) });
  K.def('make_datetime', { min: 1, max: 7, params: ['num'], ret: 'datetime', fn: function (y, mo, d, h, mi, s) {
    if (isNull(y)) return null;
    const sec = isNull(s) ? 0 : s;
    const t = Date.UTC(y, (isNull(mo) ? 1 : mo) - 1, isNull(d) ? 1 : d, h || 0, mi || 0, 0);
    if (isNaN(t)) return null;
    return t + sec * 1000;
  } });
  K.def('make_timespan', { min: 2, max: 4, params: ['num'], ret: 'timespan', fn: function () {
    const a = Array.from(arguments).map(x => x || 0);
    if (a.length === 2) return a[0] * HOUR + a[1] * MIN;
    if (a.length === 3) return a[0] * HOUR + a[1] * MIN + a[2] * SEC;
    return a[0] * DAY + a[1] * HOUR + a[2] * MIN + a[3] * SEC;
  } });
  K.def('unixtime_seconds_todatetime', { params: ['num'], ret: 'datetime', fn: nn((x) => x * 1000) });
  K.def('unixtime_milliseconds_todatetime', { params: ['num'], ret: 'datetime', fn: nn((x) => x) });
  K.def('unixtime_microseconds_todatetime', { params: ['num'], ret: 'datetime', fn: nn((x) => x / 1000) });
  K.def('unixtime_nanoseconds_todatetime', { params: ['num'], ret: 'datetime', fn: nn((x) => x / 1e6) });
  K.def('datetime_to_unixtime_seconds,tounixtime', { params: ['dt'], ret: 'long', fn: nn((x) => Math.floor(x / 1000)) });
  const tzOffset = (ms, tz) => {
    let fmt;
    try { fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); }
    catch (e) { return null; }
    const parts = {}; fmt.formatToParts(new Date(Math.floor(ms))).forEach(p => { parts[p.type] = p.value; });
    const local = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second);
    return local - Math.floor(ms / 1000) * 1000;
  };
  K.def('datetime_utc_to_local', { params: ['dt', 'str'], ret: 'datetime', fn: nn((ms, tz) => { const o = tzOffset(ms, tz); return o === null ? null : ms + o; }) });
  K.def('datetime_local_to_utc', { params: ['dt', 'str'], ret: 'datetime', fn: nn((ms, tz) => { let o = tzOffset(ms, tz); if (o === null) return null; o = tzOffset(ms - o, tz); return ms - o; }) });
  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const fmtDT = (ms, f) => {
    const d = D(ms);
    const ticks = Math.round((ms - Math.floor(ms / 1000) * 1000) * 1e4);
    const pad = K.pad;
    return f.replace(/yyyy|yy|y|MMMM|MMM|MM|M|dddd|ddd|dd|d|HH|H|hh|h|mm|m|ss|s|fffffff|ffffff|fffff|ffff|fff|ff|f|FFFFFFF|FFFFFF|FFFFF|FFFF|FFF|FF|F|tt|\\.|"[^"]*"|'[^']*'/g, (tk) => {
      switch (tk) {
        case 'yyyy': return pad(d.getUTCFullYear(), 4);
        case 'yy': return pad(d.getUTCFullYear() % 100, 2);
        case 'y': return String(d.getUTCFullYear() % 100);
        case 'MMMM': return MONTH_NAMES[d.getUTCMonth()];
        case 'MMM': return MONTH_NAMES[d.getUTCMonth()].slice(0, 3);
        case 'MM': return pad(d.getUTCMonth() + 1, 2);
        case 'M': return String(d.getUTCMonth() + 1);
        case 'dddd': return DAY_NAMES[d.getUTCDay()];
        case 'ddd': return DAY_NAMES[d.getUTCDay()].slice(0, 3);
        case 'dd': return pad(d.getUTCDate(), 2);
        case 'd': return String(d.getUTCDate());
        case 'HH': return pad(d.getUTCHours(), 2);
        case 'H': return String(d.getUTCHours());
        case 'hh': return pad(d.getUTCHours() % 12 || 12, 2);
        case 'h': return String(d.getUTCHours() % 12 || 12);
        case 'mm': return pad(d.getUTCMinutes(), 2);
        case 'm': return String(d.getUTCMinutes());
        case 'ss': return pad(d.getUTCSeconds(), 2);
        case 's': return String(d.getUTCSeconds());
        case 'tt': return d.getUTCHours() < 12 ? 'AM' : 'PM';
      }
      if (tk[0] === 'f') return pad(ticks, 7).slice(0, tk.length);
      if (tk[0] === 'F') return pad(ticks, 7).slice(0, tk.length).replace(/0+$/, '');
      if (tk[0] === '\\') return tk[1];
      return tk.slice(1, -1);
    });
  };
  K.def('format_datetime', { params: ['dt', 'str'], ret: 'string', fn: (ms, f) => isNull(ms) ? '' : fmtDT(ms, f) });
  K.def('format_timespan', { params: ['ts', 'str'], ret: 'string', fn: (ms, f) => {
    if (isNull(ms)) return '';
    const neg = ms < 0; if (neg) ms = -ms;
    let sec = Math.floor(ms / 1000); const ticks = Math.round((ms - sec * 1000) * 1e4);
    const days = Math.floor(sec / 86400); sec -= days * 86400;
    const h = Math.floor(sec / 3600); sec -= h * 3600; const m = Math.floor(sec / 60); sec -= m * 60;
    const pad = K.pad;
    const out = f.replace(/d{1,8}|HH|H|hh|h|mm|m|ss|s|f{1,7}|F{1,7}|\\.|"[^"]*"|'[^']*'/g, (tk) => {
      if (tk[0] === 'd') return pad(days, tk.length);
      switch (tk) { case 'HH': case 'hh': return pad(h, 2); case 'H': case 'h': return String(h); case 'mm': return pad(m, 2); case 'm': return String(m); case 'ss': return pad(sec, 2); case 's': return String(sec); }
      if (tk[0] === 'f') return pad(ticks, 7).slice(0, tk.length);
      if (tk[0] === 'F') return pad(ticks, 7).slice(0, tk.length).replace(/0+$/, '');
      if (tk[0] === '\\') return tk[1];
      return tk.slice(1, -1);
    });
    return (neg ? '-' : '') + out;
  } });

  // ===================================================================== dynamic / arrays / bags
  const arr = (x) => Array.isArray(x) ? x : null;
  K.def('array_length', { params: ['dyn'], ret: 'long', fn: (a) => Array.isArray(a) ? a.length : null });
  K.def('array_concat', { min: 1, max: 64, params: ['dyn'], ret: 'dynamic', fn: function () { const out = []; for (const a of arguments) { if (!Array.isArray(a)) return null; out.push.apply(out, a); } return out; } });
  K.def('array_slice', { params: ['dyn', 'long', 'long'], ret: 'dynamic', fn: (a, s, e) => {
    if (!Array.isArray(a)) return null; const n = a.length;
    if (s === null) s = 0; if (e === null) e = n - 1;
    if (s < 0) s = Math.max(0, n + s); if (e < 0) e = n + e;
    return a.slice(s, Math.min(n, e + 1));
  } });
  K.def('array_index_of', { min: 2, max: 5, params: ['dyn', 'dyn', 'long', 'long', 'long'], ret: 'long', fn: (a, v, st, len, occ) => {
    if (!Array.isArray(a)) return null;
    st = st || 0; if (st < 0) st = Math.max(0, a.length + st);
    const end = isNull(len) || len < 0 ? a.length : Math.min(a.length, st + len);
    occ = occ || 1; let c = 0;
    for (let i = st; i < end; i++) if (K.dynEquals(a[i], v) || a[i] === v) { if (++c === occ) return i; }
    return -1;
  } });
  K.def('array_reverse', { params: ['dyn'], ret: 'dynamic', fn: (a) => Array.isArray(a) ? a.slice().reverse() : null });
  K.def('array_rotate_left', { params: ['dyn', 'long'], ret: 'dynamic', fn: (a, n) => { if (!Array.isArray(a) || !a.length) return a; n = ((n % a.length) + a.length) % a.length; return a.slice(n).concat(a.slice(0, n)); } });
  K.def('array_rotate_right', { params: ['dyn', 'long'], ret: 'dynamic', fn: (a, n) => { if (!Array.isArray(a) || !a.length) return a; n = ((-n % a.length) + a.length) % a.length; return a.slice(n).concat(a.slice(0, n)); } });
  K.def('array_shift_left', { min: 2, max: 3, params: ['dyn', 'long', 'dyn'], ret: 'dynamic', fn: (a, n, fill) => { if (!Array.isArray(a)) return null; const L = a.length, out = []; for (let i = 0; i < L; i++) { const j = i + n; out.push(j >= 0 && j < L ? a[j] : (fill === undefined ? null : fill)); } return out; } });
  K.def('array_shift_right', { min: 2, max: 3, params: ['dyn', 'long', 'dyn'], ret: 'dynamic', fn: (a, n, fill) => { if (!Array.isArray(a)) return null; const L = a.length, out = []; for (let i = 0; i < L; i++) { const j = i - n; out.push(j >= 0 && j < L ? a[j] : (fill === undefined ? null : fill)); } return out; } });
  const sortArr = (desc) => ({ min: 1, max: 64, compile: (a) => {
    let nullsLast = !desc ? false : true;
    let arrs = a;
    if (a.length > 1 && a[a.length - 1].t === 'bool') { const nl = a[a.length - 1]; nullsLast = nl.v; arrs = a.slice(0, -1); }
    const fs = arrs.map(x => K.asDynamic(x).f);
    return { f: (r, i, rows) => {
      const first = fs[0](r, i, rows);
      if (!Array.isArray(first)) return null;
      const idx = first.map((v, k) => k);
      idx.sort((x, y) => {
        const vx = first[x], vy = first[y];
        const nx = vx === null || vx === undefined, ny = vy === null || vy === undefined;
        if (nx || ny) { if (nx && ny) return 0; return (nx ? 1 : -1) * (nullsLast ? 1 : -1); }
        const c = K.cmpValues(vx, vy); return desc ? -c : c;
      });
      return idx.map(k => first[k]);
    }, t: 'dynamic' };
  } });
  K.def('array_sort_asc', sortArr(false));
  K.def('array_sort_desc', sortArr(true));
  K.def('array_split', { params: ['dyn', 'dyn'], ret: 'dynamic', fn: (a, idx) => {
    if (!Array.isArray(a)) return null;
    const cuts = (Array.isArray(idx) ? idx : [idx]).map(Number).map(x => x < 0 ? a.length + x : x).filter(x => x >= 0).sort((x, y) => x - y);
    const out = []; let prev = 0;
    for (const c of cuts) { out.push(a.slice(prev, c)); prev = c; }
    out.push(a.slice(prev)); return out;
  } });
  K.def('array_sum', { params: ['dyn'], ret: 'real', fn: (a) => { if (!Array.isArray(a)) return null; let s = 0; for (const x of a) { if (typeof x !== 'number') return null; s += x; } return s; } });
  K.def('array_iff,array_iif', { params: ['dyn', 'dyn', 'dyn'], ret: 'dynamic', fn: (c, t, f) => {
    if (!Array.isArray(c)) return null;
    return c.map((x, k) => { const b = K.toBool(x); if (b === null) return null; const src = b ? t : f; return Array.isArray(src) ? (k < src.length ? src[k] : null) : src; });
  } });
  K.def('bag_keys', { params: ['dyn'], ret: 'dynamic', fn: (o) => o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : null });
  K.def('bag_merge', { min: 1, max: 64, params: ['dyn'], ret: 'dynamic', fn: function () { const out = {}; for (const o of arguments) { if (o && typeof o === 'object' && !Array.isArray(o)) for (const k of Object.keys(o)) if (!(k in out)) out[k] = o[k]; } return out; } });
  K.def('bag_remove_keys', { params: ['dyn', 'dyn'], ret: 'dynamic', fn: (o, keys) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const out = JSON.parse(JSON.stringify(o));
    for (const k of (Array.isArray(keys) ? keys : [])) {
      const path = String(k).startsWith('$') ? jsonPath(String(k)) : [String(k)];
      let cur = out; for (let i = 0; i < path.length - 1 && cur; i++) cur = cur[path[i]];
      if (cur && typeof cur === 'object') delete cur[path[path.length - 1]];
    }
    return out;
  } });
  K.def('bag_set_key', { params: ['dyn', 'str', 'dyn'], ret: 'dynamic', fn: (o, k, v) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const out = JSON.parse(JSON.stringify(o));
    const path = k.startsWith('$') ? jsonPath(k) : [k];
    let cur = out; for (let i = 0; i < path.length - 1; i++) { if (!cur[path[i]] || typeof cur[path[i]] !== 'object') cur[path[i]] = {}; cur = cur[path[i]]; }
    cur[path[path.length - 1]] = v; return out;
  } });
  K.def('bag_has_key', { params: ['dyn', 'str'], ret: 'bool', fn: (o, k) => { if (!o || typeof o !== 'object') return false; const path = k.startsWith('$') ? jsonPath(k) : [k]; let cur = o; for (const p of path) { if (!cur || typeof cur !== 'object' || !(p in cur)) return false; cur = cur[p]; } return true; } });
  K.def('bag_zip', { params: ['dyn', 'dyn'], ret: 'dynamic', fn: (ks, vs) => { if (!Array.isArray(ks) || !Array.isArray(vs)) return null; const o = {}; ks.forEach((k, i) => { if (typeof k === 'string') o[k] = i < vs.length ? vs[i] : null; }); return o; } });
  K.def('bag_pack,pack,pack_dictionary', { min: 0, max: 128, compile: (a, env, node) => {
    if (a.length % 2) err('bag_pack() expects key/value pairs', node.pos);
    const ks = [], vs = [];
    for (let k = 0; k < a.length; k += 2) { ks.push(K.asString(a[k]).f); vs.push(K.asDynamic(a[k + 1]).f); }
    return { f: (r, i, rows) => { const o = {}; for (let k = 0; k < ks.length; k++) o[ks[k](r, i, rows)] = vs[k](r, i, rows); return o; }, t: 'dynamic' };
  } });
  K.def('pack_array', { min: 0, max: 255, compile: (a) => { const fs = a.map(x => K.asDynamic(x).f); return { f: (r, i, rows) => fs.map(g => g(r, i, rows)), t: 'dynamic' }; } });
  K.def('repeat', { params: ['dyn', 'long'], ret: 'dynamic', fn: (v, n) => (n === null || n < 0) ? null : new Array(Math.min(n, 1048576)).fill(v) });
  K.def('range', { min: 2, max: 3, compile: (a, env, node) => {
    const st = a[0], en = a[1], sp = a[2];
    const t = st.t;
    const fs = st.f, fe = en.f, fp = sp ? sp.f : () => (t === 'datetime' ? HOUR : 1);
    const toDyn = t === 'datetime' ? K.fmtDatetime : t === 'timespan' ? K.fmtTimespan : (x) => x;
    return { f: (r, i, rows) => {
      const s = fs(r, i, rows), e = fe(r, i, rows), p = fp(r, i, rows);
      if (s === null || e === null || !p) return null;
      const out = [];
      if (p > 0) for (let x = s; x <= e && out.length < 1048576; x += p) out.push(toDyn(x));
      else for (let x = s; x >= e && out.length < 1048576; x += p) out.push(toDyn(x));
      return out;
    }, t: 'dynamic' };
  } });
  const setOp = (kind) => ({ min: 2, max: 64, params: ['dyn'], ret: 'dynamic', fn: function () {
    const arrays = Array.from(arguments);
    if (!arrays.every(Array.isArray)) return null;
    const key = K.groupKey;
    if (kind === 'union') { const seen = new Map(); for (const a of arrays) for (const x of a) { const k = key(x); if (!seen.has(k)) seen.set(k, x); } return Array.from(seen.values()); }
    const first = new Map(); for (const x of arrays[0]) { const k = key(x); if (!first.has(k)) first.set(k, x); }
    if (kind === 'intersect') { for (let i = 1; i < arrays.length; i++) { const s = new Set(arrays[i].map(key)); for (const k of Array.from(first.keys())) if (!s.has(k)) first.delete(k); } return Array.from(first.values()); }
    for (let i = 1; i < arrays.length; i++) for (const x of arrays[i]) first.delete(key(x));
    return Array.from(first.values());
  } });
  K.def('set_union', setOp('union'));
  K.def('set_intersect', setOp('intersect'));
  K.def('set_difference', setOp('difference'));
  K.def('set_has_element', { params: ['dyn', 'dyn'], ret: 'bool', fn: (a, v) => Array.isArray(a) ? a.some(x => x === v || K.dynEquals(x, v)) : null });
  K.def('jaccard_index', { params: ['dyn', 'dyn'], ret: 'real', fn: (a, b) => { if (!Array.isArray(a) || !Array.isArray(b)) return null; const A = new Set(a.map(K.groupKey)), B = new Set(b.map(K.groupKey)); let i = 0; for (const x of A) if (B.has(x)) i++; const u = A.size + B.size - i; return u === 0 ? null : i / u; } });
  K.def('zip', { min: 2, max: 16, params: ['dyn'], ret: 'dynamic', fn: function () {
    const arrays = Array.from(arguments); if (!arrays.every(Array.isArray)) return null;
    const n = Math.max.apply(null, arrays.map(a => a.length)); const out = [];
    for (let i = 0; i < n; i++) out.push(arrays.map(a => i < a.length ? a[i] : null));
    return out;
  } });
  K.def('treepath', { params: ['dyn'], ret: 'dynamic', fn: (o) => {
    const out = new Set();
    const walk = (v, p) => {
      if (Array.isArray(v)) { out.add(p + '[0]'); v.forEach(x => walk(x, p + '[0]')); }
      else if (v && typeof v === 'object') for (const k of Object.keys(v)) { const q = /^[A-Za-z_]\w*$/.test(k) ? p + '.' + k : p + "['" + k + "']"; out.add(q); walk(v[k], q); }
    };
    walk(o, '$'); return Array.from(out);
  } });

  // ===================================================================== IP addresses
  const RX_IP4 = /^\s*(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?\s*$/;
  const ip4 = (s) => {
    if (typeof s === 'number') return { v: s, p: 32 };
    if (typeof s !== 'string') return null;
    const m = RX_IP4.exec(s); if (!m) return null;
    const o = [m[1], m[2], m[3], m[4]].map(Number);
    if (o.some(x => x > 255)) return null;
    let p = m[5] === undefined ? 32 : Number(m[5]); if (p > 32) return null;
    return { v: ((o[0] * 256 + o[1]) * 256 + o[2]) * 256 + o[3], p };
  };
  K.ip4 = ip4;
  const mask4 = (v, p) => p <= 0 ? 0 : p >= 32 ? v : Math.floor(v / Math.pow(2, 32 - p)) * Math.pow(2, 32 - p);
  const fmt4 = (v) => [Math.floor(v / 16777216) % 256, Math.floor(v / 65536) % 256, Math.floor(v / 256) % 256, v % 256].join('.');
  const inRange4 = (ip, range) => { const a = ip4(ip), r = ip4(range); if (!a || !r) return null; const p = Math.min(a.p, r.p); return mask4(a.v, p) === mask4(r.v, p); };
  K.def('parse_ipv4', { params: ['str'], ret: 'long', fn: (s) => { const a = ip4(s); return a ? mask4(a.v, a.p) : null; } });
  K.def('parse_ipv4_mask', { params: ['str', 'long'], ret: 'long', fn: (s, p) => { const a = ip4(s); return a && p !== null ? mask4(a.v, Math.min(a.p, p)) : null; } });
  K.def('format_ipv4', { min: 1, max: 2, params: ['any', 'long'], ret: 'string', fn: (s, p) => { const a = ip4(s); if (!a) return ''; return fmt4(mask4(a.v, Math.min(a.p, isNull(p) ? 32 : p))); } });
  K.def('format_ipv4_mask', { min: 1, max: 2, params: ['any', 'long'], ret: 'string', fn: (s, p) => { const a = ip4(s); if (!a) return ''; const q = Math.min(a.p, isNull(p) ? 32 : p); return fmt4(mask4(a.v, q)) + '/' + q; } });
  K.def('ipv4_is_private', { params: ['str'], ret: 'bool', fn: (s) => { const a = ip4(s); if (!a) return null; return ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'].some(r => inRange4(s, r)); } });
  K.def('ipv4_is_in_range', { params: ['str', 'str'], ret: 'bool', fn: inRange4 });
  K.def('ipv4_is_in_any_range', { min: 2, max: 128, params: ['str', 'dyn'], ret: 'bool', fn: function (ip) {
    const ranges = []; for (let i = 1; i < arguments.length; i++) { const x = arguments[i]; if (Array.isArray(x)) ranges.push.apply(ranges, x); else ranges.push(x); }
    if (!ip4(ip)) return null; return ranges.some(r => inRange4(ip, K.dynToString(r)) === true);
  } });
  K.def('ipv4_compare', { min: 2, max: 3, params: ['str', 'str', 'long'], ret: 'long', fn: (x, y, p) => { const a = ip4(x), b = ip4(y); if (!a || !b) return null; const q = Math.min(a.p, b.p, isNull(p) ? 32 : p); const va = mask4(a.v, q), vb = mask4(b.v, q); return va < vb ? -1 : va > vb ? 1 : 0; } });
  K.def('ipv4_is_match', { min: 2, max: 3, params: ['str', 'str', 'long'], ret: 'bool', fn: (x, y, p) => { const a = ip4(x), b = ip4(y); if (!a || !b) return null; const q = Math.min(a.p, b.p, isNull(p) ? 32 : p); return mask4(a.v, q) === mask4(b.v, q); } });
  K.def('ipv4_netmask_suffix', { params: ['str'], ret: 'long', fn: (s) => { const a = ip4(s); return a ? a.p : null; } });
  const RX_IP_IN_TEXT = /(?:^|[^\d.])(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})(?![\d]|\.\d)/g;
  const ipsInText = (s) => { const out = []; let m; RX_IP_IN_TEXT.lastIndex = 0; while ((m = RX_IP_IN_TEXT.exec(s))) { if (ip4(m[1])) out.push(m[1]); RX_IP_IN_TEXT.lastIndex = m.index + m[0].length; } return out; };
  K.def('has_ipv4', { params: ['str', 'str'], ret: 'bool', fn: (s, ip) => { const a = ip4(ip); if (!a) return false; return ipsInText(s).some(x => ip4(x).v === a.v); } });
  K.def('has_ipv4_prefix', { params: ['str', 'str'], ret: 'bool', fn: (s, pre) => ipsInText(s).some(x => x.startsWith(pre) && (pre.endsWith('.') || x.length === pre.length || x[pre.length] === '.')) });
  K.def('has_any_ipv4', { min: 2, max: 128, params: ['str', 'dyn'], ret: 'bool', fn: function (s) { const ips = []; for (let i = 1; i < arguments.length; i++) { const x = arguments[i]; if (Array.isArray(x)) ips.push.apply(ips, x); else ips.push(x); } const vs = new Set(ips.map(x => { const a = ip4(String(x)); return a ? a.v : -1; })); return ipsInText(s).some(x => vs.has(ip4(x).v)); } });
  K.def('has_any_ipv4_prefix', { min: 2, max: 128, params: ['str', 'dyn'], ret: 'bool', fn: function (s) { const ps = []; for (let i = 1; i < arguments.length; i++) { const x = arguments[i]; if (Array.isArray(x)) ps.push.apply(ps, x); else ps.push(x); } const found = ipsInText(s); return ps.some(pre => found.some(x => x.startsWith(String(pre)))); } });
  // ipv6
  const ip6 = (s) => {
    if (typeof s !== 'string') return null;
    let str = s.trim(), p = 128;
    const sl = str.indexOf('/'); if (sl >= 0) { p = parseInt(str.slice(sl + 1), 10); str = str.slice(0, sl); if (isNaN(p) || p > 128) return null; }
    const v4 = ip4(str); if (v4) { const v = v4.v; return { w: [0, 0, 0, 0, 0, 0xffff, Math.floor(v / 65536), v % 65536], p: sl >= 0 ? 96 + Math.min(32, p) : 128 }; }
    let tail4 = null;
    const m4 = /:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(str);
    if (m4) { tail4 = ip4(m4[1]); if (!tail4) return null; str = str.slice(0, -m4[1].length) + '0:0'; }
    const halves = str.split('::'); if (halves.length > 2) return null;
    const h1 = halves[0] ? halves[0].split(':') : [], h2 = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
    if (halves.length === 1 && h1.length !== 8) return null;
    const fill = 8 - h1.length - h2.length; if (fill < 0) return null;
    const parts = h1.concat(new Array(halves.length === 2 ? fill : 0).fill('0'), h2);
    if (parts.length !== 8 || parts.some(x => !/^[0-9a-fA-F]{1,4}$/.test(x))) return null;
    const w = parts.map(x => parseInt(x, 16));
    if (tail4) { w[6] = Math.floor(tail4.v / 65536); w[7] = tail4.v % 65536; }
    return { w, p };
  };
  const mask6 = (w, p) => w.map((x, i) => { const bits = Math.max(0, Math.min(16, p - i * 16)); return bits === 16 ? x : bits === 0 ? 0 : (x & (0xffff << (16 - bits)) & 0xffff); });
  const cmp6 = (a, b, p) => { const x = mask6(a.w, p), y = mask6(b.w, p); for (let i = 0; i < 8; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1; return 0; };
  K.def('parse_ipv6', { params: ['str'], ret: 'string', fn: (s) => { const a = ip6(s); return a ? mask6(a.w, a.p).map(x => ('000' + x.toString(16)).slice(-4)).join(':') : ''; } });
  K.def('parse_ipv6_mask', { params: ['str', 'long'], ret: 'string', fn: (s, p) => { const a = ip6(s); return a ? mask6(a.w, Math.min(a.p, p)).map(x => ('000' + x.toString(16)).slice(-4)).join(':') : ''; } });
  K.def('ipv6_compare', { min: 2, max: 3, params: ['str', 'str', 'long'], ret: 'long', fn: (x, y, p) => { const a = ip6(x), b = ip6(y); if (!a || !b) return null; return cmp6(a, b, Math.min(a.p, b.p, isNull(p) ? 128 : p)); } });
  K.def('ipv6_is_match', { min: 2, max: 3, params: ['str', 'str', 'long'], ret: 'bool', fn: (x, y, p) => { const a = ip6(x), b = ip6(y); if (!a || !b) return null; return cmp6(a, b, Math.min(a.p, b.p, isNull(p) ? 128 : p)) === 0; } });
  K.def('ipv6_is_in_range', { params: ['str', 'str'], ret: 'bool', fn: (x, r) => { const a = ip6(x), b = ip6(r); if (!a || !b) return null; return cmp6(a, b, Math.min(a.p, b.p)) === 0; } });
  K.def('ipv6_is_in_any_range', { min: 2, max: 128, params: ['str', 'dyn'], ret: 'bool', fn: function (x) { const a = ip6(x); if (!a) return null; for (let i = 1; i < arguments.length; i++) { const v = arguments[i]; for (const r of (Array.isArray(v) ? v : [v])) { const b = ip6(String(r)); if (b && cmp6(a, b, Math.min(a.p, b.p)) === 0) return true; } } return false; } });

  // ===================================================================== series (dynamic arrays)
  const nums = (a) => Array.isArray(a) ? a.map(x => (typeof x === 'number' ? x : (x === null || x === undefined ? null : K.toNumber(x)))) : null;
  const ser2 = (name, op) => K.def(name, { params: ['dyn', 'dyn'], ret: 'dynamic', fn: (a, b) => {
    const A = Array.isArray(a) ? nums(a) : null, B = Array.isArray(b) ? nums(b) : null;
    if (!A && !B) return null;
    const n = Math.max(A ? A.length : 0, B ? B.length : 0); const out = [];
    for (let i = 0; i < n; i++) { const x = A ? A[i] : (typeof a === 'number' ? a : null), y = B ? B[i] : (typeof b === 'number' ? b : null); out.push(x === null || y === null || x === undefined || y === undefined ? null : op(x, y)); }
    return out;
  } });
  ser2('series_add', (x, y) => x + y); ser2('series_subtract', (x, y) => x - y); ser2('series_multiply', (x, y) => x * y); ser2('series_divide', (x, y) => x / y);
  ser2('series_pow', Math.pow); ser2('series_greater', (x, y) => x > y); ser2('series_greater_equals', (x, y) => x >= y); ser2('series_less', (x, y) => x < y);
  ser2('series_less_equals', (x, y) => x <= y); ser2('series_equals', (x, y) => x === y); ser2('series_not_equals', (x, y) => x !== y); ser2('series_atan2', Math.atan2);
  const ser1 = (name, op) => K.def(name, { params: ['dyn'], ret: 'dynamic', fn: (a) => { const A = nums(a); return A ? A.map(x => x === null ? null : op(x)) : null; } });
  ser1('series_abs', Math.abs); ser1('series_acos', Math.acos); ser1('series_asin', Math.asin); ser1('series_atan', Math.atan); ser1('series_ceiling', Math.ceil);
  ser1('series_cos', Math.cos); ser1('series_sin', Math.sin); ser1('series_tan', Math.tan); ser1('series_exp', Math.exp); ser1('series_floor', Math.floor);
  ser1('series_log', Math.log); ser1('series_sign', Math.sign); ser1('series_cot', (x) => 1 / Math.tan(x));
  const stats = (a) => {
    const A = nums(a); if (!A) return null;
    let min = null, max = null, mi = -1, xi = -1, s = 0, n = 0;
    A.forEach((x, i) => { if (x === null || Number.isNaN(x)) return; if (min === null || x < min) { min = x; mi = i; } if (max === null || x > max) { max = x; xi = i; } s += x; n++; });
    const avg = n ? s / n : null;
    let v = 0; A.forEach(x => { if (x !== null && !Number.isNaN(x)) v += (x - avg) * (x - avg); });
    const variance = n > 1 ? v / (n - 1) : 0;
    return { min, min_idx: mi, max, max_idx: xi, avg, stdev: Math.sqrt(variance), variance };
  };
  K.seriesStats = stats;
  K.def('series_stats_dynamic', { min: 1, max: 2, params: ['dyn', 'any'], ret: 'dynamic', fn: (a) => stats(a) });
  K.def('series_sum', { params: ['dyn'], ret: 'real', fn: (a) => { const s = stats(a); return s ? s.avg * nums(a).filter(x => x !== null && !Number.isNaN(x)).length : null; } });
  K.def('series_max', { params: ['dyn'], ret: 'real', fn: (a) => { const s = stats(a); return s ? s.max : null; } });
  K.def('series_min', { params: ['dyn'], ret: 'real', fn: (a) => { const s = stats(a); return s ? s.min : null; } });
  K.def('series_avg', { params: ['dyn'], ret: 'real', fn: (a) => { const s = stats(a); return s ? s.avg : null; } });
  K.def('series_stdev', { params: ['dyn'], ret: 'real', fn: (a) => { const s = stats(a); return s ? s.stdev : null; } });
  K.def('series_variance', { params: ['dyn'], ret: 'real', fn: (a) => { const s = stats(a); return s ? s.variance : null; } });
  const isMissing = (x, missing) => x === null || x === undefined || (typeof x === 'number' && Number.isNaN(x)) || (missing !== undefined && missing !== null && x === missing);
  K.def('series_fill_forward', { min: 1, max: 2, params: ['dyn', 'dyn'], ret: 'dynamic', fn: (a, missing) => { if (!Array.isArray(a)) return null; let last = null; return a.map(x => { if (isMissing(x, missing)) return last === null ? x : last; last = x; return x; }); } });
  K.def('series_fill_backward', { min: 1, max: 2, params: ['dyn', 'dyn'], ret: 'dynamic', fn: (a, missing) => { if (!Array.isArray(a)) return null; let last = null; const out = a.slice(); for (let i = out.length - 1; i >= 0; i--) { if (isMissing(out[i], missing)) { if (last !== null) out[i] = last; } else last = out[i]; } return out; } });
  K.def('series_fill_const', { min: 2, max: 3, params: ['dyn', 'dyn', 'dyn'], ret: 'dynamic', fn: (a, c, missing) => Array.isArray(a) ? a.map(x => isMissing(x, missing) ? c : x) : null });
  K.def('series_fill_linear', { min: 1, max: 4, params: ['dyn', 'dyn', 'bool', 'bool'], ret: 'dynamic', fn: (a, missing, fillEdges) => {
    if (!Array.isArray(a)) return null;
    const out = a.slice(), n = out.length;
    const known = []; out.forEach((x, i) => { if (!isMissing(x, missing)) known.push(i); });
    if (!known.length) return out;
    for (let k = 0; k < known.length - 1; k++) { const i0 = known[k], i1 = known[k + 1]; for (let i = i0 + 1; i < i1; i++) out[i] = out[i0] + (out[i1] - out[i0]) * (i - i0) / (i1 - i0); }
    if (fillEdges !== false) { for (let i = 0; i < known[0]; i++) out[i] = out[known[0]]; for (let i = known[known.length - 1] + 1; i < n; i++) out[i] = out[known[known.length - 1]]; }
    return out;
  } });
  const fitLine = (a) => {
    const A = nums(a); if (!A || !A.length) return null;
    const n = A.length; let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let i = 0; i < n; i++) { const y = A[i] || 0; sx += i; sy += y; sxx += i * i; sxy += i * y; }
    const den = n * sxx - sx * sx;
    const slope = den ? (n * sxy - sx * sy) / den : 0;
    const icpt = (sy - slope * sx) / n;
    const line = A.map((_, i) => icpt + slope * i);
    const mean = sy / n; let ssTot = 0, ssRes = 0;
    for (let i = 0; i < n; i++) { const y = A[i] || 0; ssTot += (y - mean) * (y - mean); ssRes += (y - line[i]) * (y - line[i]); }
    return { rsquare: ssTot ? 1 - ssRes / ssTot : 1, slope, variance: n > 1 ? ssTot / (n - 1) : 0, rvariance: n > 1 ? ssRes / (n - 1) : 0, interception: icpt, line_fit: line };
  };
  K.fitLine = fitLine;
  K.def('series_fit_line_dynamic', { params: ['dyn'], ret: 'dynamic', fn: (a) => fitLine(a) });
  K.def('series_fir', { min: 2, max: 4, params: ['dyn', 'dyn', 'bool', 'bool'], ret: 'dynamic', fn: (a, filt, normalize, center) => {
    const A = nums(a), F = nums(filt); if (!A || !F || !F.length) return null;
    let w = F.slice(); if (normalize !== false) { const s = w.reduce((x, y) => x + y, 0); if (s) w = w.map(x => x / s); }
    const m = w.length, off = center ? Math.floor(m / 2) : 0;
    return A.map((_, i) => { let s = 0; for (let k = 0; k < m; k++) { const j = i - k + off; s += (j >= 0 && j < A.length && A[j] !== null ? A[j] : 0) * w[k]; } return s; });
  } });
  K.def('series_iir', { params: ['dyn', 'dyn', 'dyn'], ret: 'dynamic', fn: (a, bc, ac) => {
    const x = nums(a), b = nums(bc), c = nums(ac); if (!x || !b || !c || !c.length) return null;
    const a0 = c[0]; const y = [];
    for (let n = 0; n < x.length; n++) { let s = 0; for (let k = 0; k < b.length; k++) if (n - k >= 0) s += b[k] * (x[n - k] || 0); for (let k = 1; k < c.length; k++) if (n - k >= 0) s -= c[k] * y[n - k]; y.push(s / a0); }
    return y;
  } });
  // Tukey-fence based outlier scores (approximation of ADX series_outliers)
  const quantile = (sorted, q) => { if (!sorted.length) return null; const pos = (sorted.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos); return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo); };
  K.quantile = quantile;
  const outliers = (A, kind, low, high) => {
    const v = A.filter(x => x !== null && !Number.isNaN(x)).sort((x, y) => x - y);
    const q1 = quantile(v, (low === undefined || low === null ? 10 : low) / 100), q3 = quantile(v, (high === undefined || high === null ? 90 : high) / 100);
    const iqr = q3 - q1;
    return A.map(x => { if (x === null || !iqr) return 0; if (x > q3) return (x - q3) / iqr; if (x < q1) return -(q1 - x) / iqr; return 0; });
  };
  K.def('series_outliers', { min: 1, max: 5, params: ['dyn', 'str', 'dyn', 'num', 'num'], ret: 'dynamic', fn: (a, kind, ignore, low, high) => { const A = nums(a); return A ? outliers(A, kind, low, high) : null; } });
  // Decomposition (approximation): baseline = trend (moving average over the season) + seasonal mean.
  const detectPeriod = (A) => {
    const n = A.length; if (n < 8) return 0;
    const mean = A.reduce((s, x) => s + (x || 0), 0) / n;
    let best = 0, bestR = 0.3;
    for (let p = 2; p <= Math.floor(n / 3); p++) {
      let num = 0, den = 0;
      for (let i = 0; i < n; i++) { den += Math.pow((A[i] || 0) - mean, 2); if (i + p < n) num += ((A[i] || 0) - mean) * ((A[i + p] || 0) - mean); }
      const r = den ? num / den : 0;
      if (r > bestR) { bestR = r; best = p; }
    }
    return best;
  };
  const decompose = (a, seasonality, trend) => {
    const A = nums(a); if (!A) return null;
    const n = A.length, X = A.map(x => x === null || Number.isNaN(x) ? 0 : x);
    let p = seasonality === undefined || seasonality === null || seasonality === -1 ? detectPeriod(X) : seasonality;
    if (p < 2 || p > n / 2) p = 0;
    let trendArr;
    const tr = trend || 'avg';
    if (tr === 'linefit') trendArr = fitLine(X).line_fit;
    else if (tr === 'none') trendArr = X.map(() => 0);
    else { const avg = X.reduce((s, x) => s + x, 0) / (n || 1); trendArr = X.map(() => avg); }
    const detr = X.map((x, i) => x - trendArr[i]);
    const seasonal = X.map(() => 0);
    if (p) { const sums = new Array(p).fill(0), cnt = new Array(p).fill(0); detr.forEach((x, i) => { sums[i % p] += x; cnt[i % p]++; }); for (let i = 0; i < n; i++) seasonal[i] = sums[i % p] / cnt[i % p]; }
    const baseline = X.map((x, i) => trendArr[i] + seasonal[i]);
    const residual = X.map((x, i) => x - baseline[i]);
    return { baseline, seasonal, trend: trendArr, residual, period: p };
  };
  K.decompose = decompose;
  K.anomalies = (a, threshold, seasonality, trend) => {
    const d = decompose(a, seasonality, trend); if (!d) return null;
    const score = outliers(d.residual, 'ctukey', 10, 90);
    const th = threshold === undefined || threshold === null ? 1.5 : threshold;
    return { ad_flag: score.map(s => s > th ? 1 : s < -th ? -1 : 0), ad_score: score, baseline: d.baseline };
  };
})(globalThis.KQL = globalThis.KQL || {});
