/* KQL Local — small XML parser (no DOM needed, works inside Web Workers) */
(function (K) {
  'use strict';
  const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
  const unent = (s) => s.indexOf('&') < 0 ? s : s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
    if (e[0] === '#') { const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); try { return String.fromCodePoint(cp); } catch (x) { return m; } }
    return ENT[e] !== undefined ? ENT[e] : m;
  });
  K.xmlUnescape = unent;

  // returns { name, attrs: {}, children: [node|string] } for the document element(s) — top-level array
  K.xmlTree = function (src, onElement, depthFilter) {
    let i = 0;
    const n = src.length;
    const root = { name: '#root', attrs: {}, children: [] };
    const stack = [root];
    while (i < n) {
      const lt = src.indexOf('<', i);
      if (lt < 0) { const t = src.slice(i); if (t.trim()) stack[stack.length - 1].children.push(unent(t)); break; }
      if (lt > i) { const t = src.slice(i, lt); if (t.trim()) stack[stack.length - 1].children.push(unent(t)); }
      i = lt;
      if (src.startsWith('<!--', i)) { const e = src.indexOf('-->', i + 4); i = e < 0 ? n : e + 3; continue; }
      if (src.startsWith('<![CDATA[', i)) { const e = src.indexOf(']]>', i + 9); const t = src.slice(i + 9, e < 0 ? n : e); stack[stack.length - 1].children.push(t); i = e < 0 ? n : e + 3; continue; }
      if (src.startsWith('<?', i)) { const e = src.indexOf('?>', i + 2); i = e < 0 ? n : e + 2; continue; }
      if (src.startsWith('<!', i)) { const e = src.indexOf('>', i + 2); i = e < 0 ? n : e + 1; continue; }
      if (src[i + 1] === '/') {
        const e = src.indexOf('>', i + 2);
        const name = src.slice(i + 2, e < 0 ? n : e).trim();
        i = e < 0 ? n : e + 1;
        // pop to matching element
        for (let k = stack.length - 1; k > 0; k--) {
          if (stack[k].name === name) {
            const done = stack.splice(k);
            if (onElement) for (let q = done.length - 1; q >= 0; q--) if (onElement(done[q], k + q, stack)) { const par = stack[stack.length - 1]; const idx = par.children.lastIndexOf(done[q]); if (idx >= 0) par.children.splice(idx, 1); }
            break;
          }
        }
        continue;
      }
      // start tag
      let j = i + 1;
      while (j < n && !/[\s/>]/.test(src[j])) j++;
      const name = src.slice(i + 1, j);
      const el = { name, attrs: {}, children: [] };
      // attributes
      for (;;) {
        while (j < n && /\s/.test(src[j])) j++;
        if (src[j] === '>' || src[j] === '/' || j >= n) break;
        let k = j; while (k < n && !/[\s=/>]/.test(src[k])) k++;
        const an = src.slice(j, k);
        j = k; while (j < n && /\s/.test(src[j])) j++;
        if (src[j] === '=') {
          j++; while (j < n && /\s/.test(src[j])) j++;
          const q = src[j];
          if (q === '"' || q === "'") { const e = src.indexOf(q, j + 1); el.attrs[an] = unent(src.slice(j + 1, e < 0 ? n : e)); j = e < 0 ? n : e + 1; }
          else { let e = j; while (e < n && !/[\s>]/.test(src[e])) e++; el.attrs[an] = unent(src.slice(j, e)); j = e; }
        } else el.attrs[an] = '';
      }
      const selfClose = src[j] === '/';
      const gt = src.indexOf('>', j);
      i = gt < 0 ? n : gt + 1;
      stack[stack.length - 1].children.push(el);
      if (selfClose) { if (onElement && onElement(el, stack.length, stack)) stack[stack.length - 1].children.pop(); }
      else stack.push(el);
    }
    return root.children;
  };

  // KQL parse_xml representation: {"root": {"@attr": "v", "child": ..., "#text": "..."}}
  function toDyn(el) {
    const attrs = Object.keys(el.attrs);
    const kids = el.children.filter(c => typeof c !== 'string');
    const text = el.children.filter(c => typeof c === 'string').join('').trim();
    if (!attrs.length && !kids.length) return text;
    const o = {};
    for (const a of attrs) o['@' + a] = el.attrs[a];
    for (const c of kids) {
      const v = toDyn(c);
      if (c.name in o) { if (!Array.isArray(o[c.name]) || !o[c.name].__multi) { const arr = [o[c.name]]; Object.defineProperty(arr, '__multi', { value: true }); o[c.name] = arr; } o[c.name].push(v); }
      else o[c.name] = v;
    }
    if (text) o['#text'] = text;
    return o;
  }
  K.xmlToDynamic = toDyn;
  K.parseXml = function (s) {
    if (typeof s !== 'string' || s.indexOf('<') < 0) return null;
    try {
      const top = K.xmlTree(s).filter(c => typeof c !== 'string');
      if (!top.length) return null;
      const o = {};
      for (const el of top) o[el.name] = toDyn(el);
      return JSON.parse(JSON.stringify(o));
    } catch (e) { return null; }
  };

  // Windows <Event> element -> flat record (same shape as the EVTX loader)
  K.windowsEventToRecord = function (ev) {
    const find = (el, name) => el.children.find(c => typeof c !== 'string' && (c.name === name || c.name.endsWith(':' + name)));
    const text = (el) => el ? el.children.filter(c => typeof c === 'string').join('') : '';
    const sys = find(ev, 'System');
    const rec = {};
    if (sys) {
      const g = (n) => find(sys, n);
      const prov = g('Provider');
      const tc = g('TimeCreated');
      rec.TimeCreated = tc ? (tc.attrs.SystemTime || text(tc)) : null;
      rec.EventID = g('EventID') ? Number(text(g('EventID'))) : null;
      rec.Provider = prov ? (prov.attrs.Name || '') : '';
      rec.Level = g('Level') ? Number(text(g('Level'))) : null;
      rec.Task = g('Task') ? Number(text(g('Task'))) : null;
      rec.Opcode = g('Opcode') ? Number(text(g('Opcode'))) : null;
      rec.Keywords = g('Keywords') ? text(g('Keywords')) : '';
      rec.EventRecordID = g('EventRecordID') ? Number(text(g('EventRecordID'))) : null;
      rec.Channel = g('Channel') ? text(g('Channel')) : '';
      rec.Computer = g('Computer') ? text(g('Computer')) : '';
      const ex = g('Execution');
      rec.ProcessID = ex && ex.attrs.ProcessID ? Number(ex.attrs.ProcessID) : null;
      rec.ThreadID = ex && ex.attrs.ThreadID ? Number(ex.attrs.ThreadID) : null;
      const sec = g('Security');
      rec.UserID = sec ? (sec.attrs.UserID || '') : '';
    }
    const ed = find(ev, 'EventData');
    const data = {};
    if (ed) {
      let k = 0;
      for (const c of ed.children) {
        if (typeof c === 'string') continue;
        const nm = c.attrs.Name || (c.name === 'Data' ? 'Data' + (k++) : c.name);
        data[nm] = text(c);
      }
    }
    const ud = find(ev, 'UserData');
    if (ud) { const inner = ud.children.find(c => typeof c !== 'string'); if (inner) for (const c of inner.children) if (typeof c !== 'string') data[c.name] = c.children.some(x => typeof x !== 'string') ? toDyn(c) : text(c); }
    rec.EventData = data;
    const ri = find(ev, 'RenderingInfo');
    if (ri) { const msg = find(ri, 'Message'); if (msg) rec.Message = text(msg); }
    return rec;
  };
})(globalThis.KQL = globalThis.KQL || {});
