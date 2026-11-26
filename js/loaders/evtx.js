/* KQL Local — Windows EVTX (binary XML event log) parser. Pure JS, no dependencies. */
(function (K) {
  'use strict';
  const CHUNK = 65536;
  const u16dec = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : null;
  const latin1 = typeof TextDecoder !== 'undefined' ? new TextDecoder('latin1') : null;
  const FILETIME_EPOCH = 11644473600000; // ms between 1601-01-01 and 1970-01-01

  function utf16(bytes, off, nChars) {
    if (nChars <= 0) return '';
    let s = u16dec.decode(bytes.subarray(off, off + nChars * 2));
    const z = s.indexOf('\u0000'); if (z >= 0) s = s.slice(0, z);
    return s;
  }
  const hex = (n, w) => { let s = n.toString(16); while (s.length < w) s = '0' + s; return s; };

  class EvtxChunk {
    constructor(bytes, dv, base) {
      this.b = bytes; this.dv = dv; this.base = base;
      this.names = new Map(); this.templates = new Map();
    }
    name(off) {
      let n = this.names.get(off);
      if (n !== undefined) return n;
      const p = this.base + off;
      const len = this.dv.getUint16(p + 6, true);
      n = utf16(this.b, p + 8, len);
      this.names.set(off, n);
      return n;
    }
    nameLen(off) { return 8 + this.dv.getUint16(this.base + off + 6, true) * 2 + 2; }

    // parse a token stream into a template node list. Returns {nodes, pos}
    // hasDep: element starts carry a 2-byte dependency id only inside template definitions;
    // elements placed directly in a record or in a nested BinXML value (type 0x21) omit it.
    parseNodes(pos, end, stopTokens, hasDep) {
      const dv = this.dv, b = this.b, base = this.base;
      const out = [];
      while (pos < end) {
        const tok = b[pos], t = tok & 0x0F;
        if (stopTokens && stopTokens.indexOf(t) >= 0) return { nodes: out, pos };
        switch (t) {
          case 0x00: return { nodes: out, pos: pos + 1 };
          case 0x0F: pos += 4; break;
          case 0x01: {
            const start = pos;
            pos += 1 + (hasDep ? 2 : 0);        // token + dependency id (template definitions only)
            pos += 4;                           // data size
            const nameOff = dv.getUint32(pos, true); pos += 4;
            if (tok & 0x40) pos += 4;           // attribute list size
            if (nameOff > start - base) pos += this.nameLen(nameOff);
            const el = { el: this.name(nameOff), attrs: [], kids: [] };
            // attributes
            while ((b[pos] & 0x0F) === 0x06) {
              const at = pos; pos += 1;
              const an = dv.getUint32(pos, true); pos += 4;
              if (an > at - base) pos += this.nameLen(an);
              const v = this.parseNodes(pos, end, [0x06, 0x02, 0x03, 0x04], hasDep);
              pos = v.pos;
              el.attrs.push({ name: this.name(an), val: v.nodes });
            }
            const close = b[pos] & 0x0F;
            if (close === 0x03) { pos += 1; }
            else if (close === 0x02) {
              pos += 1;
              const r = this.parseNodes(pos, end, [0x04], hasDep);
              pos = r.pos + 1;
              el.kids = r.nodes;
            } else throw new Error('EVTX: unexpected token 0x' + hex(b[pos], 2) + ' after element start at ' + pos);
            out.push(el);
            break;
          }
          case 0x05: {
            const vt = b[pos + 1];
            pos += 2;
            if (vt === 0x01) { const n = dv.getUint16(pos, true); out.push(utf16(b, pos + 2, n)); pos += 2 + n * 2; }
            else throw new Error('EVTX: unsupported value type ' + vt);
            break;
          }
          case 0x0D: case 0x0E:
            out.push({ sub: dv.getUint16(pos + 1, true), type: b[pos + 3], opt: t === 0x0E });
            pos += 4; break;
          case 0x07: { const n = dv.getUint16(pos + 1, true); out.push(utf16(b, pos + 3, n)); pos += 3 + n * 2; break; }
          case 0x08: out.push(String.fromCharCode(dv.getUint16(pos + 1, true))); pos += 3; break;
          case 0x09: { const st = pos; const no = dv.getUint32(pos + 1, true); pos += 5; if (no > st - base) pos += this.nameLen(no); const nm = this.name(no); out.push(({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[nm] || '&' + nm + ';'); break; }
          case 0x0A: { const st = pos; const no = dv.getUint32(pos + 1, true); pos += 5; if (no > st - base) pos += this.nameLen(no); break; }
          case 0x0B: { const n = dv.getUint16(pos + 1, true); pos += 3 + n * 2; break; }
          case 0x0C: {
            const r = this.templateInstance(pos);
            out.push({ inst: r.inst });
            pos = r.pos;
            break;
          }
          default: throw new Error('EVTX: unknown token 0x' + hex(tok, 2) + ' at ' + pos);
        }
      }
      return { nodes: out, pos };
    }

    template(defOff) {
      let tp = this.templates.get(defOff);
      if (tp) return tp;
      const p = this.base + defOff;
      const dataLen = this.dv.getUint32(p + 20, true);
      const r = this.parseNodes(p + 24, p + 24 + dataLen, null, true);
      tp = { nodes: r.nodes, len: 24 + dataLen };
      this.templates.set(defOff, tp);
      return tp;
    }

    // template instance at pos: returns { inst: {nodes, values}, pos }
    templateInstance(pos) {
      const dv = this.dv, b = this.b;
      const start = pos;
      const defOff = dv.getUint32(pos + 6, true);
      pos += 10;
      const tp = this.template(defOff);
      if (defOff > start - this.base) pos = this.base + defOff + tp.len; // resident template definition
      const count = dv.getUint32(pos, true); pos += 4;
      const decl = [];
      for (let i = 0; i < count; i++) { decl.push([dv.getUint16(pos, true), b[pos + 2]]); pos += 4; }
      const values = [];
      for (const [size, type] of decl) { values.push(this.value(pos, size, type)); pos += size; }
      return { inst: { nodes: tp.nodes, values }, pos };
    }

    value(pos, size, type) {
      const dv = this.dv, b = this.b;
      if (size === 0 && type !== 0x01) return null;
      switch (type) {
        case 0x00: return null;
        case 0x01: return utf16(b, pos, size >> 1).replace(/[\u0001-\u0008\u000B\u000C\u000E-\u001F]/g, '');
        case 0x02: { let s = latin1.decode(b.subarray(pos, pos + size)); const z = s.indexOf('\u0000'); return z >= 0 ? s.slice(0, z) : s; }
        case 0x03: return dv.getInt8(pos);
        case 0x04: return b[pos];
        case 0x05: return dv.getInt16(pos, true);
        case 0x06: return dv.getUint16(pos, true);
        case 0x07: return dv.getInt32(pos, true);
        case 0x08: return dv.getUint32(pos, true);
        case 0x09: return Number(dv.getBigInt64(pos, true));
        case 0x0A: return Number(dv.getBigUint64(pos, true));
        case 0x0B: return dv.getFloat32(pos, true);
        case 0x0C: return dv.getFloat64(pos, true);
        case 0x0D: return dv.getUint32(pos, true) !== 0 ? 'true' : 'false';
        case 0x0E: { let s = ''; for (let i = 0; i < size; i++) s += hex(b[pos + i], 2).toUpperCase(); return s; }
        case 0x0F: return '{' + (hex(dv.getUint32(pos, true), 8) + '-' + hex(dv.getUint16(pos + 4, true), 4) + '-' + hex(dv.getUint16(pos + 6, true), 4) + '-' + hex(b[pos + 8], 2) + hex(b[pos + 9], 2) + '-' + Array.from(b.subarray(pos + 10, pos + 16), x => hex(x, 2)).join('')).toUpperCase() + '}';
        case 0x10: return '0x' + (size === 8 ? dv.getBigUint64(pos, true).toString(16) : dv.getUint32(pos, true).toString(16));
        case 0x11: return K.fmtDatetime(filetime(dv, pos));
        case 0x12: { const y = dv.getUint16(pos, true), mo = dv.getUint16(pos + 2, true), d = dv.getUint16(pos + 6, true), h = dv.getUint16(pos + 8, true), mi = dv.getUint16(pos + 10, true), s = dv.getUint16(pos + 12, true), ms = dv.getUint16(pos + 14, true); return K.fmtDatetime(Date.UTC(y, mo - 1, d, h, mi, s, ms)); }
        case 0x13: {
          const rev = b[pos], cnt = b[pos + 1];
          let auth = 0; for (let i = 0; i < 6; i++) auth = auth * 256 + b[pos + 2 + i];
          let s = 'S-' + rev + '-' + auth;
          for (let i = 0; i < cnt; i++) s += '-' + dv.getUint32(pos + 8 + i * 4, true);
          return s;
        }
        case 0x14: return '0x' + hex(dv.getUint32(pos, true), 8);
        case 0x15: return '0x' + hex(Number(dv.getBigUint64(pos, true) >> 32n), 8) + hex(Number(dv.getBigUint64(pos, true) & 0xffffffffn), 8);
        case 0x21: { const r = this.parseNodes(pos, pos + size, null, false); return { xml: r.nodes }; }
        case 0x81: { if (K.evtxDebug) K.evtxDebug(b.subarray(pos, pos + size)); const s = utf16raw(b, pos, size >> 1); return s.split('\u0000').filter((x, i, a) => i < a.length - 1 || x !== ''); }
        default:
          if (type & 0x80) { // arrays of fixed-size values
            const sizes = { 0x83: 1, 0x84: 1, 0x85: 2, 0x86: 2, 0x87: 4, 0x88: 4, 0x89: 8, 0x8A: 8, 0x8B: 4, 0x8C: 8, 0x8D: 4, 0x8F: 16, 0x91: 8, 0x94: 4, 0x95: 8 };
            const el = sizes[type]; if (!el) return null;
            const arr = []; for (let o = 0; o + el <= size; o += el) arr.push(this.value(pos + o, el, type & 0x7f));
            return arr;
          }
          return null;
      }
    }
  }
  function utf16raw(bytes, off, n) { return n > 0 ? u16dec.decode(bytes.subarray(off, off + n * 2)) : ''; }
  function filetime(dv, pos) {
    const lo = dv.getUint32(pos, true), hi = dv.getUint32(pos + 4, true);
    // 100ns ticks since 1601 -> ms since 1970 (split to keep precision)
    const ticks = hi * 4294967296 + lo;
    return ticks / 1e4 - FILETIME_EPOCH;
  }

  // render template nodes with substitution values into {name, attrs, children} elements
  function render(nodes, values, out) {
    for (const n of nodes) {
      if (typeof n === 'string') { out.push(n); continue; }
      if (n.sub !== undefined) { pushValue(values[n.sub], out); continue; }
      if (n.inst) { render(n.inst.nodes, n.inst.values, out); continue; }
      if (n.el !== undefined) {
        const el = { name: n.el, attrs: {}, children: [] };
        for (const a of n.attrs) {
          const parts = [];
          for (const v of a.val) {
            if (typeof v === 'string') parts.push(v);
            else if (v.sub !== undefined) { const x = values[v.sub]; if (x !== null && x !== undefined) parts.push(Array.isArray(x) ? x.join(',') : (typeof x === 'object' ? '' : String(x))); else if (v.opt) { parts.length = 0; parts.__skip = true; } }
          }
          if (!parts.__skip) el.attrs[a.name] = parts.join('');
        }
        render(n.kids, values, el.children);
        out.push(el);
      }
    }
    return out;
  }
  function pushValue(x, out) {
    if (x === null || x === undefined) return;
    if (x.xml) { render(x.xml, [], out); return; }
    if (Array.isArray(x)) { out.push(x.join(',')); return; }
    out.push(String(x));
  }

  // Parse a whole EVTX file (ArrayBuffer / Uint8Array). onRecord(record) receives flattened records.
  K.parseEvtx = function (buf, onRecord, onProgress) {
    const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sig = String.fromCharCode.apply(null, bytes.subarray(0, 7));
    if (sig !== 'ElfFile') throw new Error('Not an EVTX file (missing ElfFile signature)');
    const headerSize = dv.getUint16(40, true) || 4096;
    let count = 0, errors = 0;
    const nChunks = Math.floor((bytes.length - headerSize) / CHUNK);
    for (let c = 0; c < nChunks; c++) {
      const base = headerSize + c * CHUNK;
      if (String.fromCharCode.apply(null, bytes.subarray(base, base + 7)) !== 'ElfChnk') continue;
      const chunk = new EvtxChunk(bytes, dv, base);
      const freeOff = dv.getUint32(base + 48, true);
      let pos = base + 512;
      const end = base + Math.min(freeOff || CHUNK, CHUNK);
      while (pos + 24 < end) {
        if (dv.getUint32(pos, true) !== 0x00002a2a) break;
        const size = dv.getUint32(pos + 4, true);
        if (size < 28 || pos + size > base + CHUNK) break;
        const recId = Number(dv.getBigUint64(pos + 8, true));
        const written = filetime(dv, pos + 16);
        try {
          const r = chunk.parseNodes(pos + 24, pos + size - 4, null, false);
          const tree = render(r.nodes, [], []);
          const ev = tree.find(x => typeof x !== 'string');
          const rec = ev ? K.windowsEventToRecord(ev) : {};
          if (rec.EventRecordID === null || rec.EventRecordID === undefined) rec.EventRecordID = recId;
          if (!rec.TimeCreated) rec.TimeCreated = K.fmtDatetime(written);
          onRecord(rec, ev);
          count++;
        } catch (e) {
          errors++;
          onRecord({ EventRecordID: recId, TimeCreated: K.fmtDatetime(written), ParseError: String(e.message || e) });
        }
        pos += size;
      }
      if (onProgress) onProgress(c + 1, nChunks);
    }
    return { count, errors };
  };

  K.isEvtx = (bytes) => bytes && bytes.length > 8 && bytes[0] === 0x45 && bytes[1] === 0x6c && bytes[2] === 0x66 && bytes[3] === 0x46 && bytes[4] === 0x69 && bytes[5] === 0x6c && bytes[6] === 0x65;

  K.evtxToTable = function (buf, name, onProgress) {
    const rc = new K.RecordCollector(false);
    const res = K.parseEvtx(buf, (rec) => rc.add(rec), onProgress);
    const t = rc.build(name, { types: { TimeCreated: 'datetime', EventID: 'long', EventRecordID: 'long', Level: 'long', Task: 'long', Opcode: 'long', ProcessID: 'long', ThreadID: 'long', EventData: 'dynamic', Provider: 'string', Channel: 'string', Computer: 'string', Keywords: 'string', UserID: 'string' } });
    t.format = 'evtx';
    t.parseErrors = res.errors;
    return t;
  };
})(globalThis.KQL = globalThis.KQL || {});
