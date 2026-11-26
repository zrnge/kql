/* KQL Local — Web Worker: holds the loaded tables, parses files and runs queries.
 * Loaded from a blob: URL so it inherits the page's Content-Security-Policy (connect-src 'none'). */
/* global importScripts */
(function () {
  'use strict';
  const base = self.KQL_BASE || '';
  const files = ['js/engine/core.js', 'js/engine/lexer.js', 'js/engine/parser.js', 'js/engine/compiler.js', 'js/engine/hashes.js',
    'js/engine/functions.js', 'js/engine/aggregates.js', 'js/engine/operators.js',
    'js/loaders/csv.js', 'js/loaders/xml.js', 'js/loaders/formats.js', 'js/loaders/evtx.js', 'js/samples.js'];
  const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;
  if (inWorker && !self.KQL_LOADED) importScripts.apply(null, files.map(f => base + f + (self.KQL_VERSION ? '?v=' + self.KQL_VERSION : '')));
  const K = self.KQL;

  K.makeService = function (postFn) {
  const db = new Map();
  const external = new Map();      // externaldata: URL / file name -> { name, url, text }
  let lastResult = null;
  const externalList = () => { const seen = new Set(), out = []; for (const e of external.values()) if (!seen.has(e)) { seen.add(e); out.push({ name: e.name, url: e.url, bytes: e.text.length }); } return out; };
  async function readAsText(file) {
    const head = await readHead(file, 4);
    if (isGzip(head)) { const bytes = await streamToBytes(decompressStream(file, 'gzip')); return new TextDecoder().decode(bytes); }
    return await file.text();
  }
  const post = (msg) => postFn(msg);
  const summary = (t) => ({ name: t.name, rows: t.rows.length, columns: t.columns, format: t.format || '', source: t.source || '', parseErrors: t.parseErrors || 0, warnings: t.warnings || [] });

  function uniqueTableName(name) {
    if (!db.has(name)) return name;
    let i = 2; while (db.has(name + '_' + i)) i++;
    return name + '_' + i;
  }
  function addTable(t, opts) {
    opts = opts || {};
    const target = opts.combineAs;
    if (target && db.has(target)) {
      const cur = db.get(target);
      const u = unionTwo(cur, t);
      u.name = target; u.format = cur.format === t.format ? cur.format : 'mixed'; u.source = [cur.source, t.source].filter(Boolean).join(', ');
      db.set(target, u);
      return u;
    }
    t.name = uniqueTableName(target || t.name);
    db.set(t.name, t);
    return t;
  }
  function unionTwo(a, b) {
    const cols = a.columns.map(c => ({ name: c.name, type: c.type }));
    const idx = new Map(cols.map((c, i) => [c.name, i]));
    for (const c of b.columns) {
      if (!idx.has(c.name)) { idx.set(c.name, cols.length); cols.push({ name: c.name, type: c.type }); }
      else { const cc = cols[idx.get(c.name)]; if (cc.type !== c.type) cc.type = K.isNumType(cc.type) && K.isNumType(c.type) ? 'real' : 'dynamic'; }
    }
    const conv = (v, from, to) => from === to ? v : (to === 'dynamic' ? K.convert(v, from, 'dynamic') : v);
    const rows = [];
    for (const r of a.rows) { const nr = new Array(cols.length).fill(null); a.columns.forEach((c, i) => { nr[idx.get(c.name)] = conv(r[i], c.type, cols[idx.get(c.name)].type); }); rows.push(nr); }
    for (const r of b.rows) { const nr = new Array(cols.length).fill(null); b.columns.forEach((c, i) => { nr[idx.get(c.name)] = conv(r[i], c.type, cols[idx.get(c.name)].type); }); rows.push(nr); }
    for (const r of rows) cols.forEach((c, i) => { if (r[i] === null && c.type === 'string') r[i] = ''; });
    return { columns: cols, rows };
  }

  // ------------------------------------------------------------------ file reading
  async function readHead(blob, n) { return new Uint8Array(await blob.slice(0, n).arrayBuffer()); }
  const isGzip = (b) => b.length > 2 && b[0] === 0x1f && b[1] === 0x8b;
  const isZip = (b) => b.length > 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

  async function streamToBytes(stream, onBytes) {
    const reader = stream.getReader(); const parts = []; let n = 0;
    for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); n += value.length; if (onBytes) onBytes(n); }
    const out = new Uint8Array(n); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function decompressStream(blob, kind) {
    if (typeof DecompressionStream === 'undefined') throw new Error('This browser cannot decompress ' + kind + ' files (DecompressionStream is missing). Decompress the file first.');
    return blob.stream().pipeThrough(new DecompressionStream(kind));
  }

  // minimal ZIP reader (stored + deflate entries)
  async function zipEntries(blob) {
    const size = blob.size;
    const tailLen = Math.min(size, 65557);
    const tail = new Uint8Array(await blob.slice(size - tailLen).arrayBuffer());
    const dv = new DataView(tail.buffer);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('ZIP: end of central directory not found');
    const count = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOff = dv.getUint32(eocd + 16, true);
    const cd = new Uint8Array(await blob.slice(cdOff, cdOff + cdSize).arrayBuffer());
    const cv = new DataView(cd.buffer);
    const dec = new TextDecoder();
    const entries = [];
    let p = 0;
    for (let i = 0; i < count; i++) {
      if (cv.getUint32(p, true) !== 0x02014b50) break;
      const method = cv.getUint16(p + 10, true), csize = cv.getUint32(p + 20, true), usize = cv.getUint32(p + 24, true);
      const nlen = cv.getUint16(p + 28, true), xlen = cv.getUint16(p + 30, true), clen = cv.getUint16(p + 32, true), lho = cv.getUint32(p + 42, true);
      const name = dec.decode(cd.subarray(p + 46, p + 46 + nlen));
      p += 46 + nlen + xlen + clen;
      if (name.endsWith('/') || /(^|\/)(__MACOSX|\.DS_Store)/.test(name)) continue;
      entries.push({ name, method, csize, usize, lho });
    }
    return entries.map(e => ({
      name: e.name.replace(/^.*\//, ''), path: e.name, size: e.usize,
      blob: async () => {
        const lh = new DataView(await blob.slice(e.lho, e.lho + 30).arrayBuffer());
        const start = e.lho + 30 + lh.getUint16(26, true) + lh.getUint16(28, true);
        const raw = blob.slice(start, start + e.csize);
        if (e.method === 0) return raw;
        if (e.method === 8) return new Blob([await streamToBytes(decompressStream(raw, 'deflate-raw'))]);
        throw new Error('ZIP entry "' + e.name + '" uses an unsupported compression method (' + e.method + ')');
      }
    }));
  }

  async function loadBlob(blob, fileName, opts, progress) {
    const head = await readHead(blob, 16);
    if (isZip(head)) {
      const entries = await zipEntries(blob);
      const out = [];
      for (const e of entries) {
        progress({ file: fileName + ' › ' + e.path, phase: 'extract' });
        out.push(...await loadBlob(await e.blob(), e.name, opts, progress));
      }
      return out;
    }
    let name = fileName;
    let stream = null, total = blob.size;
    if (isGzip(head)) { stream = decompressStream(blob, 'gzip'); name = fileName.replace(/\.(gz|gzip)$/i, ''); total = 0; }
    const tableName = opts.tableName || K.tableNameFromFile(name);
    // EVTX: needs the whole file
    const headBytes = stream ? null : head;
    if ((headBytes && K.isEvtx(headBytes)) || /\.evtx$/i.test(name)) {
      const bytes = stream ? await streamToBytes(stream) : new Uint8Array(await blob.arrayBuffer());
      if (!K.isEvtx(bytes)) throw new Error(fileName + ': not a valid EVTX file');
      const t = K.evtxToTable(bytes, tableName, (c, n) => progress({ file: fileName, pct: c / n }));
      t.source = fileName;
      return [t];
    }
    // text formats: stream through the decoder
    const s = (stream || blob.stream()).pipeThrough(new TextDecoderStream('utf-8'));
    const reader = s.getReader();
    let sample = '', ing = null, read = 0, det = null;
    const pending = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      read += value.length;
      if (!ing) {
        sample += value; pending.push(value);
        if (sample.length < 65536) continue;
        det = opts.format ? { format: opts.format, delim: opts.delim } : K.detectFormat(sample, name);
        ing = new K.TextIngestor(det, tableName, opts);
        for (const p of pending) ing.push(p);
        pending.length = 0; sample = '';
      } else ing.push(value);
      if (total) progress({ file: fileName, pct: Math.min(0.99, read / total) });
      else progress({ file: fileName, bytes: read });
    }
    if (!ing) {
      det = opts.format ? { format: opts.format, delim: opts.delim } : K.detectFormat(sample, name);
      ing = new K.TextIngestor(det, tableName, opts);
      for (const p of pending) ing.push(p);
    }
    const tables = ing.end();
    tables.forEach(t => { t.format = det.format; t.source = fileName; t.warnings = ing.warnings; });
    return tables;
  }

  // ------------------------------------------------------------------ results
  function resultPayload(res, maxRows) {
    return {
      tables: res.tables.map((t, i) => ({ index: i, name: t.name, columns: t.columns, rows: t.rows.slice(0, maxRows), totalRows: t.rows.length, render: t.render || null })),
      warnings: res.warnings, elapsedMs: res.elapsedMs
    };
  }
  function csvEscape(s) { return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
  function exportTable(t, format) {
    if (format === 'json') {
      const out = t.rows.map(r => { const o = {}; t.columns.forEach((c, i) => { const v = r[i]; o[c.name] = c.type === 'datetime' ? (v === null ? null : K.fmtDatetime(v)) : c.type === 'timespan' ? (v === null ? null : K.fmtTimespan(v)) : v; }); return o; });
      return JSON.stringify(out, null, 2);
    }
    if (format === 'ndjson') return t.rows.map(r => { const o = {}; t.columns.forEach((c, i) => { const v = r[i]; o[c.name] = c.type === 'datetime' ? (v === null ? null : K.fmtDatetime(v)) : c.type === 'timespan' ? (v === null ? null : K.fmtTimespan(v)) : v; }); return JSON.stringify(o); }).join('\n');
    const sep = format === 'tsv' ? '\t' : ',';
    const esc = format === 'tsv' ? (s) => s.replace(/[\t\r\n]/g, ' ') : csvEscape;
    const lines = [t.columns.map(c => esc(c.name)).join(sep)];
    const strs = t.columns.map(c => K.stringifier(c.type));
    for (const r of t.rows) lines.push(r.map((v, i) => esc(strs[i](v))).join(sep));
    return lines.join('\r\n');
  }

  // ------------------------------------------------------------------ network seal self-test (inside the worker)
  async function sealTest() {
    const out = { fetchBlocked: null, detail: '' };
    try { await fetch('https://example.com/kql-local-seal-test', { mode: 'no-cors', cache: 'no-store' }); out.fetchBlocked = false; out.detail = 'fetch succeeded'; }
    catch (e) { out.fetchBlocked = true; out.detail = String(e && e.message || e); }
    return out;
  }

  // ------------------------------------------------------------------ message handling
  return async (ev) => {
    const m = ev.data || {};
    const id = m.id;
    try {
      switch (m.cmd) {
        case 'ping': post({ id, type: 'done', version: self.KQL_VERSION || '' }); break;
        case 'seal': post({ id, type: 'done', seal: await sealTest() }); break;
        case 'load': {
          const added = [];
          for (const f of m.files) {
            const t0 = Date.now();
            const tables = await loadBlob(f, f.name, m.options || {}, (p) => post({ id, type: 'progress', progress: p }));
            for (const t of tables) { const a = addTable(t, m.options || {}); a.loadMs = Date.now() - t0; added.push(a.name); }
          }
          post({ id, type: 'done', added: Array.from(new Set(added)), tables: Array.from(db.values()).map(summary) });
          break;
        }
        case 'loadText': {
          const r = K.parseLogText(m.text, m.name || 'Pasted', { format: m.format, tableName: m.tableName, keepNames: m.keepNames });
          const added = r.tables.map(t => { t.source = 'pasted text'; return addTable(t, {}).name; });
          post({ id, type: 'done', added, tables: Array.from(db.values()).map(summary) });
          break;
        }
        case 'samples': {
          const added = [];
          for (const t of K.makeSamples(Date.now())) { if (db.has(t.name)) db.delete(t.name); t.source = 'built-in sample'; db.set(t.name, t); added.push(t.name); }
          post({ id, type: 'done', added, tables: Array.from(db.values()).map(summary) });
          break;
        }
        case 'tables': post({ id, type: 'done', tables: Array.from(db.values()).map(summary) }); break;
        case 'drop': db.delete(m.name); post({ id, type: 'done', tables: Array.from(db.values()).map(summary) }); break;
        case 'clear': db.clear(); external.clear(); lastResult = null; post({ id, type: 'done', tables: [], externals: [] }); break;
        case 'rename': {
          if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(m.to)) throw new Error('Table names must start with a letter or underscore and contain only letters, digits and underscores');
          if (db.has(m.to)) throw new Error('A table named "' + m.to + '" already exists');
          const t = db.get(m.from); if (!t) throw new Error('No table named "' + m.from + '"');
          db.delete(m.from); t.name = m.to; db.set(m.to, t);
          post({ id, type: 'done', tables: Array.from(db.values()).map(summary) });
          break;
        }
        case 'attachExternal': {
          const text = await readAsText(m.file);
          const k = K.externalKeys(m.url || m.file.name);
          const entry = { name: m.file.name, url: m.url || '', text };
          external.set(k.url, entry); external.set(k.noQuery, entry); external.set('name:' + k.name, entry);
          external.set('name:' + String(m.file.name).toLowerCase(), entry);
          post({ id, type: 'done', externals: externalList() });
          break;
        }
        case 'detachExternal': {
          for (const [key, e] of Array.from(external.entries())) if (e.name === m.name) external.delete(key);
          post({ id, type: 'done', externals: externalList() });
          break;
        }
        case 'externals': post({ id, type: 'done', externals: externalList() }); break;
        case 'query': {
          const res = K.run(m.text, db, { external });
          lastResult = res;
          post({ id, type: 'done', result: resultPayload(res, m.maxRows || 10000) });
          break;
        }
        case 'rows': { // fetch more rows of the last result
          const t = lastResult && lastResult.tables[m.table];
          post({ id, type: 'done', rows: t ? t.rows.slice(m.offset, m.offset + m.count) : [] });
          break;
        }
        case 'export': {
          const t = lastResult && lastResult.tables[m.table];
          if (!t) throw new Error('Run a query first');
          const text = exportTable(t, m.format);
          post({ id, type: 'done', text });
          break;
        }
        case 'exportTable': {
          const t = db.get(m.name); if (!t) throw new Error('No table named "' + m.name + '"');
          post({ id, type: 'done', text: exportTable(t, m.format) });
          break;
        }
        default: throw new Error('Unknown command ' + m.cmd);
      }
    } catch (e) {
      post({ id, type: 'error', message: String(e && e.message || e), pos: e && e.pos !== undefined ? e.pos : null, name: e && e.name, code: e && e.code || null, missing: e && e.missing || null });
    }
  };
  };
  if (inWorker) { self.onmessage = K.makeService((msg) => self.postMessage(msg)); self.KQL_WORKER_READY = true; }
})();
