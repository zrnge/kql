/* KQL Local — tokenizer */
(function (K) {
  'use strict';

  const HYPHENATED = new Set([
    'project-away', 'project-keep', 'project-rename', 'project-reorder', 'project-smart',
    'mv-expand', 'mv-apply', 'parse-where', 'parse-kv', 'make-series', 'top-nested',
    'top-hitters', 'sample-distinct', 'make-graph', 'graph-match', 'graph-merge'
  ]);
  const NEG_WORD_OPS = new Set([
    'contains', 'contains_cs', 'has', 'has_cs', 'hasprefix', 'hasprefix_cs', 'hassuffix', 'hassuffix_cs',
    'startswith', 'startswith_cs', 'endswith', 'endswith_cs', 'in', 'between', 'has_any', 'has_all', 'matches'
  ]);
  // constructors whose argument is raw literal text, e.g. datetime(2024-01-01 10:00)
  const RAW_LITERALS = new Set([
    'datetime', 'timespan', 'time', 'guid', 'dynamic', 'int', 'long', 'real', 'double',
    'decimal', 'bool', 'boolean', 'int64', 'int32', 'uniqueid'
  ]);
  K.HYPHENATED = HYPHENATED;

  const RX_ULETTER = /\p{L}/u, RX_UALNUM = /[\p{L}\p{N}]/u;
  function isIdStart(c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || c === '$' || (c > '\x7f' && RX_ULETTER.test(c)); }
  function isIdChar(c) { return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c === '_' || (c >= '0' && c <= '9') || (c > '\x7f' && RX_UALNUM.test(c)); }
  function isDigit(c) { return c >= '0' && c <= '9'; }

  K.tokenize = function (src) {
    const toks = [];
    let i = 0;
    const n = src.length;
    const push = (t, v, s, extra) => { const tok = { t, v, s, e: i }; if (extra) Object.assign(tok, extra); toks.push(tok); return tok; };

    while (i < n) {
      const c = src[i];
      // whitespace
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === ' ') { i++; continue; }
      // comments
      if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
      if (c === '/' && src[i + 1] === '*') { const e = src.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
      const s = i;

      // multi-line string ```...``` or ~~~...~~~
      if ((c === '`' && src.startsWith('```', i)) || (c === '~' && src.startsWith('~~~', i))) {
        const q = src.substr(i, 3);
        const e = src.indexOf(q, i + 3);
        if (e < 0) K.err('Unterminated multi-line string literal', s);
        const v = src.slice(i + 3, e);
        i = e + 3; push('str', v, s); continue;
      }

      // strings, verbatim strings, obfuscated strings
      if (c === '"' || c === "'" || ((c === '@' || c === 'h' || c === 'H') && (src[i + 1] === '"' || src[i + 1] === "'" || (src[i + 1] === '@' && (src[i + 2] === '"' || src[i + 2] === "'"))))) {
        let verbatim = false;
        if (c === 'h' || c === 'H') { i++; }
        if (src[i] === '@') { verbatim = true; i++; }
        const q = src[i++];
        let out = '';
        for (;;) {
          if (i >= n || src[i] === '\n' && !verbatim) K.err('Unterminated string literal', s);
          const ch = src[i];
          if (verbatim) {
            if (ch === q) { if (src[i + 1] === q) { out += q; i += 2; continue; } i++; break; }
            out += ch; i++; continue;
          }
          if (ch === '\\') {
            const e = src[i + 1];
            switch (e) {
              case 'n': out += '\n'; break; case 't': out += '\t'; break; case 'r': out += '\r'; break;
              case '0': out += '\0'; break; case 'b': out += '\b'; break; case 'f': out += '\f'; break;
              case 'v': out += '\v'; break; case 'a': out += '\x07'; break;
              case 'u': out += String.fromCharCode(parseInt(src.substr(i + 2, 4), 16)); i += 4; break;
              case 'x': out += String.fromCharCode(parseInt(src.substr(i + 2, 2), 16)); i += 2; break;
              default: out += e;
            }
            i += 2; continue;
          }
          if (ch === q) { i++; break; }
          out += ch; i++;
        }
        push('str', out, s); continue;
      }

      // numbers & timespan literals
      if (isDigit(c) || (c === '.' && isDigit(src[i + 1] || '') && (toks.length === 0 || !['id', 'num', 'str', 'ts', 'raw'].includes(toks[toks.length - 1].t) && toks[toks.length - 1].v !== ')' && toks[toks.length - 1].v !== ']'))) {
        let isReal = false;
        if (c === '0' && (src[i + 1] === 'x' || src[i + 1] === 'X')) {
          i += 2; while (i < n && /[0-9a-fA-F]/.test(src[i])) i++;
          push('num', parseInt(src.slice(s + 2, i), 16), s, { real: false }); continue;
        }
        while (i < n && isDigit(src[i])) i++;
        if (src[i] === '.' && isDigit(src[i + 1] || '')) { isReal = true; i++; while (i < n && isDigit(src[i])) i++; }
        else if (src[i] === '.' && src[i + 1] !== '.' && !isIdStart(src[i + 1] || '')) { isReal = true; i++; }
        if ((src[i] === 'e' || src[i] === 'E') && (isDigit(src[i + 1] || '') || ((src[i + 1] === '+' || src[i + 1] === '-') && isDigit(src[i + 2] || '')))) {
          isReal = true; i += 2; while (i < n && isDigit(src[i])) i++;
        }
        const numText = src.slice(s, i);
        // unit suffix?
        if (i < n && isIdStart(src[i]) && src[i] !== '$') {
          let j = i; while (j < n && isIdChar(src[j])) j++;
          const unit = src.slice(i, j);
          const u = K.UNIT_MS[unit.toLowerCase()];
          if (u !== undefined) { i = j; push('ts', parseFloat(numText) * u, s); continue; }
        }
        push('num', Number(numText), s, { real: isReal }); continue;
      }

      // identifiers / keywords
      if (isIdStart(c)) {
        i++;
        while (i < n && isIdChar(src[i])) i++;
        let word = src.slice(s, i);
        // hyphenated operators (mv-expand, project-away...)
        while (src[i] === '-' && isIdStart(src[i + 1] || '')) {
          let j = i + 1; while (j < n && isIdChar(src[j])) j++;
          const cand = word + '-' + src.slice(i + 1, j);
          if (HYPHENATED.has(cand)) { word = cand; i = j; } else break;
        }
        if (word === 'in' && src[i] === '~') { i++; push('op', 'in~', s); continue; }
        // raw literal constructors
        if (RAW_LITERALS.has(word)) {
          let j = i; while (j < n && (src[j] === ' ' || src[j] === '\t' || src[j] === '\n' || src[j] === '\r')) j++;
          if (src[j] === '(') {
            let depth = 0, k = j, q = null;
            for (; k < n; k++) {
              const ch = src[k];
              if (q) { if (ch === '\\' && q !== '`') { k++; continue; } if (ch === q) q = null; continue; }
              if (ch === '"' || ch === "'") { q = ch; continue; }
              if (ch === '(') depth++;
              else if (ch === ')') { depth--; if (depth === 0) break; }
            }
            if (k >= n) K.err('Unterminated ' + word + '( literal', s);
            const raw = src.slice(j + 1, k);
            i = k + 1;
            push('raw', word, s, { raw: raw, rawStart: j + 1 });
            continue;
          }
        }
        push('id', word, s); continue;
      }

      // operators
      const two = src.substr(i, 2);
      if (c === '!' && isIdStart(src[i + 1] || '')) {
        let j = i + 1; while (j < n && isIdChar(src[j])) j++;
        const w = src.slice(i + 1, j);
        if (NEG_WORD_OPS.has(w)) {
          i = j;
          if (w === 'in' && src[i] === '~') { i++; push('op', '!in~', s); continue; }
          push('op', '!' + w, s); continue;
        }
      }
      if (two === '==' || two === '!=' || two === '<>' || two === '<=' || two === '>=' || two === '=~' || two === '!~' || two === '..' || two === '=>') {
        i += 2; push('op', two === '<>' ? '!=' : two, s); continue;
      }
      if ('|()[]{},;:.=<>+-*/%~?@#!'.indexOf(c) >= 0) { i++; push('op', c, s); continue; }
      K.err('Unexpected character "' + c + '"', s);
    }
    toks.push({ t: 'eof', v: '<end of query>', s: n, e: n });
    return toks;
  };

  // position -> {line, col} (1-based)
  K.lineCol = function (src, pos) {
    let line = 1, col = 1;
    for (let i = 0; i < pos && i < src.length; i++) { if (src[i] === '\n') { line++; col = 1; } else col++; }
    return { line, col };
  };
})(globalThis.KQL = globalThis.KQL || {});
