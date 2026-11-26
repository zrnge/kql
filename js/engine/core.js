/*
 * KQL Local — core types, value helpers, formatting and parsing of scalar values.
 * Everything in this engine runs in the browser (or a Web Worker). Nothing here
 * performs any network access.
 *
 * Value representation (chosen for speed; the static type of every expression
 * is known at compile time, so values themselves carry no type tag):
 *   bool      -> true / false / null
 *   int/long  -> JS number (integral) / null
 *   real      -> JS number / null
 *   decimal   -> JS number / null           (approximation: no 128-bit decimal)
 *   string    -> JS string ('' for empty; strings are never null in KQL)
 *   datetime  -> JS number: milliseconds since Unix epoch (fractional = sub-ms) / null
 *   timespan  -> JS number: milliseconds (fractional allowed) / null
 *   guid      -> lowercase string / null
 *   dynamic   -> plain JS value: null | boolean | number | string | Array | Object
 */
(function (K) {
  'use strict';

  class KqlError extends Error {
    constructor(message, pos) {
      super(message);
      this.name = 'KqlError';
      if (pos !== undefined) this.pos = pos;
    }
  }
  K.KqlError = KqlError;
  K.err = function (msg, pos) { throw new KqlError(msg, pos); };

  // ---------------------------------------------------------------- types
  const TYPE_ALIASES = {
    bool: 'bool', boolean: 'bool',
    int: 'int', int32: 'int',
    long: 'long', int64: 'long',
    real: 'real', double: 'real', float: 'real',
    decimal: 'decimal',
    string: 'string',
    datetime: 'datetime', date: 'datetime',
    timespan: 'timespan', time: 'timespan',
    guid: 'guid', uniqueid: 'guid',
    dynamic: 'dynamic', object: 'dynamic'
  };
  K.TYPE_ALIASES = TYPE_ALIASES;
  K.normType = function (name, pos) {
    const t = TYPE_ALIASES[String(name).toLowerCase()];
    if (!t) K.err('Unknown type: ' + name, pos);
    return t;
  };
  K.isNumType = (t) => t === 'int' || t === 'long' || t === 'real' || t === 'decimal';
  K.isIntType = (t) => t === 'int' || t === 'long';
  K.CLR = {
    bool: 'System.SByte', int: 'System.Int32', long: 'System.Int64', real: 'System.Double',
    decimal: 'System.Data.SqlTypes.SqlDecimal', string: 'System.String', datetime: 'System.DateTime',
    timespan: 'System.TimeSpan', guid: 'System.Guid', dynamic: 'System.Object'
  };

  // ---------------------------------------------------------------- time constants
  const MS = { tick: 1e-4, microsecond: 1e-3, millisecond: 1, second: 1000, minute: 60000, hour: 3600000, day: 86400000 };
  K.MS = MS;
  K.EPOCH_TICKS = 621355968000000000; // .NET ticks at 1970-01-01 (precision limited to ~2^-53 relative)
  const UNIT_MS = {
    d: MS.day, day: MS.day, days: MS.day,
    h: MS.hour, hr: MS.hour, hrs: MS.hour, hour: MS.hour, hours: MS.hour,
    m: MS.minute, min: MS.minute, minute: MS.minute, minutes: MS.minute,
    s: MS.second, sec: MS.second, second: MS.second, seconds: MS.second,
    ms: 1, milli: 1, millis: 1, millisecond: 1, milliseconds: 1,
    microsecond: MS.microsecond, microseconds: MS.microsecond,
    nanosecond: 1e-6, nanoseconds: 1e-6,
    tick: MS.tick, ticks: MS.tick
  };
  K.UNIT_MS = UNIT_MS;

  // ---------------------------------------------------------------- formatting
  function pad(n, w) { let s = String(n); while (s.length < w) s = '0' + s; return s; }
  K.pad = pad;

  // fractional milliseconds -> ticks. Doubles hold epoch-ms with ~0.25us resolution, so values
  // that are within ~1 tick of a whole microsecond are snapped to it (exact for ms/us data).
  function fracTicks(f) {
    const t = f * 1e4, us = Math.round(f * 1e3);
    return Math.abs(t - us * 10) < 1.2 ? us * 10 : Math.round(t);
  }
  K.fracTicks = fracTicks;
  K.fmtDatetime = function (ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return '';
    let sec = Math.floor(ms / 1000);
    let ticks = fracTicks(ms - sec * 1000);
    if (ticks >= 1e7) { sec += 1; ticks -= 1e7; }
    if (ticks === 9999990) ticks = 9999999; // endofday()/endofmonth()... are stored as next - 1us
    const d = new Date(sec * 1000);
    if (isNaN(d.getTime())) return '';
    const y = d.getUTCFullYear();
    let s = (y < 0 ? '-' + pad(-y, 4) : pad(y, 4)) + '-' + pad(d.getUTCMonth() + 1, 2) + '-' + pad(d.getUTCDate(), 2) +
      'T' + pad(d.getUTCHours(), 2) + ':' + pad(d.getUTCMinutes(), 2) + ':' + pad(d.getUTCSeconds(), 2);
    if (ticks) s += '.' + pad(ticks, 7);
    return s + 'Z';
  };

  K.fmtTimespan = function (ms) {
    if (ms === null || ms === undefined || !isFinite(ms)) return '';
    let neg = ms < 0; if (neg) ms = -ms;
    let sec = Math.floor(ms / 1000);
    let ticks = fracTicks(ms - sec * 1000);
    if (ticks >= 1e7) { sec += 1; ticks -= 1e7; }
    const days = Math.floor(sec / 86400); sec -= days * 86400;
    const h = Math.floor(sec / 3600); sec -= h * 3600;
    const m = Math.floor(sec / 60); sec -= m * 60;
    let s = (neg ? '-' : '') + (days ? days + '.' : '') + pad(h, 2) + ':' + pad(m, 2) + ':' + pad(sec, 2);
    if (ticks) s += '.' + pad(ticks, 7);
    return s;
  };

  K.fmtReal = function (x) {
    if (x === null || x === undefined) return '';
    if (Number.isNaN(x)) return 'NaN';
    if (x === Infinity) return 'Infinity';
    if (x === -Infinity) return '-Infinity';
    if (Number.isInteger(x) && Math.abs(x) < 1e21) return String(x);
    const s = String(x);
    return s;
  };

  // dynamic -> JSON text (strings inside dynamic stay strings)
  K.dynToJson = function (v) {
    if (v === undefined) return '';
    try { return JSON.stringify(v, (k, x) => (typeof x === 'number' && !isFinite(x)) ? String(x) : x); } catch (e) { return String(v); }
  };
  // tostring() of a dynamic value: top-level strings without quotes, null -> ''
  K.dynToString = function (v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number') return K.fmtReal(v);
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    return K.dynToJson(v);
  };

  // value of static type t -> string (tostring semantics)
  K.toStr = function (v, t) {
    if (v === null || v === undefined) return '';
    switch (t) {
      case 'string': case 'guid': return v;
      case 'datetime': return K.fmtDatetime(v);
      case 'timespan': return K.fmtTimespan(v);
      case 'bool': return v ? 'true' : 'false';
      case 'int': case 'long': case 'real': case 'decimal': return K.fmtReal(v);
      case 'dynamic': return K.dynToString(v);
      default: return String(v);
    }
  };
  // returns a fast converter function for static type t
  K.stringifier = function (t) {
    switch (t) {
      case 'string': return (v) => (v === null || v === undefined) ? '' : v;
      case 'guid': return (v) => (v === null || v === undefined) ? '' : v;
      case 'datetime': return K.fmtDatetime;
      case 'timespan': return K.fmtTimespan;
      case 'bool': return (v) => v === null || v === undefined ? '' : (v ? 'true' : 'false');
      case 'dynamic': return K.dynToString;
      default: return K.fmtReal;
    }
  };

  // ---------------------------------------------------------------- datetime parsing
  const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11 };
  K.MONTHS = MONTHS;
  const RX_ISO = /^\s*(-?\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|UTC|GMT|[+-]\d{2}(?::?\d{2})?)?\s*$/i;
  const RX_SLASH_YMD = /^\s*(\d{4})\/(\d{1,2})\/(\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?)?\s*(Z|UTC|GMT|[+-]\d{2}(?::?\d{2})?)?\s*$/i;
  // US style used by Azure portal / Log Analytics CSV exports: 11/26/2026, 10:15:30.123 AM
  const RX_US = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4}),?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2})(?:[.,](\d+))?)?\s*(AM|PM)?)?\s*(Z|UTC|GMT|[+-]\d{2}(?::?\d{2})?)?\s*$/i;
  // RFC 822/1123/850: "Sat, 08 Nov 1997 09:55:06 GMT", "Saturday, 08-Nov-97 09:55:06 GMT"
  const RX_RFC = /^\s*(?:[A-Za-z]+,?\s+)?(\d{1,2})[\s-]([A-Za-z]{3,4})[\s-](\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(Z|UTC|GMT|[A-Z]{1,4}|[+-]\d{4})?\s*$/;
  // syslog / apache: "Nov 26 12:00:00", "26/Nov/2026:10:00:00 +0000", "Nov 26 2026 12:00:00"
  const RX_APACHE = /^\s*(\d{1,2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?:\s*([+-]\d{4}))?\s*$/;
  const RX_MON_D = /^\s*([A-Za-z]{3})\s+(\d{1,2})(?:\s+(\d{4}))?\s+(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?\s*$/;

  function tzOffsetMs(tz) {
    if (!tz) return 0;
    const u = tz.toUpperCase();
    if (u === 'Z' || u === 'UTC' || u === 'GMT' || u === 'UT') return 0;
    const named = { EST: -5, EDT: -4, CST: -6, CDT: -5, MST: -7, MDT: -6, PST: -8, PDT: -7 };
    if (named[u] !== undefined) return named[u] * 3600000;
    const m = /^([+-])(\d{2}):?(\d{2})?$/.exec(tz);
    if (!m) return 0;
    const v = (parseInt(m[2], 10) * 60 + (m[3] ? parseInt(m[3], 10) : 0)) * 60000;
    return m[1] === '-' ? -v : v;
  }
  function fracMs(f) {
    if (!f) return 0;
    // up to 7 digits = ticks; more are truncated
    return parseFloat('0.' + f) * 1000;
  }
  function mk(y, mo, d, h, mi, s, f, tz) {
    if (mo < 0 || mo > 11 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
    const base = Date.UTC(y, mo, d, h, mi, s);
    if (isNaN(base)) return null;
    // Date.UTC maps years 0..99 to 1900..1999
    let t = base;
    if (y >= 0 && y < 100) { const dd = new Date(base); dd.setUTCFullYear(y); t = dd.getTime(); }
    return t + fracMs(f) - tzOffsetMs(tz);
  }

  K.parseDatetime = function (s) {
    if (s === null || s === undefined) return null;
    if (typeof s === 'number') return s;
    s = String(s);
    if (s === '') return null;
    let m = RX_ISO.exec(s);
    if (m) return mk(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), m[7], m[8]);
    m = RX_SLASH_YMD.exec(s);
    if (m) return mk(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0), m[7], m[8]);
    m = RX_US.exec(s);
    if (m) {
      let h = +(m[4] || 0);
      if (m[8]) { const pm = m[8].toUpperCase() === 'PM'; if (h === 12) h = pm ? 12 : 0; else if (pm) h += 12; }
      return mk(+m[3], +m[1] - 1, +m[2], h, +(m[5] || 0), +(m[6] || 0), m[7], m[9]);
    }
    m = RX_RFC.exec(s);
    if (m) {
      const mo = MONTHS[m[2].toLowerCase()];
      if (mo !== undefined) {
        let y = +m[3]; if (m[3].length === 2) y += y < 50 ? 2000 : 1900;
        return mk(y, mo, +m[1], +m[4], +m[5], +(m[6] || 0), null, m[7]);
      }
    }
    m = RX_APACHE.exec(s);
    if (m) {
      const mo = MONTHS[m[2].toLowerCase()];
      if (mo !== undefined) return mk(+m[3], mo, +m[1], +m[4], +m[5], +m[6], null, m[7]);
    }
    m = RX_MON_D.exec(s);
    if (m) {
      const mo = MONTHS[m[1].toLowerCase()];
      if (mo !== undefined) {
        if (m[3]) return mk(+m[3], mo, +m[2], +m[4], +m[5], +m[6], m[7], m[8]);
        // no year (classic syslog): assume the most recent occurrence that is not in the future
        const nowY = new Date().getUTCFullYear();
        let t = mk(nowY, mo, +m[2], +m[4], +m[5], +m[6], m[7], m[8]);
        if (t !== null && t > Date.now() + 2 * 86400000) t = mk(nowY - 1, mo, +m[2], +m[4], +m[5], +m[6], m[7], m[8]);
        return t;
      }
    }
    return null;
  };

  // Quick check used by type inference (cheaper/stricter than parseDatetime)
  const RX_LOOKS_DT = /^\s*(\d{4}-\d{1,2}-\d{1,2}([T\s]\d{1,2}:\d{2}.*)?|\d{1,2}\/\d{1,2}\/\d{4},?\s+\d{1,2}:\d{2}.*|\d{4}\/\d{1,2}\/\d{1,2}([T\s]\d{1,2}:\d{2}.*)?)\s*$/;
  K.looksLikeDatetime = (s) => RX_LOOKS_DT.test(s) && K.parseDatetime(s) !== null;

  // ---------------------------------------------------------------- timespan parsing
  const RX_TS_UNIT = /^\s*(-?\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*$/;
  const RX_TS_CLOCK = /^\s*(-)?(?:(\d+)\.)?(\d{1,2}):(\d{1,2})(?::(\d{1,2})(?:\.(\d+))?)?\s*$/;
  K.parseTimespan = function (s) {
    if (s === null || s === undefined) return null;
    if (typeof s === 'number') return s;
    s = String(s).trim();
    if (s === '') return null;
    let m = RX_TS_UNIT.exec(s);
    if (m) { const u = UNIT_MS[m[2].toLowerCase()]; if (u === undefined) return null; return parseFloat(m[1]) * u; }
    m = RX_TS_CLOCK.exec(s);
    if (m) {
      const v = (+(m[2] || 0)) * MS.day + (+m[3]) * MS.hour + (+m[4]) * MS.minute + (+(m[5] || 0)) * MS.second + fracMs(m[6]);
      return m[1] ? -v : v;
    }
    // plain number = days (as in time(2))
    if (/^-?\d+(\.\d+)?$/.test(s)) return parseFloat(s) * MS.day;
    return null;
  };

  // ---------------------------------------------------------------- guid
  const RX_GUID = /^\s*[{(]?([0-9a-fA-F]{8})-?([0-9a-fA-F]{4})-?([0-9a-fA-F]{4})-?([0-9a-fA-F]{4})-?([0-9a-fA-F]{12})[})]?\s*$/;
  K.parseGuid = function (s) {
    if (s === null || s === undefined) return null;
    const m = RX_GUID.exec(String(s));
    if (!m) return null;
    return (m[1] + '-' + m[2] + '-' + m[3] + '-' + m[4] + '-' + m[5]).toLowerCase();
  };

  // ---------------------------------------------------------------- conversions
  K.toBool = function (v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'number') return isNaN(v) ? null : v !== 0;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase();
      if (s === 'true' || s === '1') return true;
      if (s === 'false' || s === '0') return false;
      return null;
    }
    return null;
  };
  K.toNumber = function (v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'number') return v;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'string') {
      const s = v.trim();
      if (s === '') return null;
      if (/^[+-]?0x[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
      const n = Number(s);
      if (!isNaN(n)) return n;
      const sl = s.toLowerCase();
      if (sl === 'nan') return NaN;
      if (sl === 'inf' || sl === '+inf' || sl === 'infinity') return Infinity;
      if (sl === '-inf' || sl === '-infinity') return -Infinity;
      return null;
    }
    return null;
  };
  K.toLong = function (v) {
    const n = K.toNumber(v);
    if (n === null || !isFinite(n)) return null;
    return Math.trunc(n);
  };

  // convert a value whose static type is `from` to static type `to`
  K.convert = function (v, from, to) {
    if (v === null || v === undefined) return to === 'string' ? '' : null;
    if (from === to) return v;
    switch (to) {
      case 'string': return K.toStr(v, from);
      case 'bool': return (from === 'datetime' || from === 'timespan') ? null : K.toBool(v);
      case 'int': case 'long': {
        if (from === 'datetime') return Math.round(v * 1e4) + K.EPOCH_TICKS; // .NET ticks since 0001-01-01
        if (from === 'timespan') return Math.trunc(v * 1e4); // ticks
        if (from === 'dynamic' && typeof v === 'object') return null;
        return K.toLong(v);
      }
      case 'real': case 'decimal': {
        if (from === 'datetime') return v * 1e4 + K.EPOCH_TICKS;
        if (from === 'timespan') return v * 1e4;
        if (from === 'dynamic' && typeof v === 'object') return null;
        return K.toNumber(v);
      }
      case 'datetime': {
        if (from === 'timespan') return null;
        if (K.isNumType(from)) return (v - K.EPOCH_TICKS) / 1e4; // .NET ticks -> ms
        if (typeof v === 'string') return K.parseDatetime(v);
        return null;
      }
      case 'timespan': {
        if (K.isNumType(from)) return v / 1e4; // ticks
        if (from === 'datetime') return null;
        if (typeof v === 'string') return K.parseTimespan(v);
        if (typeof v === 'number') return v / 1e4;
        return null;
      }
      case 'guid': return typeof v === 'string' ? K.parseGuid(v) : null;
      case 'dynamic': {
        switch (from) {
          case 'datetime': return K.fmtDatetime(v);
          case 'timespan': return K.fmtTimespan(v);
          case 'string': return v;
          default: return v;
        }
      }
    }
    return v;
  };

  // "cast-only" conversion used by mv-expand ... to typeof(t)
  K.castDynamic = function (v, to) {
    if (v === null || v === undefined) return to === 'string' ? '' : null;
    switch (to) {
      case 'string': return typeof v === 'string' ? v : K.dynToString(v);
      case 'int': case 'long': return typeof v === 'number' ? Math.trunc(v) : (typeof v === 'string' ? K.toLong(v) : null);
      case 'real': case 'decimal': return typeof v === 'number' ? v : (typeof v === 'string' ? K.toNumber(v) : null);
      case 'bool': return typeof v === 'boolean' ? v : K.toBool(v);
      case 'datetime': return typeof v === 'string' ? K.parseDatetime(v) : null;
      case 'timespan': return typeof v === 'string' ? K.parseTimespan(v) : null;
      case 'guid': return typeof v === 'string' ? K.parseGuid(v) : null;
      default: return v;
    }
  };

  // ---------------------------------------------------------------- comparison
  // Generic total ordering used by sort / min / max / dynamic comparisons.
  K.cmpValues = function (a, b) {
    if (a === b) return 0;
    if (a === null || a === undefined) return -1;
    if (b === null || b === undefined) return 1;
    const ta = typeof a, tb = typeof b;
    if (ta === 'number' && tb === 'number') {
      if (Number.isNaN(a)) return Number.isNaN(b) ? 0 : -1;
      if (Number.isNaN(b)) return 1;
      return a < b ? -1 : a > b ? 1 : 0;
    }
    if (ta === 'string' && tb === 'string') return a < b ? -1 : a > b ? 1 : 0;
    if (ta === 'boolean' && tb === 'boolean') return (a ? 1 : 0) - (b ? 1 : 0);
    const sa = ta === 'object' ? K.dynToJson(a) : String(a);
    const sb = tb === 'object' ? K.dynToJson(b) : String(b);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  };

  K.dynEquals = function (a, b) {
    if (a === b) return true;
    if (a === null || b === null || a === undefined || b === undefined) return false;
    if (typeof a === 'object' || typeof b === 'object') return K.dynToJson(a) === K.dynToJson(b);
    return false;
  };

  // key for grouping (Map keys): makes a primitive key out of any value
  K.groupKey = function (v) {
    if (v === null || v === undefined) return '\u0000null';
    if (typeof v === 'object') return '\u0000j' + K.dynToJson(v);
    if (typeof v === 'number' && Number.isNaN(v)) return '\u0000nan';
    return v;
  };

  // ---------------------------------------------------------------- tables
  // Table = { name?, columns: [{name, type}], rows: [[...]] }
  K.makeTable = function (columns, rows, name) {
    return { name: name || '', columns: columns, rows: rows || [] };
  };
  K.colIndex = function (table, name) {
    for (let i = 0; i < table.columns.length; i++) if (table.columns[i].name === name) return i;
    return -1;
  };
  // unique column name helper: name, name1, name2...
  K.uniqueName = function (name, taken) {
    if (!taken.has(name)) return name;
    let i = 1;
    while (taken.has(name + i)) i++;
    return name + i;
  };

  // hashing of strings (for has-term matching)
  K.isAlnum = function (c) {
    const code = c.charCodeAt(0);
    return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code > 127;
  };

  // lenient JSON-ish parser for dynamic() literals (supports single quotes, unquoted keys,
  // trailing commas, nested datetime(...)/timespan literals as strings)
  K.parseDynamicLiteral = function (src) {
    let i = 0;
    const s = src;
    function ws() { while (i < s.length && /\s/.test(s[i])) i++; }
    function val() {
      ws();
      const c = s[i];
      if (c === '{') {
        i++; const o = {}; ws();
        if (s[i] === '}') { i++; return o; }
        for (;;) {
          ws();
          let k;
          if (s[i] === '"' || s[i] === "'") k = str(); else { const st = i; while (i < s.length && /[\w$@.-]/.test(s[i])) i++; k = s.slice(st, i); }
          ws(); if (s[i] !== ':') K.err('Invalid dynamic literal: expected ":" at ' + i); i++;
          o[k] = val(); ws();
          if (s[i] === ',') { i++; ws(); if (s[i] === '}') { i++; return o; } continue; }
          if (s[i] === '}') { i++; return o; }
          K.err('Invalid dynamic literal near: ' + s.slice(i, i + 10));
        }
      }
      if (c === '[') {
        i++; const a = []; ws();
        if (s[i] === ']') { i++; return a; }
        for (;;) {
          a.push(val()); ws();
          if (s[i] === ',') { i++; ws(); if (s[i] === ']') { i++; return a; } continue; }
          if (s[i] === ']') { i++; return a; }
          K.err('Invalid dynamic literal near: ' + s.slice(i, i + 10));
        }
      }
      if (c === '"' || c === "'") return str();
      if (c === '@' && (s[i + 1] === '"' || s[i + 1] === "'")) { i++; const q = s[i++]; const st = i; while (i < s.length && s[i] !== q) i++; const r = s.slice(st, i); i++; return r; }
      const m = /^(-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/.exec(s.slice(i));
      if (m) {
        i += m[1].length;
        // timespan literal inside dynamic e.g. [1d]
        const u = /^[a-zA-Z]+/.exec(s.slice(i));
        if (u && UNIT_MS[u[0]] !== undefined) { i += u[0].length; return K.fmtTimespan(parseFloat(m[1]) * UNIT_MS[u[0]]); }
        return Number(m[1]);
      }
      const w = /^[A-Za-z_]\w*/.exec(s.slice(i));
      if (w) {
        i += w[0].length;
        if (w[0] === 'true') return true;
        if (w[0] === 'false') return false;
        if (w[0] === 'null') return null;
        ws();
        if (s[i] === '(') { // datetime(...), timespan(...), guid(...)
          const st = ++i; let depth = 1;
          while (i < s.length && depth) { if (s[i] === '(') depth++; else if (s[i] === ')') depth--; i++; }
          const inner = s.slice(st, i - 1).trim();
          const t = TYPE_ALIASES[w[0].toLowerCase()];
          if (t === 'datetime') return K.fmtDatetime(K.parseDatetime(inner));
          if (t === 'timespan') return K.fmtTimespan(K.parseTimespan(inner));
          if (t === 'guid') return K.parseGuid(inner);
          if (t === 'long' || t === 'int' || t === 'real') return inner === 'null' ? null : Number(inner);
          return inner;
        }
        return w[0];
      }
      K.err('Invalid dynamic literal near: ' + s.slice(i, i + 10));
    }
    function str() {
      const q = s[i++]; let out = '';
      while (i < s.length && s[i] !== q) {
        if (s[i] === '\\') {
          i++; const e = s[i];
          if (e === 'n') out += '\n'; else if (e === 't') out += '\t'; else if (e === 'r') out += '\r';
          else if (e === 'u') { out += String.fromCharCode(parseInt(s.substr(i + 1, 4), 16)); i += 4; }
          else out += e;
          i++;
        } else out += s[i++];
      }
      i++;
      return out;
    }
    const v = val(); ws();
    if (i < s.length) K.err('Invalid dynamic literal: unexpected "' + s.slice(i, i + 10) + '"');
    return v;
  };

})(globalThis.KQL = globalThis.KQL || {});
