/* KQL Local — expression compiler: AST -> typed closures  f(row, rowIndex, rows) */
(function (K) {
  'use strict';
  const err = K.err;

  // ------------------------------------------------------------------ scopes
  class Scope {
    constructor(parent) { this.parent = parent || null; this.vars = new Map(); }
    get(name) { for (let s = this; s; s = s.parent) if (s.vars.has(name)) return s.vars.get(name); return null; }
    set(name, v) { this.vars.set(name, v); }
    child() { return new Scope(this); }
    allNames() { const out = new Set(); for (let s = this; s; s = s.parent) for (const k of s.vars.keys()) out.add(k); return out; }
  }
  K.Scope = Scope;

  // env = { cols, map, scope, ctx, agg?, search? }
  K.makeEnv = function (cols, scope, ctx, extra) {
    const map = new Map();
    cols.forEach((c, i) => { if (!map.has(c.name)) map.set(c.name, i); });
    const env = { cols, map, scope, ctx };
    if (extra) Object.assign(env, extra);
    return env;
  };

  const konst = (v, t, name) => ({ f: () => v, t, isConst: true, v, name });
  K.konst = konst;

  // ------------------------------------------------------------------ converters
  // Returns a function converting a value of static type `from` to the requested kind.
  K.conv = function (kind, from, pos) {
    switch (kind) {
      case 'any': return null;
      case 'str': return from === 'string' ? (v) => v === null || v === undefined ? '' : v : K.stringifier(from);
      case 'num':
        if (K.isNumType(from)) return null;
        if (from === 'bool') return (v) => v === null ? null : (v ? 1 : 0);
        if (from === 'timespan' || from === 'datetime') return null; // ms numbers
        return K.toNumber;
      case 'long': case 'int':
        if (K.isIntType(from)) return null;
        if (K.isNumType(from)) return (v) => v === null ? null : Math.trunc(v);
        if (from === 'bool') return (v) => v === null ? null : (v ? 1 : 0);
        return K.toLong;
      case 'dt':
        if (from === 'datetime') return null;
        if (from === 'string' || from === 'dynamic') return (v) => typeof v === 'string' ? K.parseDatetime(v) : (v === null || v === undefined ? null : null);
        err('Expected a datetime argument but got ' + from, pos);
        break;
      case 'ts':
        if (from === 'timespan') return null;
        if (from === 'string' || from === 'dynamic') return (v) => typeof v === 'string' ? K.parseTimespan(v) : null;
        if (K.isNumType(from)) return (v) => v === null ? null : v / 1e4;
        err('Expected a timespan argument but got ' + from, pos);
        break;
      case 'dyn':
        if (from === 'dynamic') return null;
        return (v) => K.convert(v, from, 'dynamic');
      case 'bool':
        if (from === 'bool') return null;
        return K.toBool;
    }
    return null;
  };
  function wrapConv(c, kind, pos) {
    const cv = K.conv(kind, c.t, pos);
    if (!cv) return c.f;
    const f = c.f;
    return (r, i, rows) => cv(f(r, i, rows));
  }
  K.wrapConv = wrapConv;
  K.asString = (c) => {
    if (c.t === 'string') return c;
    const s = K.stringifier(c.t), f = c.f;
    if (c.isConst) return konst(s(c.v), 'string', c.name);
    return { f: (r, i, rows) => s(f(r, i, rows)), t: 'string', name: c.name };
  };
  K.asNumber = (c) => {
    if (K.isNumType(c.t)) return c;
    const cv = K.conv('num', c.t), f = c.f;
    if (!cv) return c;
    if (c.isConst) return konst(cv(c.v), 'real', c.name);
    return { f: (r, i, rows) => cv(f(r, i, rows)), t: 'real', name: c.name };
  };
  K.asDynamic = (c) => {
    if (c.t === 'dynamic') return c;
    const t = c.t, f = c.f;
    if (c.isConst) return konst(K.convert(c.v, t, 'dynamic'), 'dynamic', c.name);
    return { f: (r, i, rows) => K.convert(f(r, i, rows), t, 'dynamic'), t: 'dynamic', name: c.name };
  };
  K.asBool = (c, pos) => {
    if (c.t === 'bool') return c;
    if (c.t === 'dynamic' || c.t === 'string') {
      const f = c.f;
      return { f: (r, i, rows) => K.toBool(f(r, i, rows)), t: 'bool' };
    }
    if (K.isNumType(c.t)) { const f = c.f; return { f: (r, i, rows) => { const v = f(r, i, rows); return v === null ? null : v !== 0; }, t: 'bool' }; }
    err('Expected a boolean expression but got ' + c.t, pos);
  };
  // convert compiled c to static type t
  K.castTo = (c, t) => {
    if (c.t === t) return c;
    if (K.isNumType(c.t) && K.isNumType(t)) {
      if (K.isIntType(t) && !K.isIntType(c.t)) { const f = c.f; return { f: (r, i, rows) => { const v = f(r, i, rows); return v === null ? null : Math.trunc(v); }, t, name: c.name }; }
      return Object.assign({}, c, { t });
    }
    const from = c.t, f = c.f;
    if (c.isConst) return konst(K.convert(c.v, from, t), t, c.name);
    if (from === 'dynamic') return { f: (r, i, rows) => K.castDynamic(f(r, i, rows), t), t, name: c.name };
    return { f: (r, i, rows) => K.convert(f(r, i, rows), from, t), t, name: c.name };
  };

  // common type for iff/case/coalesce/arrays
  K.commonType = function (types, pos) {
    let t = null;
    for (const x of types) {
      if (x === null || x === undefined) continue;
      if (t === null) { t = x; continue; }
      if (t === x) continue;
      if (K.isNumType(t) && K.isNumType(x)) { t = (t === 'real' || x === 'real') ? 'real' : (t === 'decimal' || x === 'decimal') ? 'decimal' : 'long'; continue; }
      if (t === 'dynamic' || x === 'dynamic') { t = 'dynamic'; continue; }
      if ((t === 'string' && x === 'guid') || (t === 'guid' && x === 'string')) { t = 'string'; continue; }
      err('Arguments have incompatible types: ' + t + ' and ' + x, pos);
    }
    return t || 'string';
  };

  // ------------------------------------------------------------------ regex (RE2 -> JS)
  const RX_CACHE = new Map();
  const POSIX = { alpha: 'a-zA-Z', digit: '0-9', alnum: 'a-zA-Z0-9', upper: 'A-Z', lower: 'a-z', space: '\\s', xdigit: '0-9A-Fa-f', punct: '!-\\/:-@\\[-`{-~', word: '\\w', blank: ' \\t', cntrl: '\\x00-\\x1f\\x7f', print: '\\x20-\\x7e', graph: '\\x21-\\x7e' };
  K.regex = function (pattern, extraFlags, pos) {
    const key = pattern + '\u0000' + (extraFlags || '');
    let rx = RX_CACHE.get(key);
    if (rx) return rx;
    let p = String(pattern);
    let flags = '';
    // leading inline flags (?i) (?is) (?m) (?s) (?U ignored)
    let m;
    while ((m = /^\(\?([imsU]+)\)/.exec(p))) {
      for (const ch of m[1]) if (ch !== 'U' && flags.indexOf(ch) < 0) flags += ch;
      p = p.slice(m[0].length);
    }
    p = p.replace(/\(\?P<([A-Za-z_]\w*)>/g, '(?<$1>')
      .replace(/\[\[:(\w+):\]\]/g, (s, n) => POSIX[n] ? '[' + POSIX[n] + ']' : s)
      .replace(/\[:(\w+):\]/g, (s, n) => POSIX[n] ? POSIX[n] : s)
      .replace(/\\Q([\s\S]*?)(\\E|$)/g, (s, lit) => lit.replace(/[.*+?^${}()|[\]\\\/]/g, '\\$&'))
      .replace(/\\A/g, '^').replace(/\\z/g, '$').replace(/\\Z/g, '$');
    for (const ch of (extraFlags || '')) if ('imsu'.indexOf(ch) >= 0 && flags.indexOf(ch) < 0) flags += ch;
    try { rx = new RegExp(p, flags); } catch (e) { err('Invalid regular expression "' + pattern + '": ' + e.message, pos); }
    if (RX_CACHE.size > 500) RX_CACHE.clear();
    RX_CACHE.set(key, rx);
    return rx;
  };
  K.regexG = function (pattern, extraFlags, pos) {
    const r = K.regex(pattern, extraFlags, pos);
    return new RegExp(r.source, r.flags.indexOf('g') >= 0 ? r.flags : r.flags + 'g');
  };
  K.constRegex = function (c, pos, flags) {
    if (!c.isConst) err('The regular expression must be a constant string', pos);
    return K.regex(K.toStr(c.v, c.t), flags, pos);
  };

  // ------------------------------------------------------------------ term matching (has)
  const isAl = (code) => (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code > 127;
  K.isAlCode = isAl;
  // mode 0 = has, 1 = hasprefix, 2 = hassuffix ; hay & needle already case-normalized
  K.hasTerm = function (hay, needle, mode) {
    const n = needle.length;
    if (n === 0) return true;
    const lc = isAl(needle.charCodeAt(0)), rc = isAl(needle.charCodeAt(n - 1));
    let idx = hay.indexOf(needle);
    while (idx >= 0) {
      const okL = !lc || idx === 0 || !isAl(hay.charCodeAt(idx - 1));
      const okR = !rc || idx + n === hay.length || !isAl(hay.charCodeAt(idx + n));
      if (mode === 0 ? (okL && okR) : mode === 1 ? okL : okR) return true;
      idx = hay.indexOf(needle, idx + 1);
    }
    return false;
  };
  K.terms = function (s) {
    const out = [];
    let st = -1;
    for (let i = 0; i <= s.length; i++) {
      const al = i < s.length && isAl(s.charCodeAt(i));
      if (al) { if (st < 0) st = i; } else if (st >= 0) { out.push(s.slice(st, i)); st = -1; }
    }
    return out;
  };

  // ------------------------------------------------------------------ auto naming
  K.exprName = function (node) {
    if (!node) return null;
    switch (node.k) {
      case 'col': return node.name;
      case 'member': { const b = K.exprName(node.obj); return b ? b + '_' + node.name : null; }
      case 'index': {
        const b = K.exprName(node.obj);
        if (!b) return null;
        if (node.idx.k === 'lit') return b + '_' + String(node.idx.v);
        return null;
      }
      case 'call':
        if ((node.name === 'bin' || node.name === 'floor' || node.name === 'bin_at') && node.args.length) return K.exprName(node.args[0]);
        return null;
    }
    return null;
  };

  // ------------------------------------------------------------------ main compile
  K.compile = function compile(node, env) {
    switch (node.k) {
      case 'lit': return konst(node.v, node.t);
      case 'col': return compileName(node, env);
      case 'member': return compileMember(node, env);
      case 'index': return compileIndex(node, env);
      case 'bin': return compileBinary(node, env);
      case 'un': {
        const e = compile(node.e, env);
        if (node.op === 'not') { const b = K.asBool(e, node.pos), f = b.f; return { f: (r, i, rows) => { const v = f(r, i, rows); return v === null ? null : !v; }, t: 'bool' }; }
        if (node.op === '-') {
          if (!(K.isNumType(e.t) || e.t === 'timespan' || e.t === 'dynamic')) err('Unary minus is not defined for ' + e.t, node.pos);
          const n = e.t === 'dynamic' ? K.asNumber(e) : e, f = n.f;
          if (n.isConst) return konst(n.v === null ? null : -n.v, n.t);
          return { f: (r, i, rows) => { const v = f(r, i, rows); return v === null ? null : -v; }, t: n.t };
        }
        break;
      }
      case 'inlist': return compileIn(node, env);
      case 'between': return compileBetween(node, env);
      case 'call': return compileCall(node, env);
      case 'typeof': return { isType: true, t: node.t, f: () => null };
      case 'star': return { isStar: true, t: 'dynamic', f: () => null };
      case 'searchterm':
        if (env.search) return compileSearchTerm(node, env);
        return konst(node.v, 'string');
      case 'dollar': err('$left/$right can only be used in join conditions', node.pos);
      // falls through
      case 'tabular': case 'pipe': case 'datatable': case 'range': case 'print': case 'union': case 'search':
        err('A tabular expression cannot be used where a scalar value is expected (use toscalar())', node.pos);
    }
    err('Unsupported expression', node.pos);
  };
  const compile = K.compile;

  function compileName(node, env) {
    const name = node.name;
    const idx = env.map.get(name);
    if (idx !== undefined) {
      const t = env.cols[idx].type;
      return { f: (r) => r[idx], t, name, colIdx: idx };
    }
    const v = env.scope && env.scope.get(name);
    if (v) {
      if (v.kind === 'scalar') return konst(v.v, v.t, name);
      if (v.kind === 'expr') return Object.assign({}, v.c, { name: v.c.name || name });
      if (v.kind === 'table' || v.kind === 'lazy') err('"' + name + '" is a table; it cannot be used as a scalar value (use toscalar())', node.pos);
      if (v.kind === 'func') {
        if (!v.params.length) return compileUserFunc(v, { k: 'call', name, args: [], pos: node.pos }, env);
        err('"' + name + '" is a function and requires arguments', node.pos);
      }
    }
    // zero-arg builtins used without parens are not allowed in KQL, but give hints
    const cands = env.cols.map(c => c.name);
    if (env.scope) for (const n of env.scope.allNames()) cands.push(n);
    const sug = K.suggestFrom(name, cands);
    err('Failed to resolve scalar expression named "' + name + '"' + (sug ? ' — did you mean "' + sug + '"?' : ''), node.pos);
  }

  function dynGet(o, key) {
    if (o === null || o === undefined || typeof o !== 'object') return null;
    if (Array.isArray(o)) {
      if (typeof key === 'number') { const k = key < 0 ? o.length + key : key; const v = o[k]; return v === undefined ? null : v; }
      return null;
    }
    const v = o[key];
    return v === undefined ? null : v;
  }
  K.dynGet = dynGet;
  // dynamic values stored as JSON strings are auto-parsed on member access (KQL behaves the same
  // for dynamic columns only; this is a convenience for string columns that contain JSON)
  function maybeParse(o) {
    if (typeof o === 'string') {
      const c = o.charCodeAt(0);
      if (c === 123 || c === 91) { try { return JSON.parse(o); } catch (e) { return null; } }
      return null;
    }
    return o;
  }
  function compileMember(node, env) {
    // dotted column names e.g. a column literally named "a.b" (CSV headers) — prefer exact match
    const full = dottedName(node);
    if (full && env.map.has(full)) { const idx = env.map.get(full); return { f: (r) => r[idx], t: env.cols[idx].type, name: full.replace(/\./g, '_'), colIdx: idx }; }
    const o = compile(node.obj, env);
    const key = node.name;
    const name = o.name ? o.name + '_' + key : key;
    if (o.t === 'dynamic') { const f = o.f; return { f: (r, i, rows) => dynGet(f(r, i, rows), key), t: 'dynamic', name }; }
    if (o.t === 'string') { const f = o.f; K.warn(env, 'Member access on string column "' + (o.name || '') + '": the value is parsed as JSON (use parse_json() to be explicit)', node.pos); return { f: (r, i, rows) => dynGet(maybeParse(f(r, i, rows)), key), t: 'dynamic', name }; }
    err('Cannot access property "' + key + '" of a value of type ' + o.t, node.pos);
  }
  function dottedName(node) {
    if (node.k === 'col') return node.name;
    if (node.k === 'member') { const b = dottedName(node.obj); return b === null ? null : b + '.' + node.name; }
    return null;
  }
  function compileIndex(node, env) {
    const o = compile(node.obj, env);
    const ix = compile(node.idx, env);
    let name = o.name;
    if (name && ix.isConst) name = name + '_' + String(ix.v);
    if (o.t !== 'dynamic' && o.t !== 'string') err('Cannot index a value of type ' + o.t, node.pos);
    const f = o.f, parse = o.t === 'string';
    if (ix.isConst) {
      const key = K.isNumType(ix.t) ? ix.v : K.toStr(ix.v, ix.t);
      return { f: (r, i, rows) => dynGet(parse ? maybeParse(f(r, i, rows)) : f(r, i, rows), key), t: 'dynamic', name };
    }
    const g = ix.f, num = K.isNumType(ix.t), st = K.stringifier(ix.t);
    return { f: (r, i, rows) => { const k = g(r, i, rows); const ov = f(r, i, rows); return dynGet(parse ? maybeParse(ov) : ov, num ? k : (typeof k === 'number' ? k : st(k))); }, t: 'dynamic', name };
  }

  K.warn = function (env, msg, pos) {
    const ctx = env.ctx;
    if (!ctx || !ctx.warnings) return;
    if (ctx.warnings.some(w => w.msg === msg)) return;
    ctx.warnings.push({ msg, pos });
  };

  // ------------------------------------------------------------------ binary
  function compileBinary(node, env) {
    const op = node.op;
    if (op === 'and' || op === 'or') {
      const a = K.asBool(compile(node.l, env), node.l.pos), b = K.asBool(compile(node.r, env), node.r.pos);
      const fa = a.f, fb = b.f;
      if (op === 'and') return { f: (r, i, rows) => { const x = fa(r, i, rows); if (x === false) return false; const y = fb(r, i, rows); if (y === false) return false; return (x === null || y === null) ? null : true; }, t: 'bool' };
      return { f: (r, i, rows) => { const x = fa(r, i, rows); if (x === true) return true; const y = fb(r, i, rows); if (y === true) return true; return (x === null || y === null) ? null : false; }, t: 'bool' };
    }
    // search-mode: "Col:term"
    if (node.colon) {
      const a = compile(node.l, env);
      const term = node.r.k === 'searchterm' ? node.r.v : null;
      if (term === null) err('Expected a string after ":" in search', node.pos);
      return compileTermMatch(K.asString(a), term, env.searchCs);
    }
    let a = compile(node.l, env), b = compile(node.r, env);
    switch (op) {
      case '+': case '-': case '*': case '/': case '%': return compileArith(op, a, b, node, env);
      case '==': case '!=': case '<': case '<=': case '>': case '>=': return compileCompare(op, a, b, node, env);
      case '=~': case '!~': {
        const sa = K.asString(a), sb = K.asString(b), fa = sa.f, fb = sb.f, neg = op === '!~';
        if (sb.isConst) { const lv = sb.v.toLowerCase(); return { f: (r, i, rows) => (fa(r, i, rows).toLowerCase() === lv) !== neg, t: 'bool' }; }
        return { f: (r, i, rows) => (fa(r, i, rows).toLowerCase() === fb(r, i, rows).toLowerCase()) !== neg, t: 'bool' };
      }
      case 'matches regex': {
        const rx = K.constRegex(b, node.r.pos);
        const sa = K.asString(a), fa = sa.f;
        return { f: (r, i, rows) => rx.test(fa(r, i, rows)), t: 'bool' };
      }
    }
    return compileStringOp(op, a, b, node, env);
  }

  function compileStringOp(op, a, b, node, env) {
    let neg = false;
    if (op[0] === '!') { neg = true; op = op.slice(1); }
    let cs = false;
    if (op.endsWith('_cs')) { cs = true; op = op.slice(0, -3); }
    const sa = K.asString(a), sb = K.asString(b), fa = sa.f, fb = sb.f;
    const norm = cs ? (s) => s : (s) => s.toLowerCase();
    let test;
    switch (op) {
      case 'contains': test = (h, n) => h.indexOf(n) >= 0; break;
      case 'startswith': test = (h, n) => h.startsWith(n); break;
      case 'endswith': test = (h, n) => h.endsWith(n); break;
      case 'has': test = (h, n) => K.hasTerm(h, n, 0); break;
      case 'hasprefix': test = (h, n) => K.hasTerm(h, n, 1); break;
      case 'hassuffix': test = (h, n) => K.hasTerm(h, n, 2); break;
      default: err('Unknown operator ' + node.op, node.pos);
    }
    if (sb.isConst) {
      const n = norm(sb.v);
      if (neg) return { f: (r, i, rows) => !test(norm(fa(r, i, rows)), n), t: 'bool' };
      return { f: (r, i, rows) => test(norm(fa(r, i, rows)), n), t: 'bool' };
    }
    return { f: (r, i, rows) => test(norm(fa(r, i, rows)), norm(fb(r, i, rows))) !== neg, t: 'bool' };
  }

  function arithType(op, ta, tb, node) {
    const num = K.isNumType;
    if (num(ta) && num(tb)) {
      if (K.isIntType(ta) && K.isIntType(tb)) return (ta === 'int' && tb === 'int') ? 'int' : 'long';
      if (ta === 'decimal' || tb === 'decimal') return (ta === 'real' || tb === 'real') ? 'real' : 'decimal';
      return 'real';
    }
    const k = ta + op + tb;
    switch (k) {
      case 'datetime-datetime': return 'timespan';
      case 'datetime+timespan': case 'timespan+datetime': case 'datetime-timespan': return 'datetime';
      case 'timespan+timespan': case 'timespan-timespan': case 'timespan%timespan': return 'timespan';
      case 'timespan/timespan': return 'real';
    }
    if (ta === 'timespan' && num(tb) && (op === '*' || op === '/')) return 'timespan';
    if (num(ta) && tb === 'timespan' && op === '*') return 'timespan';
    if (ta === 'string' || tb === 'string') err('Operator "' + op + '" cannot be applied to strings — use strcat() to concatenate', node.pos);
    err('Operator "' + op + '" cannot be applied to ' + ta + ' and ' + tb, node.pos);
  }

  function compileArith(op, a, b, node, env) {
    if (a.t === 'dynamic' || b.t === 'dynamic') {
      // numeric arithmetic on dynamic values (lenient)
      const other = a.t === 'dynamic' ? b.t : a.t;
      if (other === 'datetime' || other === 'timespan') {
        if (a.t === 'dynamic') a = K.castTo(a, other === 'datetime' && op === '-' ? 'datetime' : other);
        if (b.t === 'dynamic') b = K.castTo(b, other === 'datetime' ? 'timespan' : other);
      } else { a = K.asNumber(a); b = K.asNumber(b); }
    }
    if (a.t === 'bool') a = K.castTo(a, 'long');
    if (b.t === 'bool') b = K.castTo(b, 'long');
    const t = arithType(op, a.t, b.t, node);
    const fa = a.f, fb = b.f;
    const intDiv = K.isIntType(t);
    let fn;
    switch (op) {
      case '+': fn = (x, y) => x + y; break;
      case '-': fn = (x, y) => x - y; break;
      case '*': fn = (x, y) => x * y; break;
      case '/':
        if (a.t === 'timespan' && b.t === 'timespan') fn = (x, y) => y === 0 ? null : x / y;
        else if (intDiv) fn = (x, y) => y === 0 ? null : Math.trunc(x / y);
        else fn = (x, y) => x / y;
        break;
      case '%':
        fn = intDiv ? (x, y) => y === 0 ? null : x % y : (x, y) => x % y; break;
    }
    if (a.isConst && b.isConst) { const v = (a.v === null || b.v === null) ? null : fn(a.v, b.v); return konst(v, t); }
    return { f: (r, i, rows) => { const x = fa(r, i, rows); if (x === null) return null; const y = fb(r, i, rows); if (y === null) return null; return fn(x, y); }, t };
  }

  // brings two compiled operands to a comparable representation
  function unify(a, b, node, env) {
    const ta = a.t, tb = b.t;
    if (ta === tb) return [a, b, ta === 'dynamic' ? 'dyn' : ta];
    if (K.isNumType(ta) && K.isNumType(tb)) return [a, b, 'real'];
    if (ta === 'dynamic') return [K.castTo(a, tb), b, tb];
    if (tb === 'dynamic') return [a, K.castTo(b, ta), ta];
    if ((ta === 'string' && tb === 'guid') || (ta === 'guid' && tb === 'string')) {
      const lo = (c) => { const s = K.asString(c), f = s.f; return s.isConst ? konst(s.v.toLowerCase(), 'string') : { f: (r, i, rows) => f(r, i, rows).toLowerCase(), t: 'string' }; };
      return [lo(a), lo(b), 'string'];
    }
    if (ta === 'string' && (K.isNumType(tb) || tb === 'datetime' || tb === 'timespan' || tb === 'bool')) {
      K.warn(env, 'Comparing ' + tb + ' with string: converted the string to ' + tb + ' (Azure Data Explorer would reject this query)', node.pos);
      return [K.castTo(a, tb), b, tb];
    }
    if (tb === 'string' && (K.isNumType(ta) || ta === 'datetime' || ta === 'timespan' || ta === 'bool')) {
      K.warn(env, 'Comparing ' + ta + ' with string: converted the string to ' + ta + ' (Azure Data Explorer would reject this query)', node.pos);
      return [a, K.castTo(b, ta), ta];
    }
    if (ta === 'bool' && K.isNumType(tb)) return [K.castTo(a, 'long'), b, 'real'];
    if (tb === 'bool' && K.isNumType(ta)) return [a, K.castTo(b, 'long'), 'real'];
    err('Cannot compare values of type ' + ta + ' and ' + tb, node.pos);
  }
  K.unify = unify;

  function compileCompare(op, a, b, node, env) {
    const u = unify(a, b, node, env);
    a = u[0]; b = u[1];
    const kind = u[2];
    const fa = a.f, fb = b.f;
    if (kind === 'dyn') {
      const eq = K.dynEquals, cmp = K.cmpValues;
      const fn = {
        '==': (x, y) => eq(x, y), '!=': (x, y) => !eq(x, y),
        '<': (x, y) => cmp(x, y) < 0, '<=': (x, y) => cmp(x, y) <= 0, '>': (x, y) => cmp(x, y) > 0, '>=': (x, y) => cmp(x, y) >= 0
      }[op];
      return { f: (r, i, rows) => { const x = fa(r, i, rows), y = fb(r, i, rows); if (x === null || y === null) return op === '!=' ? (x !== y) : (op === '==' ? x === y && false : null); return fn(x, y); }, t: 'bool' };
    }
    if (kind === 'string') {
      // strings are never null
      switch (op) {
        case '==': if (b.isConst) { const c = b.v; return { f: (r, i, rows) => fa(r, i, rows) === c, t: 'bool' }; } return { f: (r, i, rows) => fa(r, i, rows) === fb(r, i, rows), t: 'bool' };
        case '!=': if (b.isConst) { const c = b.v; return { f: (r, i, rows) => fa(r, i, rows) !== c, t: 'bool' }; } return { f: (r, i, rows) => fa(r, i, rows) !== fb(r, i, rows), t: 'bool' };
        case '<': return { f: (r, i, rows) => fa(r, i, rows) < fb(r, i, rows), t: 'bool' };
        case '<=': return { f: (r, i, rows) => fa(r, i, rows) <= fb(r, i, rows), t: 'bool' };
        case '>': return { f: (r, i, rows) => fa(r, i, rows) > fb(r, i, rows), t: 'bool' };
        case '>=': return { f: (r, i, rows) => fa(r, i, rows) >= fb(r, i, rows), t: 'bool' };
      }
    }
    // numbers, datetime, timespan, bool
    let fn;
    switch (op) {
      case '==': fn = (x, y) => x === y; break;
      case '!=': fn = (x, y) => x !== y; break;
      case '<': fn = (x, y) => x < y; break;
      case '<=': fn = (x, y) => x <= y; break;
      case '>': fn = (x, y) => x > y; break;
      case '>=': fn = (x, y) => x >= y; break;
    }
    if (b.isConst) {
      const c = b.v;
      if (c === null) return { f: () => null, t: 'bool' };
      switch (op) {
        case '==': return { f: (r, i, rows) => { const x = fa(r, i, rows); return x === null ? null : x === c; }, t: 'bool' };
        case '!=': return { f: (r, i, rows) => { const x = fa(r, i, rows); return x === null ? null : x !== c; }, t: 'bool' };
        case '>': return { f: (r, i, rows) => { const x = fa(r, i, rows); return x === null ? null : x > c; }, t: 'bool' };
        case '>=': return { f: (r, i, rows) => { const x = fa(r, i, rows); return x === null ? null : x >= c; }, t: 'bool' };
        case '<': return { f: (r, i, rows) => { const x = fa(r, i, rows); return x === null ? null : x < c; }, t: 'bool' };
        case '<=': return { f: (r, i, rows) => { const x = fa(r, i, rows); return x === null ? null : x <= c; }, t: 'bool' };
      }
    }
    return { f: (r, i, rows) => { const x = fa(r, i, rows); if (x === null) return null; const y = fb(r, i, rows); if (y === null) return null; return fn(x, y); }, t: 'bool' };
  }

  // ------------------------------------------------------------------ in / has_any / between
  // Evaluates the items of an in-list: returns { consts: [{v,t}], dyn: [compiled] }
  function inListItems(list, env) {
    const consts = [], dyns = [];
    for (const item of list) {
      if (K.isTabularNode(item, env.scope, env.ctx)) {
        const tbl = K.evalTabular(item, env.scope, env.ctx);
        if (!tbl.columns.length) continue;
        const t = tbl.columns[0].type;
        for (const row of tbl.rows) consts.push({ v: row[0], t });
        continue;
      }
      const c = compile(item, env);
      if (c.isConst) {
        if (c.t === 'dynamic' && Array.isArray(c.v)) { for (const x of c.v) consts.push({ v: x, t: 'dynamic' }); }
        else consts.push({ v: c.v, t: c.t });
      } else dyns.push(c);
    }
    return { consts, dyns };
  }

  function compileIn(node, env) {
    const a = compile(node.l, env);
    const items = inListItems(node.list, env);
    if (node.op === 'has_any' || node.op === 'has_all') return compileHasAnyAll(node, a, items, env);
    const ci = !!node.ci, neg = !!node.not;
    // decide comparison domain
    let dom;
    if (a.t === 'string' || a.t === 'guid' || ci) dom = 'str';
    else if (K.isNumType(a.t) || a.t === 'datetime' || a.t === 'timespan' || a.t === 'bool') dom = 'num';
    else dom = 'dyn';
    const norm = (v, t) => {
      if (dom === 'str') { let s = t === 'dynamic' ? K.dynToString(v) : K.toStr(v, t); return ci ? s.toLowerCase() : s; }
      if (dom === 'num') {
        if (v === null) return null;
        if (t === 'dynamic' || t === 'string') { if (a.t === 'datetime') return K.parseDatetime(v); if (a.t === 'timespan') return K.parseTimespan(v); if (a.t === 'bool') return K.toBool(v); return K.toNumber(v); }
        if (a.t === 'bool' && t === 'bool') return v;
        return v;
      }
      return K.groupKey(t === 'dynamic' ? v : K.convert(v, t, 'dynamic'));
    };
    const set = new Set();
    for (const c of items.consts) { const v = norm(c.v, c.t); if (v !== null) set.add(v); }
    const la = a.t === 'dynamic' && dom === 'str' ? K.dynToString : K.stringifier(a.t);
    const fa = a.f;
    const leftNorm = dom === 'str' ? (ci ? (v) => la(v).toLowerCase() : (v) => la(v)) : dom === 'num' ? (v) => v : (v) => K.groupKey(v);
    const dyns = items.dyns.map(c => ({ f: c.f, t: c.t }));
    if (!dyns.length) {
      return { f: (r, i, rows) => { const v = fa(r, i, rows); if (v === null && dom !== 'str') return neg ? true : false; return set.has(leftNorm(v)) !== neg; }, t: 'bool' };
    }
    return {
      f: (r, i, rows) => {
        const v = fa(r, i, rows);
        const lv = leftNorm(v);
        let hit = set.has(lv);
        if (!hit) for (const d of dyns) { const x = d.f(r, i, rows); if (d.t === 'dynamic' && Array.isArray(x)) { for (const e of x) if (norm(e, 'dynamic') === lv) { hit = true; break; } } else if (norm(x, d.t) === lv) hit = true; if (hit) break; }
        return hit !== neg;
      }, t: 'bool'
    };
  }

  function compileHasAnyAll(node, a, items, env) {
    const sa = K.asString(a), fa = sa.f;
    const all = node.op === 'has_all', neg = !!node.not;
    if (items.dyns.length) err(node.op + ' requires constant arguments', node.pos);
    const terms = [];
    for (const c of items.consts) { const s = (c.t === 'dynamic' ? K.dynToString(c.v) : K.toStr(c.v, c.t)).toLowerCase(); if (s !== '' || true) terms.push(s); }
    if (!terms.length) return konst(all ? !neg : neg, 'bool');
    const simple = terms.every(t => t.length && K.terms(t).length === 1 && K.terms(t)[0] === t);
    if (simple && terms.length > 4) {
      const set = new Set(terms);
      if (all) return { f: (r, i, rows) => { const ts = new Set(K.terms(fa(r, i, rows).toLowerCase())); for (const t of set) if (!ts.has(t)) return neg; return !neg; }, t: 'bool' };
      return { f: (r, i, rows) => { const ts = K.terms(fa(r, i, rows).toLowerCase()); for (const t of ts) if (set.has(t)) return !neg; return neg; }, t: 'bool' };
    }
    if (all) return { f: (r, i, rows) => { const h = fa(r, i, rows).toLowerCase(); for (const t of terms) if (!K.hasTerm(h, t, 0)) return neg; return !neg; }, t: 'bool' };
    return { f: (r, i, rows) => { const h = fa(r, i, rows).toLowerCase(); for (const t of terms) if (K.hasTerm(h, t, 0)) return !neg; return neg; }, t: 'bool' };
  }

  function compileBetween(node, env) {
    let a = compile(node.l, env), lo = compile(node.lo, env), hi = compile(node.hi, env);
    if (a.t === 'dynamic') a = K.asNumber(a);
    // datetime between (start .. timespan)
    if (a.t === 'datetime' && hi.t === 'timespan') {
      const flo = lo.f, fh = hi.f;
      hi = { f: (r, i, rows) => { const l = flo(r, i, rows), h = fh(r, i, rows); return l === null || h === null ? null : l + h; }, t: 'datetime' };
    }
    const u1 = unify(a, lo, node, env), u2 = unify(a, hi, node, env);
    const fa = u1[0].f, fl = u1[1].f, fh = u2[1].f, neg = node.not;
    return { f: (r, i, rows) => { const v = fa(r, i, rows); if (v === null) return null; const l = fl(r, i, rows), h = fh(r, i, rows); if (l === null || h === null) return null; return (v >= l && v <= h) !== neg; }, t: 'bool' };
  }

  // ------------------------------------------------------------------ search terms
  function termMatcher(term, cs) {
    // wildcards: "err*", "*err", "*err*" ; plain term -> has semantics
    let t = cs ? term : term.toLowerCase();
    const pre = t.startsWith('*'), suf = t.endsWith('*') && t.length > 1;
    if (pre) t = t.slice(1);
    if (suf) t = t.slice(0, -1);
    if (t.indexOf('*') >= 0) { const rx = new RegExp(t.split('*').map(x => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'), cs ? '' : 'i'); return (h) => rx.test(h); }
    if (pre && suf) return (h) => (cs ? h : h.toLowerCase()).indexOf(t) >= 0;
    if (suf) return (h) => K.hasTerm(cs ? h : h.toLowerCase(), t, 1);
    if (pre) return (h) => K.hasTerm(cs ? h : h.toLowerCase(), t, 2);
    return (h) => K.hasTerm(cs ? h : h.toLowerCase(), t, 0);
  }
  function compileTermMatch(sc, term, cs) {
    const m = termMatcher(term, cs), f = sc.f;
    return { f: (r, i, rows) => m(f(r, i, rows)), t: 'bool' };
  }
  function compileSearchTerm(node, env) {
    const m = termMatcher(node.v, env.searchCs);
    const strs = env.cols.map((c, idx) => ({ idx, s: K.stringifier(c.type) }));
    return { f: (r) => { for (let k = 0; k < strs.length; k++) { const x = r[strs[k].idx]; if (x === null || x === undefined || x === '') continue; if (m(strs[k].s(x))) return true; } return false; }, t: 'bool' };
  }

  // ------------------------------------------------------------------ calls
  function compileArgs(args, env) { return args.map(a => compile(a, env)); }
  K.compileArgs = compileArgs;

  function compileCall(node, env) {
    const name = node.name;
    const v = env.scope && env.scope.get(name);
    if (v && v.kind === 'func') {
      if (v.isTabular) err('"' + name + '" returns a table and cannot be used as a scalar value', node.pos);
      return compileUserFunc(v, node, env);
    }
    const special = K.SPECIAL[name];
    if (special) return special(node, env);
    if (K.AGG[name]) {
      if (env.agg) return env.agg(node, env);
      err('Aggregation function "' + name + '" can only be used in summarize, make-series, top-nested or similar', node.pos);
    }
    const def = K.FN[name];
    if (!def) {
      const sug = K.suggestFrom(name, Object.keys(K.FN).concat(Object.keys(K.SPECIAL), Object.keys(K.AGG)));
      err('Unknown function "' + name + '"' + (sug ? ' — did you mean "' + sug + '"?' : ''), node.pos);
    }
    if (node.args.length < def.min || node.args.length > def.max) {
      err('Function "' + name + '" expects ' + (def.min === def.max ? def.min : def.min + (def.max === Infinity ? '+' : '..' + def.max)) + ' argument(s) but got ' + node.args.length, node.pos);
    }
    const args = compileArgs(node.args, env);
    if (def.compile) return def.compile(args, env, node);
    return genericCall(def, args, env, node);
  }
  K.compileCall = compileCall;

  function genericCall(def, args, env, node) {
    const params = def.params || [];
    const fs = args.map((a, i) => wrapConv(a, params[Math.min(i, params.length - 1)] || 'any', node.args[i] && node.args[i].pos));
    const ret = typeof def.ret === 'function' ? def.ret(args, node) : def.ret;
    const fn = def.fn;
    const allConst = !def.volatile && args.every(a => a.isConst);
    let f;
    switch (fs.length) {
      case 0: f = () => fn(); break;
      case 1: { const a0 = fs[0]; f = (r, i, rows) => fn(a0(r, i, rows)); break; }
      case 2: { const a0 = fs[0], a1 = fs[1]; f = (r, i, rows) => fn(a0(r, i, rows), a1(r, i, rows)); break; }
      case 3: { const a0 = fs[0], a1 = fs[1], a2 = fs[2]; f = (r, i, rows) => fn(a0(r, i, rows), a1(r, i, rows), a2(r, i, rows)); break; }
      default: f = (r, i, rows) => fn.apply(null, fs.map(g => g(r, i, rows)));
    }
    if (allConst) { const v = f(null, 0, null); return konst(v === undefined ? null : v, ret); }
    return { f, t: ret };
  }
  K.genericCall = genericCall;

  // user-defined functions are inlined at compile time
  function compileUserFunc(fn, node, env) {
    const scope = fn.scope.child();
    const params = fn.params;
    if (node.args.length > params.length) err('Function "' + node.name + '" expects at most ' + params.length + ' argument(s)', node.pos);
    params.forEach((p, i) => {
      let c;
      if (i < node.args.length) {
        if (p.type === 'table') err('Tabular parameter "' + p.name + '" is not supported in a scalar function call', node.pos);
        c = compile(node.args[i], env);
        if (p.type && p.type !== 'dynamic' && c.t !== p.type && !(K.isNumType(c.t) && K.isNumType(p.type))) c = K.castTo(c, p.type);
      } else if (p.def) c = compile(p.def, K.makeEnv([], fn.scope, env.ctx));
      else err('Missing argument "' + p.name + '" for function "' + node.name + '"', node.pos);
      scope.set(p.name, c.isConst ? { kind: 'scalar', v: c.v, t: c.t } : { kind: 'expr', c });
    });
    const body = fn.body.stmts;
    for (let k = 0; k < body.length - 1; k++) K.execLet(body[k], scope, env.ctx, K.makeEnv([], scope, env.ctx, { agg: env.agg }));
    const last = body[body.length - 1];
    if (!last || last.k !== 'expr') err('Function body must end with an expression', node.pos);
    const benv = K.makeEnv([], scope, env.ctx, { agg: env.agg });
    // allow the body to see row columns only through parameters (KQL semantics)
    return compile(last.q, benv);
  }
  K.compileUserFunc = compileUserFunc;

  // registries
  K.FN = K.FN || {};
  K.SPECIAL = K.SPECIAL || {};
  K.AGG = K.AGG || {};
  K.def = function (name, spec) {
    spec.min = spec.min === undefined ? (spec.params ? spec.params.length : 0) : spec.min;
    spec.max = spec.max === undefined ? (spec.params ? spec.params.length : 0) : spec.max;
    spec.name = name;
    for (const n of String(name).split(',')) K.FN[n.trim()] = spec;
  };
})(globalThis.KQL = globalThis.KQL || {});
