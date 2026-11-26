/* KQL Local — streaming CSV / TSV parser (RFC 4180, quoted fields with embedded newlines) */
(function (K) {
  'use strict';

  class CsvParser {
    constructor(delim, onRecord) {
      this.d = delim; this.onRecord = onRecord;
      this.field = ''; this.rec = []; this.inQ = false; this.afterQ = false; this.pendingCR = false;
      this.count = 0;
    }
    push(chunk) {
      const d = this.d;
      let field = this.field, rec = this.rec, inQ = this.inQ, afterQ = this.afterQ;
      let i = 0;
      const n = chunk.length;
      if (this.pendingCR) { this.pendingCR = false; if (chunk[0] === '\n') i = 1; }
      while (i < n) {
        const c = chunk[i];
        if (inQ) {
          if (c === '"') {
            if (i + 1 < n) { if (chunk[i + 1] === '"') { field += '"'; i += 2; continue; } inQ = false; afterQ = true; i++; continue; }
            // quote at chunk end: need lookahead — stash state
            this.field = field; this.rec = rec; this.inQ = true; this.afterQ = afterQ; this.tail = '"';
            this._carry = true;
            return this._finishChunkWithQuote();
          }
          // fast path: copy until next quote
          const q = chunk.indexOf('"', i);
          if (q < 0) { field += chunk.slice(i); i = n; break; }
          field += chunk.slice(i, q); i = q; continue;
        }
        if (c === d) { rec.push(field); field = ''; afterQ = false; i++; continue; }
        if (c === '\n' || c === '\r') {
          rec.push(field); field = ''; afterQ = false;
          this.emit(rec); rec = [];
          if (c === '\r') { if (i + 1 < n) { if (chunk[i + 1] === '\n') i++; } else this.pendingCR = true; }
          i++; continue;
        }
        if (c === '"' && field === '' && !afterQ) { inQ = true; i++; continue; }
        // lenient: whitespace before an opening quote ("a", "b") and after a closing quote is ignored
        if ((c === ' ' || c === '\t') && c !== d) {
          if (afterQ) { i++; continue; }
          if (field === '') {
            let j = i; while (j < n && (chunk[j] === ' ' || chunk[j] === '\t')) j++;
            if (j < n && chunk[j] === '"') { inQ = true; i = j + 1; continue; }
          }
        }
        // fast path: copy until next delimiter / newline / quote
        let j = i + 1;
        while (j < n) { const ch = chunk[j]; if (ch === d || ch === '\n' || ch === '\r') break; j++; }
        field += chunk.slice(i, j); i = j;
      }
      this.field = field; this.rec = rec; this.inQ = inQ; this.afterQ = afterQ;
    }
    _finishChunkWithQuote() { this._quoteAtEnd = true; }
    emit(rec) {
      if (rec.length === 1 && rec[0] === '') return; // blank line
      this.count++;
      this.onRecord(rec);
    }
    end() {
      if (this._quoteAtEnd) { this._quoteAtEnd = false; this.inQ = false; }
      if (this.field !== '' || this.rec.length) { this.rec.push(this.field); this.emit(this.rec); }
      this.field = ''; this.rec = [];
    }
  }
  // Handle a quote that falls exactly at the end of a chunk
  const origPush = CsvParser.prototype.push;
  CsvParser.prototype.push = function (chunk) {
    if (this._quoteAtEnd) {
      this._quoteAtEnd = false;
      if (chunk[0] === '"') { this.field += '"'; chunk = chunk.slice(1); this.inQ = true; }
      else { this.inQ = false; this.afterQ = true; }
    }
    return origPush.call(this, chunk);
  };
  K.CsvParser = CsvParser;

  K.parseCsvLine = function (line, delim) {
    let out = null;
    const p = new CsvParser(delim || ',', (r) => { if (!out) out = r; });
    p.push(line); p.end();
    return out || [];
  };

  // guess delimiter from a sample of lines (outside of quotes)
  K.detectDelimiter = function (sample) {
    const cands = [',', '\t', ';', '|'];
    const lines = sample.split(/\r?\n/).filter(l => l.trim() !== '').slice(0, 20);
    if (!lines.length) return null;
    let best = null, bestScore = 0;
    for (const d of cands) {
      const counts = lines.map(l => { let c = 0, q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === d && !q) c++; } return c; });
      const first = counts[0];
      if (!first) continue;
      const consistent = counts.filter(c => c === first).length / counts.length;
      const score = consistent * Math.min(first, 50) + (d === ',' ? 0.1 : 0);
      if (consistent >= 0.6 && score > bestScore) { bestScore = score; best = d; }
    }
    return best;
  };
})(globalThis.KQL = globalThis.KQL || {});
