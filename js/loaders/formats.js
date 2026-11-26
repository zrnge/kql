/* KQL Local — log format detection, parsing and type inference */
(function (K) {
  'use strict';

  // ------------------------------------------------------------------ names
  K.tableNameFromFile = function (fileName) {
    let base = String(fileName || 'Logs').replace(/^.*[\\/]/, '');
    base = base.replace(/\.(gz|gzip)$/i, '').replace(/\.(jsonl|ndjson|json|csv|tsv|psv|txt|log|evtx|xml|out|syslog|cef|leef)$/i, '');
    base = base.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    if (!base) base = 'Logs';
    if (/^\d/.test(base)) base = 'T_' + base;
    return base;
  };
  // Column names from files. By default they are made query-friendly so they can be typed without
  // ['bracket quoting']: wrapping quotes/brackets are removed and every run of characters that is not a
  // letter, digit or underscore becomes "_"  ("Event ID" -> Event_ID, "@timestamp" -> timestamp, "cs-method" -> cs_method).
  const RX_NOT_ID = /[^\p{L}\p{N}_]+/gu;
  K.friendlyName = function (s) {
    let n = String(s);
    let m;
    if ((m = /^\[\s*(["'])([\s\S]*)\1\s*\]$/.exec(n))) n = m[2];
    else if ((m = /^\[([\s\S]*)\]$/.exec(n))) n = m[1];
    if ((m = /^(["'`])([\s\S]*)\1$/.exec(n.trim()))) n = m[2];
    n = n.split(RX_NOT_ID).filter(Boolean).join('_');
    if (/^\p{N}/u.test(n)) n = '_' + n;
    return n;
  };
  const cleanHeader = (h, i, keep) => {
    let s = String(h === undefined || h === null ? '' : h).replace(/^\uFEFF/, '').trim();
    s = s.replace(/\s*\[(UTC|Local Time|Local)\]$/i, '');
    if (!keep) s = K.friendlyName(s);
    if (s === '') s = 'Column' + (i + 1);
    return s;
  };
  K.cleanHeader = cleanHeader;

  // ------------------------------------------------------------------ type inference
  const RX_LONG = /^-?(0|[1-9]\d{0,15})$/;
  // reals need a fraction or exponent; integers with leading zeros or >16 digits stay strings (ZIP codes, IDs)
  const RX_REAL = /^-?((0|[1-9]\d*)\.\d+|\.\d+|(0|[1-9]\d*)(\.\d+)?[eE][+-]?\d+)$/;
  const RX_BOOL = /^(true|false)$/i;

  // value kinds: 0 null/empty, 1 bool, 2 long, 3 real, 4 datetime, 5 dynamic, 6 string, 7 mixed-dynamic
  function textKind(s) {
    if (s === '' || s === null || s === undefined) return 0;
    const c = s.charCodeAt(0);
    if ((c >= 48 && c <= 57) || c === 45 || c === 46) {
      if (RX_LONG.test(s)) return 2;
      if (RX_REAL.test(s)) return 3;
      if (K.looksLikeDatetime(s)) return 4;
      return 6;
    }
    if (c === 116 || c === 102 || c === 84 || c === 70) { if (RX_BOOL.test(s)) return 1; }
    if ((c === 123 || c === 91) && s.length > 1) { const e = s.charCodeAt(s.length - 1); if ((c === 123 && e === 125) || (c === 91 && e === 93)) { try { JSON.parse(s); return 5; } catch (x) { return 6; } } }
    if (c >= 65 && c <= 90 && K.looksLikeDatetime(s)) return 4; // "Mon, 01 Jan ..." style are not matched by looksLikeDatetime; kept as string
    return 6;
  }
  function jsonKind(v) {
    if (v === null || v === undefined) return 0;
    switch (typeof v) {
      case 'boolean': return 1;
      case 'number': return Number.isInteger(v) ? 2 : 3;
      case 'string': return v === '' ? 0 : (K.looksLikeDatetime(v) ? 4 : 6);
      default: return 5;
    }
  }
  function mergeKind(a, b, fromText) {
    if (a === b || b === 0) return a;
    if (a === 0) return b;
    if ((a === 2 && b === 3) || (a === 3 && b === 2)) return 3;
    if (fromText) return 6;               // text columns degrade to string
    if ((a === 4 && b === 6) || (a === 6 && b === 4)) return 6;
    return 7;                              // json: mixed -> dynamic
  }
  const KIND_TYPE = ['string', 'bool', 'long', 'real', 'datetime', 'dynamic', 'string', 'dynamic'];
  function convertValue(v, type, fromText) {
    if (v === undefined || v === null) return type === 'string' ? '' : null;
    switch (type) {
      case 'string': return typeof v === 'string' ? v : (typeof v === 'object' ? K.dynToJson(v) : String(v));
      case 'bool': return typeof v === 'boolean' ? v : (v === '' ? null : /^true$/i.test(v));
      case 'long': case 'real': return typeof v === 'number' ? v : (v === '' ? null : Number(v));
      case 'datetime': return v === '' ? null : K.parseDatetime(v);
      case 'dynamic': {
        if (!fromText || typeof v !== 'string') return v;
        if (v === '') return null;
        const c = v.charCodeAt(0);
        if (c === 123 || c === 91) { try { return JSON.parse(v); } catch (e) { return v; } }
        return v;
      }
    }
    return v;
  }
  K.inferAndConvert = function (names, rowsOrRecords, opts) {
    // rowsOrRecords: array of arrays (aligned to names)
    opts = opts || {};
    const fromText = !!opts.fromText;
    const rows = rowsOrRecords;
    const n = names.length;
    const kinds = new Array(n).fill(0);
    const fixed = opts.types || {};
    const kindFn = fromText ? textKind : jsonKind;
    const limit = Math.min(rows.length, opts.sampleRows || 200000);
    for (let c = 0; c < n; c++) {
      if (fixed[names[c]]) continue;
      let k = 0;
      for (let r = 0; r < limit; r++) {
        const v = rows[r][c];
        if (v === undefined || v === null || v === '') continue;
        k = mergeKind(k, kindFn(v), fromText);
        if (k === 6 && fromText) break;
        if (k === 7) break;
      }
      kinds[c] = k;
    }
    const columns = names.map((nm, c) => ({ name: nm, type: fixed[nm] || (opts.noInference && fromText ? 'string' : KIND_TYPE[kinds[c]]) }));
    // convert in place
    for (let c = 0; c < n; c++) {
      const t = columns[c].type;
      if (t === 'string' && fromText) { for (let r = 0; r < rows.length; r++) { const v = rows[r][c]; if (v === undefined || v === null) rows[r][c] = ''; } continue; }
      let bad = false;
      for (let r = 0; r < rows.length; r++) {
        const v = convertValue(rows[r][c], t, fromText);
        if ((t === 'long' || t === 'real') && typeof v === 'number' && Number.isNaN(v)) bad = true;
        if (t === 'datetime' && v === null && rows[r][c] !== '' && rows[r][c] !== null && rows[r][c] !== undefined) bad = true;
        rows[r][c] = v;
        if (bad) break;
      }
      if (bad) { // value beyond the sample did not fit: fall back
        columns[c].type = fromText ? 'string' : 'dynamic';
        for (let r = 0; r < rows.length; r++) { /* re-derive from original is impossible after conversion; stringify */ const v = rows[r][c]; rows[r][c] = fromText ? (v === null || v === undefined ? '' : (typeof v === 'number' && t === 'datetime' ? K.fmtDatetime(v) : String(v))) : v; }
      }
    }
    return columns;
  };

  // records (objects) -> table
  class RecordCollector {
    constructor(fromText) { this.keys = []; this.index = new Map(); this.rows = []; this.fromText = !!fromText; }
    add(obj) {
      const row = [];
      for (const k in obj) {
        let i = this.index.get(k);
        if (i === undefined) { i = this.keys.length; this.keys.push(k); this.index.set(k, i); }
        row[i] = obj[k];
      }
      this.rows.push(row);
    }
    build(name, opts) {
      const n = this.keys.length;
      for (const r of this.rows) { if (r.length < n) r.length = n; }
      const keep = !!(opts && opts.keepNames);
      const names = dedupe(this.keys.map((k, i) => cleanHeader(k, i, keep)));
      const columns = K.inferAndConvert(names, this.rows, Object.assign({ fromText: this.fromText }, opts || {}));
      for (const r of this.rows) for (let c = 0; c < n; c++) if (r[c] === undefined) r[c] = columns[c].type === 'string' ? '' : null;
      return { name, columns, rows: this.rows };
    }
  }
  K.RecordCollector = RecordCollector;
  function dedupe(names) {
    const seen = new Set();
    return names.map(n => { const u = K.uniqueName(n, seen); seen.add(u); return u; });
  }
  K.dedupeNames = dedupe;

  // ------------------------------------------------------------------ detection
  const RX_SYSLOG_5424 = /^<(\d{1,3})>(\d{1,2})\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(-|(?:\[(?:[^\]\\]|\\.)*\])+)\s?([\s\S]*)$/;
  const RX_SYSLOG_3164 = /^(?:<(\d{1,3})>)?(?:(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)|([A-Z][a-z]{2}\s+\d{1,2}\s+(?:\d{4}\s+)?\d{2}:\d{2}:\d{2}(?:\.\d+)?))\s+(\S+)\s+([^:\[\s]+)(?:\[(\d+)\])?:\s?([\s\S]*)$/;
  const RX_APACHE = /^(\S+) (\S+) (\S+) \[([^\]]+)\] "([A-Z]+|-)(?: (\S+?))?(?: (HTTP\/[\d.]+))?" (\d{3}|-) (\d+|-)(?: "((?:[^"\\]|\\.)*)" "((?:[^"\\]|\\.)*)")?(.*)$/;
  const RX_CEF = /CEF:\s?\d+\|/;
  const RX_LEEF = /LEEF:\s?\d(?:\.\d)?\|/;
  const RX_KV = /(?:^|\s)[A-Za-z_][\w.\-]*=("[^"]*"|\S*)/g;
  const RX_LEAD_TS = /^\s*\[?(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?|[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}|\d{2}\/[A-Z][a-z]{2}\/\d{4}:\d{2}:\d{2}:\d{2}(?:\s[+-]\d{4})?)\]?/;

  K.detectFormat = function (sample, fileName) {
    const name = String(fileName || '').toLowerCase().replace(/\.(gz|gzip)$/, '');
    const s = sample.replace(/^﻿/, '');
    const trimmed = s.replace(/^\s+/, '');
    const lines = s.split(/\r?\n/).filter(l => l.trim() !== '').slice(0, 50);
    const frac = (rx) => lines.length ? lines.filter(l => rx.test(l)).length / lines.length : 0;
    if (/\.(jsonl|ndjson)$/.test(name)) return { format: 'ndjson' };
    const csvExt = /\.(csv|tsv|psv)$/.test(name);
    // a header row like ["Computer"],["Event ID"] is CSV, not a JSON array
    const bracketHeader = /^\[[^\]\n]*\]\s*[,;\t|]/.test(trimmed);
    if (trimmed[0] === '[' && !csvExt && !bracketHeader) return { format: 'json' };
    if (trimmed[0] === '{' && !csvExt) {
      const ls = trimmed.split(/\r?\n/).filter(l => l.trim());
      if (ls.length > 1) { let ok = 0; for (const l of ls.slice(0, 5)) { try { const v = JSON.parse(l); if (v && typeof v === 'object') ok++; } catch (e) { } } if (ok >= Math.min(2, ls.length - 1)) return { format: 'ndjson' }; }
      return { format: 'json' };
    }
    if (trimmed[0] === '<' && !/^<\d{1,3}>/.test(trimmed)) return { format: /<Event[\s>]/.test(s) ? 'xml-events' : 'xml' };
    if (/^#(Software|Version|Fields|Date):/m.test(s) && /^#Fields:/m.test(s)) return { format: 'w3c' };
    if (/^#separator\s/m.test(s) && /^#fields\t/m.test(s)) return { format: 'zeek' };
    if (frac(RX_CEF) > 0.5) return { format: 'cef' };
    if (frac(RX_LEEF) > 0.5) return { format: 'leef' };
    if (frac(RX_APACHE) > 0.6) return { format: 'apache' };
    if (frac(RX_SYSLOG_5424) > 0.6) return { format: 'syslog' };
    if (frac(RX_SYSLOG_3164) > 0.6) return { format: 'syslog' };
    if (/\.tsv$/.test(name)) return { format: 'csv', delim: '\t' };
    if (/\.psv$/.test(name)) return { format: 'csv', delim: '|' };
    let csvSample = s;
    let skipSep = false;
    const sepLine = /^sep=(.)\r?\n/.exec(s);
    if (sepLine) { csvSample = s.slice(sepLine[0].length); skipSep = true; }
    const d = sepLine ? sepLine[1] : K.detectDelimiter(csvSample);
    if (/\.csv$/.test(name)) return { format: 'csv', delim: d || ',', skipSep };
    const kvLines = lines.filter(l => { const m = l.match(RX_KV); return m && m.length >= 3; }).length;
    if (lines.length && kvLines / lines.length > 0.7) return { format: 'kv' };
    if (d && lines.length > 1) {
      const head = K.parseCsvLine(lines[0], d);
      const counts = lines.slice(0, 20).map(l => K.parseCsvLine(l, d).length);
      const consistent = counts.filter(c => c === head.length).length / counts.length > 0.8;
      const looksHeader = head.length > 1 && consistent && !RX_LEAD_TS.test(lines[0]) &&
        head.every(h => { const x = h.trim(); return x !== '' && x.length < 100 && !/^[\d.:\-\/ ]+$/.test(x) && !K.looksLikeDatetime(x); });
      if (looksHeader && (d !== ' ')) return { format: 'csv', delim: d, skipSep };
    }
    return { format: 'text' };
  };

  // ------------------------------------------------------------------ line parsers
  const FACILITY = ['kern', 'user', 'mail', 'daemon', 'auth', 'syslog', 'lpr', 'news', 'uucp', 'cron', 'authpriv', 'ftp', 'ntp', 'security', 'console', 'solaris-cron', 'local0', 'local1', 'local2', 'local3', 'local4', 'local5', 'local6', 'local7'];
  const SEVERITY = ['emerg', 'alert', 'crit', 'err', 'warning', 'notice', 'info', 'debug'];
  function parseSyslog(line) {
    let m = RX_SYSLOG_5424.exec(line);
    if (m) {
      const pri = +m[1];
      return { TimeGenerated: m[3] === '-' ? '' : m[3], HostName: m[4] === '-' ? '' : m[4], Facility: FACILITY[pri >> 3] || String(pri >> 3), SeverityLevel: SEVERITY[pri & 7], ProcessName: m[5] === '-' ? '' : m[5], ProcessID: m[6] === '-' ? '' : m[6], MsgId: m[7] === '-' ? '' : m[7], StructuredData: m[8] === '-' ? '' : m[8], SyslogMessage: m[9] };
    }
    m = RX_SYSLOG_3164.exec(line);
    if (m) {
      const pri = m[1] !== undefined ? +m[1] : null;
      const ts = K.parseDatetime(m[2] || m[3]);
      return { TimeGenerated: ts === null ? (m[2] || m[3]) : K.fmtDatetime(ts), HostName: m[4], Facility: pri === null ? '' : (FACILITY[pri >> 3] || String(pri >> 3)), SeverityLevel: pri === null ? '' : SEVERITY[pri & 7], ProcessName: m[5], ProcessID: m[6] || '', SyslogMessage: m[7] };
    }
    return null;
  }
  function parseApache(line) {
    const m = RX_APACHE.exec(line);
    if (!m) return null;
    const ts = K.parseDatetime(m[4]);
    return { TimeGenerated: ts === null ? m[4] : K.fmtDatetime(ts), ClientIP: m[1], Ident: m[2] === '-' ? '' : m[2], User: m[3] === '-' ? '' : m[3], Method: m[5] === '-' ? '' : m[5], Url: m[6] || '', Protocol: m[7] || '', Status: m[8] === '-' ? '' : m[8], Bytes: m[9] === '-' ? '0' : m[9], Referrer: m[10] === undefined || m[10] === '-' ? '' : m[10], UserAgent: m[11] === undefined || m[11] === '-' ? '' : m[11] };
  }
  const CEF_MAP = { act: 'DeviceAction', app: 'ApplicationProtocol', cat: 'DeviceEventCategory', cnt: 'EventCount', dhost: 'DestinationHostName', dmac: 'DestinationMACAddress', dntdom: 'DestinationNTDomain', dpid: 'DestinationProcessId', dproc: 'DestinationProcessName', dpt: 'DestinationPort', dst: 'DestinationIP', duid: 'DestinationUserID', duser: 'DestinationUserName', dvc: 'DeviceAddress', dvchost: 'DeviceName', end: 'EndTime', fname: 'FileName', fsize: 'FileSize', in: 'ReceivedBytes', msg: 'Message', out: 'SentBytes', outcome: 'EventOutcome', proto: 'Protocol', reason: 'Reason', request: 'RequestURL', requestClientApplication: 'RequestClientApplication', requestMethod: 'RequestMethod', rt: 'ReceiptTime', shost: 'SourceHostName', smac: 'SourceMACAddress', sntdom: 'SourceNTDomain', spid: 'SourceProcessId', sproc: 'SourceProcessName', spt: 'SourcePort', src: 'SourceIP', start: 'StartTime', suid: 'SourceUserID', suser: 'SourceUserName', fileHash: 'FileHash', filePath: 'FilePath', deviceExternalId: 'DeviceExternalID', externalId: 'ExternalID', sourceTranslatedAddress: 'SourceTranslatedAddress', destinationTranslatedAddress: 'DestinationTranslatedAddress', deviceInboundInterface: 'DeviceInboundInterface', deviceOutboundInterface: 'DeviceOutboundInterface' };
  function splitCefHeader(s, count) {
    const parts = []; let cur = '', i = 0;
    for (; i < s.length && parts.length < count; i++) {
      const c = s[i];
      if (c === '\\' && (s[i + 1] === '|' || s[i + 1] === '\\')) { cur += s[i + 1]; i++; continue; }
      if (c === '|') { parts.push(cur); cur = ''; continue; }
      cur += c;
    }
    return { parts, rest: s.slice(i) };
  }
  function parseCefExtension(ext) {
    const out = {};
    const re = /(?:^|\s)([A-Za-z0-9_.\-\[\]]+)=/g;
    const marks = []; let m;
    while ((m = re.exec(ext))) marks.push({ key: m[1], start: m.index + m[0].length, at: m.index });
    for (let k = 0; k < marks.length; k++) {
      const end = k + 1 < marks.length ? marks[k + 1].at : ext.length;
      let v = ext.slice(marks[k].start, end);
      v = v.replace(/\\=/g, '=').replace(/\\n/g, '\n').replace(/\\r/g, '\r').replace(/\\\\/g, '\\').trim();
      out[marks[k].key] = v;
    }
    return out;
  }
  function parseCef(line) {
    const idx = line.search(RX_CEF);
    if (idx < 0) return null;
    const prefix = line.slice(0, idx).trim();
    const body = line.slice(idx).replace(/^CEF:\s?/, '');
    const { parts, rest } = splitCefHeader(body, 7);
    if (parts.length < 7) return null;
    const rec = {};
    if (prefix) { const sl = parseSyslog(prefix + ' x: y'); if (sl) { rec.TimeGenerated = sl.TimeGenerated; rec.Computer = sl.HostName; } }
    rec.CefVersion = parts[0]; rec.DeviceVendor = parts[1]; rec.DeviceProduct = parts[2]; rec.DeviceVersion = parts[3];
    rec.DeviceEventClassID = parts[4]; rec.Activity = parts[5]; rec.LogSeverity = parts[6];
    const ext = parseCefExtension(rest);
    const extra = [];
    for (const k of Object.keys(ext)) {
      if (CEF_MAP[k]) rec[CEF_MAP[k]] = ext[k];
      else extra.push(k + '=' + ext[k]);
    }
    if (!rec.TimeGenerated && rec.ReceiptTime) { const t = /^\d{12,13}$/.test(rec.ReceiptTime) ? K.fmtDatetime(+rec.ReceiptTime) : rec.ReceiptTime; rec.TimeGenerated = t; }
    rec.AdditionalExtensions = extra.join(';');
    return rec;
  }
  function parseLeef(line) {
    const idx = line.search(RX_LEEF);
    if (idx < 0) return null;
    const prefix = line.slice(0, idx).trim();
    const body = line.slice(idx);
    const ver = /^LEEF:\s?(\d(?:\.\d)?)\|/.exec(body)[1];
    const { parts, rest } = splitCefHeader(body.replace(/^LEEF:\s?[\d.]+\|/, ''), ver === '2.0' ? 5 : 4);
    const rec = {};
    if (prefix) { const sl = parseSyslog(prefix + ' x: y'); if (sl) { rec.TimeGenerated = sl.TimeGenerated; rec.Computer = sl.HostName; } }
    rec.DeviceVendor = parts[0] || ''; rec.DeviceProduct = parts[1] || ''; rec.DeviceVersion = parts[2] || ''; rec.EventID = parts[3] || '';
    let delim = '\t';
    if (ver === '2.0' && parts[4]) { const d = parts[4]; delim = /^x[0-9a-f]+$/i.test(d) ? String.fromCharCode(parseInt(d.slice(1), 16)) : /^0x[0-9a-f]+$/i.test(d) ? String.fromCharCode(parseInt(d.slice(2), 16)) : d; }
    for (const pair of rest.split(delim)) { const e = pair.indexOf('='); if (e > 0) rec[pair.slice(0, e).trim()] = pair.slice(e + 1); }
    return rec;
  }
  function parseKv(line) {
    const rec = {};
    const lead = RX_LEAD_TS.exec(line);
    if (lead && !/^\s*[\w.]+=/.test(line)) rec.TimeGenerated = lead[1];
    const re = /(?:^|[\s,;])([A-Za-z_@][\w.\-@]*)=("((?:[^"\\]|\\.)*)"|'([^']*)'|[^\s,;]*)/g;
    let m, n = 0;
    while ((m = re.exec(line))) { const k = m[1]; if (k in rec) continue; rec[k] = m[3] !== undefined ? m[3].replace(/\\"/g, '"') : m[4] !== undefined ? m[4] : m[2]; n++; }
    return n ? rec : null;
  }

  // ------------------------------------------------------------------ ingestor
  class TextIngestor {
    constructor(det, name, opts) {
      this.det = det; this.name = name; this.opts = opts || {};
      this.fmt = det.format;
      this.rest = '';
      this.buf = [];          // full-text formats
      this.lineNo = 0;
      this.tables = [];
      this.warnings = [];
      const fmt = this.fmt;
      if (fmt === 'csv') {
        this.header = null; this.rows = [];
        this.firstSkipped = !det.skipSep;
        this.csv = new K.CsvParser(det.delim || ',', (rec) => this.onCsv(rec));
      } else if (fmt === 'json' || fmt === 'xml' || fmt === 'xml-events') {
        // need full text
      } else if (fmt === 'w3c' || fmt === 'zeek') {
        this.sections = []; this.cur = null; this.meta = {};
      } else {
        this.rc = new RecordCollector(fmt !== 'ndjson');
        if (fmt === 'text') this.textRows = [];
      }
    }
    onCsv(rec) {
      if (!this.firstSkipped) { this.firstSkipped = true; if (rec.length <= 2 && /^sep=/.test(rec[0])) return; }
      if (!this.header) { this.header = rec; return; }
      this.rows.push(rec);
    }
    push(chunk) {
      if (this.fmt === 'csv') { if (!this.started) { this.started = true; chunk = chunk.replace(/^﻿/, ''); } this.csv.push(chunk); return; }
      if (this.fmt === 'json' || this.fmt === 'xml' || this.fmt === 'xml-events') { this.buf.push(chunk); return; }
      const text = this.rest + chunk;
      let start = 0;
      for (;;) {
        const nl = text.indexOf('\n', start);
        if (nl < 0) break;
        let line = text.slice(start, nl);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        this.line(line);
        start = nl + 1;
      }
      this.rest = text.slice(start);
    }
    line(line) {
      this.lineNo++;
      if (this.lineNo === 1) line = line.replace(/^﻿/, '');
      switch (this.fmt) {
        case 'ndjson': {
          const t = line.trim(); if (!t) return;
          try { const v = JSON.parse(t); if (v && typeof v === 'object' && !Array.isArray(v)) this.rc.add(v); else this.rc.add({ value: v }); }
          catch (e) { if (this.warnings.length < 5) this.warnings.push('Line ' + this.lineNo + ' is not valid JSON and was stored in RawData'); this.rc.add({ RawData: line }); }
          return;
        }
        case 'syslog': {
          if (!line.trim()) return;
          const r = parseSyslog(line);
          if (r) { this.rc.add(r); this.last = r; return; }
          if (this.last) { this.last.SyslogMessage += '\n' + line; return; }
          this.rc.add({ SyslogMessage: line });
          return;
        }
        case 'apache': { if (!line.trim()) return; const r = parseApache(line); this.rc.add(r || { RawData: line }); return; }
        case 'cef': { if (!line.trim()) return; const r = parseCef(line); this.rc.add(r || { RawData: line }); return; }
        case 'leef': { if (!line.trim()) return; const r = parseLeef(line); this.rc.add(r || { RawData: line }); return; }
        case 'kv': { if (!line.trim()) return; const r = parseKv(line); this.rc.add(r || { RawData: line }); return; }
        case 'w3c': return this.w3cLine(line);
        case 'zeek': return this.zeekLine(line);
        default: {
          if (line === '' && this.opts.skipEmpty !== false) return;
          this.textRows.push(line);
        }
      }
    }
    w3cLine(line) {
      if (line.startsWith('#')) {
        const m = /^#Fields:\s*(.*)$/.exec(line);
        if (m) { this.cur = { fields: m[1].trim().split(/\s+/), rows: [] }; this.sections.push(this.cur); }
        return;
      }
      if (!line.trim() || !this.cur) return;
      const vals = line.split(' ');
      this.cur.rows.push(vals.map(v => v === '-' ? '' : v));
    }
    zeekLine(line) {
      if (line.startsWith('#')) {
        const sp = line.indexOf(line.startsWith('#separator') ? ' ' : '\t');
        const key = line.slice(1, sp < 0 ? undefined : sp), val = sp < 0 ? '' : line.slice(sp + 1);
        if (key === 'separator') this.meta.sep = val.replace(/\\x([0-9a-f]{2})/gi, (m, h) => String.fromCharCode(parseInt(h, 16)));
        else if (key === 'fields') { this.cur = { fields: val.split(this.meta.sep || '\t'), types: null, rows: [], path: this.meta.path }; this.sections.push(this.cur); }
        else if (key === 'types' && this.cur) this.cur.types = val.split(this.meta.sep || '\t');
        else this.meta[key] = val;
        return;
      }
      if (!line.trim() || !this.cur) return;
      this.cur.rows.push(line.split(this.meta.sep || '\t'));
    }
    end() {
      if (this.fmt === 'csv') {
        this.csv.end();
        if (!this.header) return [{ name: this.name, columns: [{ name: 'RawData', type: 'string' }], rows: [] }];
        const names = dedupe(this.header.map((h, i) => cleanHeader(h, i, this.opts.keepNames)));
        const n = names.length;
        for (const r of this.rows) { if (r.length > n) { r.length = n; } }
        const cols = K.inferAndConvert(names, this.rows, { fromText: true, noInference: this.opts.noInference });
        for (const r of this.rows) for (let c = 0; c < n; c++) if (r[c] === undefined) r[c] = cols[c].type === 'string' ? '' : null;
        return [{ name: this.name, columns: cols, rows: this.rows }];
      }
      if (this.rest) { const l = this.rest; this.rest = ''; if (this.fmt !== 'json' && this.fmt !== 'xml' && this.fmt !== 'xml-events') this.line(l.endsWith('\r') ? l.slice(0, -1) : l); }
      if (this.fmt === 'json') return [this.buildJson(this.buf.join(''))];
      if (this.fmt === 'xml-events') return [this.buildXmlEvents(this.buf.join(''))];
      if (this.fmt === 'xml') { const d = K.parseXml(this.buf.join('')); const rc = new RecordCollector(false); const arr = findRecordArray(d); (arr || [d]).forEach(x => rc.add(x && typeof x === 'object' && !Array.isArray(x) ? x : { value: x })); return [rc.build(this.name, { keepNames: this.opts.keepNames })]; }
      if (this.fmt === 'w3c') return this.sections.length ? [this.buildW3c()] : [];
      if (this.fmt === 'zeek') return this.buildZeek();
      if (this.fmt === 'text') {
        const lines = this.textRows;
        // add a TimeGenerated column when most lines start with a timestamp
        let withTs = 0; const sample = Math.min(lines.length, 500);
        for (let i = 0; i < sample; i++) if (RX_LEAD_TS.test(lines[i])) withTs++;
        const useTs = sample && withTs / sample > 0.6;
        const cols = useTs ? [{ name: 'TimeGenerated', type: 'datetime' }, { name: 'RawData', type: 'string' }] : [{ name: 'RawData', type: 'string' }];
        let lastTs = null;
        const rows = lines.map(l => { if (!useTs) return [l]; const m = RX_LEAD_TS.exec(l); if (m) { const t = K.parseDatetime(m[1].replace(',', '.')); if (t !== null) lastTs = t; } return [m ? lastTs : lastTs, l]; });
        return [{ name: this.name, columns: cols, rows }];
      }
      const t = this.rc.build(this.name, { types: FIXED_TYPES[this.fmt], keepNames: this.opts.keepNames });
      return [t];
    }
    buildJson(text) {
      let v;
      try { v = JSON.parse(text.replace(/^﻿/, '')); }
      catch (e) {
        // maybe concatenated JSON objects without newlines, or JSON lines after all
        const rc = new RecordCollector(false);
        const parts = splitConcatenatedJson(text);
        if (!parts) throw new Error('Invalid JSON: ' + e.message);
        parts.forEach(p => rc.add(p && typeof p === 'object' && !Array.isArray(p) ? p : { value: p }));
        return rc.build(this.name, { keepNames: this.opts.keepNames });
      }
      const rc = new RecordCollector(false);
      const arr = findRecordArray(v);
      if (arr) for (const x of arr) rc.add(x && typeof x === 'object' && !Array.isArray(x) ? (x._source && typeof x._source === 'object' && x._index !== undefined ? Object.assign({ _id: x._id, _index: x._index }, x._source) : x) : { value: x });
      else rc.add(v && typeof v === 'object' ? v : { value: v });
      return rc.build(this.name, { keepNames: this.opts.keepNames });
    }
    buildXmlEvents(text) {
      const rc = new RecordCollector(false);
      K.xmlTree(text, (el) => { if (el.name === 'Event' || el.name.endsWith(':Event')) { rc.add(K.windowsEventToRecord(el)); return true; } return false; });
      return rc.build(this.name, { types: { TimeCreated: 'datetime' } });
    }
    buildW3c() {
      // all sections must share fields; otherwise union by name
      const rc = new RecordCollector(true);
      for (const s of this.sections) for (const r of s.rows) { const o = {}; s.fields.forEach((f, i) => { o[f] = r[i] === undefined ? '' : r[i]; }); if (o.date !== undefined && o.time !== undefined) o.TimeGenerated = o.date + 'T' + o.time + 'Z'; rc.add(o); }
      const t = rc.build(this.name, { keepNames: this.opts.keepNames });
      // move TimeGenerated first
      const ti = t.columns.findIndex(c => c.name === 'TimeGenerated');
      if (ti > 0) { t.columns.unshift(t.columns.splice(ti, 1)[0]); t.rows.forEach(r => r.unshift(r.splice(ti, 1)[0])); }
      return t;
    }
    buildZeek() {
      const out = [];
      for (const s of this.sections) {
        const unset = this.meta.unset_field || '-', empty = this.meta.empty_field || '(empty)', setSep = this.meta.set_separator || ',';
        const cols = s.fields.map((f, i) => {
          const zt = s.types ? s.types[i] : 'string';
          let type = 'string';
          if (zt === 'time') type = 'datetime'; else if (zt === 'interval') type = 'timespan'; else if (/^(count|int|port)$/.test(zt)) type = 'long'; else if (zt === 'double') type = 'real'; else if (zt === 'bool') type = 'bool'; else if (/^(set|vector)\[/.test(zt)) type = 'dynamic';
          return { name: f, type, zt };
        });
        const rows = s.rows.map(r => cols.map((c, i) => {
          const v = r[i];
          if (v === undefined || v === unset) return c.type === 'string' ? '' : null;
          if (v === empty) return c.type === 'dynamic' ? [] : c.type === 'string' ? '' : null;
          switch (c.type) {
            case 'datetime': return parseFloat(v) * 1000;
            case 'timespan': return parseFloat(v) * 1000;
            case 'long': case 'real': return Number(v);
            case 'bool': return v === 'T';
            case 'dynamic': return v.split(setSep);
          }
          return v;
        }));
        const names = dedupe(cols.map((c, i) => cleanHeader(c.name, i, this.opts.keepNames)));
        out.push({ name: s.path ? K.tableNameFromFile(s.path) : this.name, columns: cols.map((c, i) => ({ name: names[i], type: c.type })), rows });
      }
      return out;
    }
  }
  K.TextIngestor = TextIngestor;
  const S = 'string';
  const FIXED_TYPES = {
    cef: { CefVersion: S, DeviceVendor: S, DeviceProduct: S, DeviceVersion: S, DeviceEventClassID: S, Activity: S, LogSeverity: S, Message: S, AdditionalExtensions: S, SourceIP: S, DestinationIP: S, TimeGenerated: 'datetime' },
    leef: { DeviceVendor: S, DeviceProduct: S, DeviceVersion: S, EventID: S, TimeGenerated: 'datetime' },
    syslog: { TimeGenerated: 'datetime', HostName: S, Facility: S, SeverityLevel: S, ProcessName: S, SyslogMessage: S, MsgId: S, StructuredData: S },
    apache: { TimeGenerated: 'datetime', ClientIP: S, Url: S, UserAgent: S, Referrer: S, User: S, Ident: S },
    kv: {}
  };

  const RECORD_KEYS = ['records', 'Records', 'value', 'events', 'Events', 'data', 'Data', 'logs', 'Logs', 'items', 'Items', 'results', 'Results', 'entries', 'rows', 'alerts', 'incidents', 'hits'];
  function findRecordArray(v) {
    if (Array.isArray(v)) return v;
    if (!v || typeof v !== 'object') return null;
    if (v.hits && v.hits.hits && Array.isArray(v.hits.hits)) return v.hits.hits;
    for (const k of RECORD_KEYS) if (Array.isArray(v[k]) && v[k].length && typeof v[k][0] === 'object') return v[k];
    // a single key holding an array of objects
    const ks = Object.keys(v);
    const arrKeys = ks.filter(k => Array.isArray(v[k]) && v[k].length && v[k][0] && typeof v[k][0] === 'object');
    if (arrKeys.length === 1 && ks.length <= 3) return v[arrKeys[0]];
    return null;
  }
  K.findRecordArray = findRecordArray;
  function splitConcatenatedJson(text) {
    const out = []; let depth = 0, start = -1, inS = false, esc = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (inS) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inS = false; continue; }
      if (c === '"') { inS = true; continue; }
      if (c === '{' || c === '[') { if (depth === 0) start = i; depth++; }
      else if (c === '}' || c === ']') { depth--; if (depth === 0 && start >= 0) { try { out.push(JSON.parse(text.slice(start, i + 1))); } catch (e) { return null; } start = -1; } if (depth < 0) return null; }
    }
    return out.length ? out : null;
  }

  // convenience: parse a whole text synchronously
  K.parseLogText = function (text, fileName, opts) {
    opts = opts || {};
    const det = opts.format ? { format: opts.format, delim: opts.delim } : K.detectFormat(text.slice(0, 65536), fileName);
    const ing = new TextIngestor(det, opts.tableName || K.tableNameFromFile(fileName), opts);
    const CH = 1 << 20;
    for (let i = 0; i < text.length; i += CH) ing.push(text.slice(i, i + CH));
    const tables = ing.end();
    tables.forEach(t => { t.format = det.format; });
    return { tables, format: det.format, warnings: ing.warnings };
  };
})(globalThis.KQL = globalThis.KQL || {});
