/* KQL Local — recursive-descent parser producing an AST */
(function (K) {
  'use strict';

  const CMP_OPS = new Set(['==', '!=', '<', '<=', '>', '>=', '=~', '!~']);
  const WORD_CMP = new Set([
    'contains', 'contains_cs', 'has', 'has_cs', 'hasprefix', 'hasprefix_cs', 'hassuffix', 'hassuffix_cs',
    'startswith', 'startswith_cs', 'endswith', 'endswith_cs', 'has_any', 'has_all', 'like', 'notcontains',
    'notcontainscs', 'notlike', 'notlikecs', 'likecs'
  ]);
  const NEG_CMP = new Set([
    '!contains', '!contains_cs', '!has', '!has_cs', '!hasprefix', '!hasprefix_cs', '!hassuffix', '!hassuffix_cs',
    '!startswith', '!startswith_cs', '!endswith', '!endswith_cs', '!has_any', '!has_all'
  ]);

  class Parser {
    constructor(src) {
      this.src = src;
      this.toks = K.tokenize(src);
      this.p = 0;
    }
    get tok() { return this.toks[this.p]; }
    peek(o) { return this.toks[Math.min(this.p + (o || 0), this.toks.length - 1)]; }
    next() { const t = this.toks[this.p]; if (this.p < this.toks.length - 1) this.p++; return t; }
    isOp(v, o) { const t = this.peek(o); return t.t === 'op' && t.v === v; }
    isId(v, o) { const t = this.peek(o); return t.t === 'id' && (v === undefined || t.v === v); }
    acceptOp(v) { if (this.isOp(v)) { this.next(); return true; } return false; }
    acceptId(v) { if (this.isId(v)) { this.next(); return true; } return false; }
    expectOp(v) {
      if (!this.isOp(v)) this.fail('Expected "' + v + '" but found ' + this.desc(this.tok));
      return this.next();
    }
    expectId(v) {
      if (!this.isId(v)) this.fail('Expected "' + v + '" but found ' + this.desc(this.tok));
      return this.next();
    }
    desc(t) {
      if (t.t === 'eof') return 'end of query';
      if (t.t === 'str') return 'string "' + t.v + '"';
      if (t.t === 'raw') return t.v + '(...)';
      return '"' + (t.t === 'ts' ? this.src.slice(t.s, t.e) : t.v) + '"';
    }
    fail(msg, pos) { K.err(msg, pos === undefined ? this.tok.s : pos); }
    adjacent(a, b) { return a.e === b.s; }

    // identifier, including bracketed ['name'] and keywords used as names
    parseName(what) {
      const t = this.tok;
      if (t.t === 'id') { this.next(); return t.v; }
      if (t.t === 'raw') { // e.g. a column named "time" followed by "(" is impossible; treat raw as name only if needed
        this.fail('Expected ' + (what || 'a name') + ' but found ' + this.desc(t));
      }
      if (this.isOp('[') && this.peek(1).t === 'str' && this.isOp(']', 2)) {
        this.next(); const s = this.next().v; this.next(); return s;
      }
      if (t.t === 'str' && what === 'name-or-string') { this.next(); return t.v; }
      this.fail('Expected ' + (what || 'a name') + ' but found ' + this.desc(t));
    }
    isNameStart(o) {
      const t = this.peek(o || 0);
      return t.t === 'id' || (t.t === 'op' && t.v === '[' && this.peek((o || 0) + 1).t === 'str');
    }
    // name pattern with wildcards: Col, Col*, *Suffix, Pre*Suf, ['x']
    parseNamePattern() {
      let s = '';
      let last = null;
      for (;;) {
        const t = this.tok;
        if (last && !this.adjacent(last, t)) break;
        if (t.t === 'id') { s += t.v; last = this.next(); continue; }
        if (t.t === 'op' && t.v === '*') { s += '*'; last = this.next(); continue; }
        if (!last && this.isOp('[') && this.peek(1).t === 'str') { this.next(); s += this.next().v; last = this.expectOp(']'); continue; }
        break;
      }
      if (!s) this.fail('Expected a column name but found ' + this.desc(this.tok));
      return s;
    }

    // ------------------------------------------------------------------ query
    parseQuery() {
      const stmts = [];
      while (this.tok.t !== 'eof') {
        if (this.acceptOp(';')) continue;
        stmts.push(this.parseStatement());
        if (this.tok.t !== 'eof' && !this.isOp(';')) this.fail('Unexpected ' + this.desc(this.tok) + ' — expected ";" or end of statement');
      }
      return { k: 'query', stmts };
    }

    parseStatement() {
      const t = this.tok;
      if (this.isId('let')) {
        this.next();
        const name = this.parseName('variable name');
        this.expectOp('=');
        const value = this.parseLetValue();
        return { k: 'let', name, value, pos: t.s };
      }
      if (this.isId('set')) { // set option=value;  -> ignored
        this.next();
        while (this.tok.t !== 'eof' && !this.isOp(';')) this.next();
        return { k: 'set', pos: t.s };
      }
      if (this.isId('declare') && this.isId('query_parameters', 1)) {
        this.next(); this.next(); this.expectOp('(');
        const params = this.parseParamList();
        return { k: 'declare', params, pos: t.s };
      }
      if (this.isId('alias')) this.fail('"alias" statements are not supported (no databases in local mode)');
      if (this.isId('pattern')) this.fail('"pattern" statements are not supported');
      if (this.isId('restrict')) this.fail('"restrict" statements are not supported');
      if (this.isOp('.')) this.fail('Management commands (".show", ".create" ...) are not available locally');
      const q = this.parseTabularOrExpr();
      return { k: 'expr', q, pos: t.s };
    }

    looksLikeFunction() {
      // after "=": "(" ")" "{"  |  "(" name ":"  |  view ( ...
      if (this.isId('view') && this.isOp('(', 1)) return true;
      if (!this.isOp('(')) return false;
      if (this.isOp(')', 1) && this.isOp('{', 2)) return true;
      if (this.isNameStart(1)) {
        let o = 1;
        if (this.isOp('[', o)) o += 3; else o += 1;
        if (this.isOp(':', o)) return true;
      }
      return false;
    }

    parseLetValue() {
      if (this.looksLikeFunction()) {
        const pos = this.tok.s;
        const isView = this.acceptId('view');
        this.expectOp('(');
        const params = this.parseParamList();
        this.expectOp('{');
        const body = this.parseBody();
        this.expectOp('}');
        return { k: 'func', params, body, view: isView, pos };
      }
      return this.parseTabularOrExpr();
    }

    // (a:string, b:long = 5, T:(*), U:(x:int, y:string))  — consumes up to and including ')'
    parseParamList() {
      const params = [];
      if (this.acceptOp(')')) return params;
      for (;;) {
        const name = this.parseName('parameter name');
        this.expectOp(':');
        let type, schema = null;
        if (this.isOp('(')) {
          this.next(); type = 'table';
          schema = [];
          if (this.acceptOp('*')) { this.expectOp(')'); }
          else {
            if (!this.isOp(')')) for (;;) {
              if (this.acceptOp('*')) { if (!this.acceptOp(',')) break; continue; }
              const cn = this.parseName('column name'); this.expectOp(':');
              const ct = K.normType(this.parseName('type'));
              schema.push({ name: cn, type: ct });
              if (!this.acceptOp(',')) break;
            }
            this.expectOp(')');
          }
        } else {
          type = K.normType(this.parseName('type'));
        }
        let def = null;
        if (this.acceptOp('=')) def = this.parseExpr();
        params.push({ name, type, schema, def });
        if (this.acceptOp(',')) continue;
        this.expectOp(')');
        return params;
      }
    }

    // function body: { let a = ...; ...; expr }
    parseBody() {
      const stmts = [];
      while (!this.isOp('}')) {
        if (this.acceptOp(';')) continue;
        if (this.tok.t === 'eof') this.fail('Unterminated function body: expected "}"');
        stmts.push(this.parseStatement());
        if (!this.isOp(';') && !this.isOp('}')) this.fail('Expected ";" or "}" but found ' + this.desc(this.tok));
      }
      return { k: 'query', stmts };
    }

    // ------------------------------------------------------------------ tabular
    // Parses an expression; if it is followed by "|", it becomes a pipeline.
    parseTabularOrExpr() {
      const pos = this.tok.s;
      let src = this.parseSource();
      if (this.isOp('|')) {
        const ops = [];
        while (this.acceptOp('|')) ops.push(this.parseOperator());
        return { k: 'pipe', src, ops, pos };
      }
      return src;
    }

    parseSource() {
      const t = this.tok;
      if (t.t === 'id') {
        switch (t.v) {
          case 'datatable': if (this.isOp('(', 1)) return this.parseDatatable(); break;
          case 'range': if (this.isNameStart(1) && !this.isOp('(', 1)) return this.parseRangeSource(); break;
          case 'print': return this.parsePrint();
          case 'union': if (!this.isOp('(', 1) || this.peek(1).t === 'op') return this.parseUnion(null); break;
          case 'search': return this.parseSearch(null);
          case 'find': this.fail('The "find" operator is not supported — use "union *" or "search" instead');
          // falls through
          case 'evaluate': { this.next(); const op = this.parseEvaluate(t.s); return { k: 'evalsrc', op, pos: t.s }; }
          case 'externaldata': if (this.isOp('(', 1) || this.isId('kind', 1)) return this.parseExternalData(); break;
          case 'cluster': case 'database':
            this.fail('"' + t.v + '()" is not available — all data is local. Reference loaded tables by name.');
        }
      }
      return this.parseExpr();
    }

    parseDatatable() {
      const pos = this.next().s;
      this.expectOp('(');
      const cols = [];
      if (!this.isOp(')')) for (;;) {
        const name = this.parseName('column name');
        this.expectOp(':');
        const type = K.normType(this.parseName('type'));
        cols.push({ name, type });
        if (!this.acceptOp(',')) break;
      }
      this.expectOp(')');
      this.expectOp('[');
      const vals = [];
      if (!this.isOp(']')) for (;;) {
        vals.push(this.parseExpr());
        if (!this.acceptOp(',')) break;
        if (this.isOp(']')) break;
      }
      this.expectOp(']');
      return { k: 'datatable', cols, vals, pos };
    }

    // externaldata [kind=storage] (Col:type, ...) [ "url", ... ] [with (format="csv", ignoreFirstRecord=true, ...)]
    parseExternalData() {
      const pos = this.next().s;
      this.parseOptions(['kind']);
      this.expectOp('(');
      const cols = [];
      if (!this.isOp(')')) for (;;) {
        const name = this.parseName('column name');
        this.expectOp(':');
        cols.push({ name, type: K.normType(this.parseName('type')) });
        if (!this.acceptOp(',')) break;
      }
      this.expectOp(')');
      this.expectOp('[');
      const urls = [];
      if (!this.isOp(']')) for (;;) {
        const t = this.tok;
        if (t.t !== 'str') this.fail('externaldata expects string literals with the file locations');
        let v = this.next().v; while (this.tok.t === 'str') v += this.next().v;
        urls.push(v);
        if (!this.acceptOp(',')) break;
      }
      this.expectOp(']');
      const props = {};
      if (this.acceptId('with')) {
        this.expectOp('(');
        if (!this.isOp(')')) for (;;) {
          const k = this.parseName('property'); this.expectOp('=');
          const t = this.next();
          props[k] = t.t === 'raw' ? t.raw : t.v;
          if (!this.acceptOp(',')) break;
        }
        this.expectOp(')');
      }
      if (!cols.length) this.fail('externaldata needs at least one column', pos);
      if (!urls.length) this.fail('externaldata needs at least one file location', pos);
      return { k: 'externaldata', cols, urls, props, pos };
    }

    parseRangeSource() {
      const pos = this.next().s;
      const col = this.parseName('column name');
      this.expectId('from'); const from = this.parseExpr();
      this.expectId('to'); const to = this.parseExpr();
      this.expectId('step'); const step = this.parseExpr();
      return { k: 'range', col, from, to, step, pos };
    }

    parsePrint() {
      const pos = this.next().s;
      const items = this.parseAssignList();
      return { k: 'print', items, pos };
    }

    parseOptions(allowed) {
      const opts = {};
      for (;;) {
        const t = this.tok;
        if (t.t !== 'id') break;
        if (t.v === 'hint' && this.isOp('.', 1)) {
          this.next(); this.next(); const hn = this.parseName(); this.expectOp('=');
          opts['hint.' + hn] = this.parseOptionValue();
          continue;
        }
        if (allowed && allowed.includes(t.v) && this.isOp('=', 1)) {
          this.next(); this.next();
          opts[t.v] = this.parseOptionValue();
          continue;
        }
        break;
      }
      return opts;
    }
    parseOptionValue() {
      const t = this.next();
      if (t.t === 'id' || t.t === 'str') return t.v;
      if (t.t === 'num') return t.v;
      if (t.t === 'raw') return t.raw;
      this.fail('Invalid option value ' + this.desc(t), t.s);
    }

    parseUnion(pos0) {
      const pos = pos0 === null ? this.next().s : pos0;
      const opts = this.parseOptions(['kind', 'withsource', 'isfuzzy']);
      const tables = [];
      for (;;) {
        if (this.isOp('(')) { this.next(); tables.push(this.parseTabularOrExpr()); this.expectOp(')'); }
        else if (this.isNameStart() || this.isOp('*')) {
          const startTok = this.tok;
          const pat = this.parseNamePattern();
          if (pat.indexOf('*') >= 0) tables.push({ k: 'tablepat', pat, pos: startTok.s });
          else if (this.isOp('(')) { // function call
            this.p--; // re-parse as call
            while (this.tok !== startTok) this.p--;
            tables.push(this.parsePostfix());
          } else tables.push({ k: 'col', name: pat, pos: startTok.s });
        } else this.fail('Expected a table name in union but found ' + this.desc(this.tok));
        if (!this.acceptOp(',')) break;
      }
      return { k: 'union', opts, tables, pos };
    }

    // search [kind=case_sensitive] [in (T1, T2)] predicate
    parseSearch(pos0) {
      const pos = pos0 === null ? this.next().s : pos0;
      const opts = this.parseOptions(['kind']);
      let tables = null;
      if (this.isId('in') && this.isOp('(', 1)) {
        this.next(); this.next(); tables = [];
        for (;;) {
          const st = this.tok;
          const pat = this.parseNamePattern();
          tables.push(pat.indexOf('*') >= 0 ? { k: 'tablepat', pat, pos: st.s } : { k: 'col', name: pat, pos: st.s });
          if (!this.acceptOp(',')) break;
        }
        this.expectOp(')');
      }
      this.searchMode = (this.searchMode || 0) + 1;
      let pred;
      try { pred = this.parseExpr(); } finally { this.searchMode--; }
      return { k: 'search', opts, tables, pred, pos };
    }

    // ------------------------------------------------------------------ operators
    parseOperator() {
      const t = this.tok;
      if (t.t !== 'id') this.fail('Expected a query operator after "|" but found ' + this.desc(t));
      const name = t.v;
      const pos = t.s;
      this.next();
      switch (name) {
        case 'where': case 'filter': return { op: 'where', pred: this.parseExpr(), pos };
        case 'extend': return { op: 'extend', items: this.parseAssignList(), pos };
        case 'project': return { op: 'project', items: this.parseAssignList(), pos };
        case 'project-away': return { op: 'project-away', pats: this.parsePatternList(), pos };
        case 'project-keep': return { op: 'project-keep', pats: this.parsePatternList(), pos };
        case 'project-rename': {
          const items = [];
          for (;;) { const to = this.parseName('new column name'); this.expectOp('='); const from = this.parseName('column name'); items.push({ to, from }); if (!this.acceptOp(',')) break; }
          return { op: 'project-rename', items, pos };
        }
        case 'project-reorder': {
          const items = [];
          for (;;) {
            const pat = this.parseNamePattern();
            let dir = null;
            if (this.isId('asc') || this.isId('desc') || this.isId('granny-asc') || this.isId('granny-desc')) dir = this.next().v;
            items.push({ pat, dir });
            if (!this.acceptOp(',')) break;
          }
          return { op: 'project-reorder', items, pos };
        }
        case 'summarize': {
          const opts = this.parseOptions([]);
          let aggs = [];
          if (!this.isId('by')) aggs = this.parseAssignList();
          let by = [];
          if (this.acceptId('by')) by = this.parseAssignList();
          return { op: 'summarize', opts, aggs, by, pos };
        }
        case 'count': {
          let as = null;
          if (this.acceptId('as')) as = this.parseName();
          return { op: 'count', as, pos };
        }
        case 'take': case 'limit': {
          this.parseOptions([]);
          return { op: 'take', n: this.parseExpr(), pos };
        }
        case 'top': {
          this.parseOptions([]);
          const n = this.parseExpr();
          if (!this.isId('by')) this.missingBy('top ' + this.src.slice(this.toks.find(x => x.s > pos).s, this.tok.s).trim(), pos);
          this.expectId('by');
          return { op: 'top', n, by: this.parseSortList(), pos };
        }
        case 'sort': case 'order': {
          this.parseOptions([]);
          if (!this.isId('by')) this.missingBy(name, pos);
          this.expectId('by');
          return { op: 'sort', by: this.parseSortList(), pos };
        }
        case 'distinct': {
          this.parseOptions([]);
          if (this.acceptOp('*')) return { op: 'distinct', star: true, items: [], pos };
          return { op: 'distinct', items: this.parseAssignList(), pos };
        }
        case 'join': return this.parseJoin(pos);
        case 'lookup': return this.parseLookup(pos);
        case 'union': { const u = this.parseUnion(pos); return { op: 'union', union: u, pos }; }
        case 'mv-expand': case 'mvexpand': return this.parseMvExpand(pos, name === 'mvexpand');
        case 'mv-apply': return this.parseMvApply(pos);
        case 'parse': case 'parse-where': return this.parseParse(pos, name);
        case 'parse-kv': return this.parseParseKv(pos);
        case 'make-series': return this.parseMakeSeries(pos);
        case 'render': return this.parseRender(pos);
        case 'getschema': return { op: 'getschema', pos };
        case 'serialize': return { op: 'serialize', items: this.isOp('|') || this.tok.t === 'eof' || this.isOp(')') || this.isOp(';') ? [] : this.parseAssignList(), pos };
        case 'sample': return { op: 'sample', n: this.parseExpr(), pos };
        case 'sample-distinct': {
          const n = this.parseExpr(); this.expectId('of');
          return { op: 'sample-distinct', n, col: this.parseExpr(), pos };
        }
        case 'as': {
          this.parseOptions([]);
          return { op: 'as', name: this.parseName('name'), pos };
        }
        case 'invoke': {
          const call = this.parsePostfix();
          if (call.k !== 'call') this.fail('invoke expects a function call', pos);
          return { op: 'invoke', call, pos };
        }
        case 'evaluate': return this.parseEvaluate(pos);
        case 'search': { const s = this.parseSearch(pos); return { op: 'search', search: s, pos }; }
        case 'top-nested': return this.parseTopNested(pos);
        case 'top-hitters': {
          const n = this.parseExpr(); this.expectId('of'); const col = this.parseExpr();
          let by = null; if (this.acceptId('by')) by = this.parseExpr();
          return { op: 'top-hitters', n, col, by, pos };
        }
        case 'facet': {
          this.expectId('by');
          const cols = [];
          for (;;) { cols.push(this.parseName('column name')); if (!this.acceptOp(',')) break; }
          let sub = null;
          if (this.acceptId('with')) { this.expectOp('('); sub = this.parseSubPipeline(); this.expectOp(')'); }
          return { op: 'facet', cols, sub, pos };
        }
        case 'fork': {
          const subs = [];
          while (this.isOp('(') || (this.isNameStart() && this.isOp('=', 1))) {
            let nm = null;
            if (!this.isOp('(')) { nm = this.parseName(); this.expectOp('='); }
            this.expectOp('(');
            subs.push({ name: nm, ops: this.parseSubPipeline() });
            this.expectOp(')');
          }
          if (!subs.length) this.fail('fork expects one or more (subquery) arguments');
          return { op: 'fork', subs, pos };
        }
        case 'partition': {
          const opts = this.parseOptions([]);
          this.expectId('by');
          const col = this.parseName('column name');
          let ops;
          if (this.acceptOp('(')) { ops = this.parseSubPipeline(); this.expectOp(')'); }
          else if (this.acceptOp('{')) { ops = this.parseSubPipeline(); this.expectOp('}'); }
          else this.fail('partition expects "(subquery)" or "{subquery}"');
          return { op: 'partition', opts, col, ops, pos };
        }
        case 'consume': this.parseOptions(['decodeblocks']); return { op: 'consume', pos };
        case 'scan': return this.parseScan(pos);
        case 'project-smart': this.fail('"project-smart" is not supported — use "project"', pos);
        // falls through
        case 'reduce': this.fail('"reduce" is not supported in KQL Local yet — try "summarize count() by" or "evaluate autocluster" alternatives', pos);
        // falls through
        case 'make-graph': case 'graph-match': case 'graph-merge':
          this.fail('Graph operators are not supported in KQL Local', pos);
        // falls through
        default:
          this.fail('Unknown query operator "' + name + '"' + suggestOp(name), pos);
      }
    }

    // "sort count_ desc" -> explain that KQL requires "by" and show the corrected operator
    missingBy(head, pos) {
      const start = this.tok.s;
      let end = this.src.length;
      for (let k = this.p; k < this.toks.length; k++) { const t = this.toks[k]; if (t.t === 'eof' || (t.t === 'op' && (t.v === '|' || t.v === ';' || t.v === ')'))) { end = t.s; break; } }
      const rest = this.src.slice(start, end).replace(/\s+/g, ' ').trim();
      const op = head.split(' ')[0];
      this.fail('"' + op + '" needs the keyword "by" (KQL requires it). Write: ' + head + ' by ' + (rest || '<column> desc'), start);
    }

    // ops for subqueries with implicit source: "where x | count"
    parseSubPipeline() {
      const ops = [];
      this.acceptOp('|');
      if (this.isOp(')') || this.isOp('}')) return ops;
      ops.push(this.parseOperator());
      while (this.acceptOp('|')) ops.push(this.parseOperator());
      return ops;
    }

    parsePatternList() {
      const pats = [];
      for (;;) { pats.push(this.parseNamePattern()); if (!this.acceptOp(',')) break; }
      return pats;
    }

    parseSortList() {
      const by = [];
      for (;;) {
        const expr = this.parseExpr();
        let dir = 'desc', nulls = null;
        if (this.acceptId('asc')) dir = 'asc'; else if (this.acceptId('desc')) dir = 'desc';
        else if (this.acceptId('granny-asc')) dir = 'asc'; else if (this.acceptId('granny-desc')) dir = 'desc';
        if (this.acceptId('nulls')) {
          if (this.acceptId('first')) nulls = 'first'; else { this.expectId('last'); nulls = 'last'; }
        }
        by.push({ expr, dir, nulls });
        if (!this.acceptOp(',')) break;
      }
      return by;
    }

    // list of [name =] expr  or  (n1, n2) = expr
    parseAssignList() {
      const items = [];
      if (this.isOp('|') || this.tok.t === 'eof' || this.isOp(';') || this.isOp(')')) return items;
      for (;;) {
        items.push(this.parseAssign());
        if (!this.acceptOp(',')) break;
      }
      return items;
    }
    parseAssign() {
      const pos = this.tok.s;
      // tuple
      if (this.isOp('(')) {
        let o = 1, names = [], ok = true;
        for (;;) {
          const tk = this.peek(o);
          if (tk.t !== 'id') { ok = false; break; }
          names.push(tk.v); o++;
          if (this.isOp(',', o)) { o++; continue; }
          if (this.isOp(')', o) && this.isOp('=', o + 1)) { o += 2; break; }
          ok = false; break;
        }
        if (ok && names.length) {
          this.p += o;
          return { names, expr: this.parseExpr(), pos };
        }
      }
      if (this.isNameStart()) {
        const o = this.isOp('[') ? 3 : 1;
        if (this.isOp('=', o)) {
          const name = this.parseName();
          this.expectOp('=');
          return { name, expr: this.parseExpr(), pos };
        }
      }
      return { name: null, expr: this.parseExpr(), pos };
    }

    parseJoin(pos) {
      const opts = this.parseOptions(['kind', 'withsource']);
      const kind = (opts.kind || 'innerunique').toLowerCase();
      const right = this.parseJoinRight();
      const on = this.parseJoinOn();
      return { op: 'join', kind, right, on, pos };
    }
    parseJoinRight() {
      if (this.isOp('(')) { this.next(); const r = this.parseTabularOrExpr(); this.expectOp(')'); return r; }
      const st = this.tok;
      const e = this.parsePostfix();
      if (e.k !== 'col' && e.k !== 'call') this.fail('Expected a table for join', st.s);
      return e;
    }
    parseJoinOn() {
      if (this.acceptId('where')) this.fail('"join ... where" is not supported; use "on" equality conditions');
      this.expectId('on');
      const on = [];
      for (;;) {
        const e = this.parseAnd ? this.parseCmpLevel() : null;
        this.flattenAnd(e, on);
        if (this.acceptId('and')) continue;
        if (!this.acceptOp(',')) break;
      }
      return on;
    }
    flattenAnd(e, out) {
      if (e.k === 'bin' && e.op === 'and') { this.flattenAnd(e.l, out); this.flattenAnd(e.r, out); return; }
      if (e.k === 'col') { out.push({ l: e.name, r: e.name }); return; }
      if (e.k === 'bin' && e.op === '==') {
        const side = (x) => x.k === 'dollar' ? x : null;
        const a = side(e.l), b = side(e.r);
        if (a && b) {
          if (a.side === 'left' && b.side === 'right') { out.push({ l: a.name, r: b.name }); return; }
          if (a.side === 'right' && b.side === 'left') { out.push({ l: b.name, r: a.name }); return; }
        }
      }
      this.fail('join "on" supports column names and $left.Col == $right.Col equality only', e.pos);
    }
    parseLookup(pos) {
      const opts = this.parseOptions(['kind']);
      const kind = (opts.kind || 'leftouter').toLowerCase();
      const right = this.parseJoinRight();
      const on = this.parseJoinOn();
      return { op: 'lookup', kind, right, on, pos };
    }

    parseMvExpandItems() {
      const items = [];
      for (;;) {
        const a = this.parseAssign();
        let toType = null;
        if (this.acceptId('to')) { this.expectId('typeof'); this.expectOp('('); toType = K.normType(this.parseName('type')); this.expectOp(')'); }
        items.push({ name: a.name, expr: a.expr, toType });
        if (!this.acceptOp(',')) break;
      }
      return items;
    }
    parseMvExpand(pos, legacy) {
      const opts = {};
      for (;;) {
        if (this.isId('bagexpansion') && this.isOp('=', 1)) { this.next(); this.next(); opts.bagexpansion = this.next().v; continue; }
        if (this.isId('kind') && this.isOp('=', 1) && (this.isId('bag', 2) || this.isId('array', 2))) { this.next(); this.next(); opts.bagexpansion = this.next().v; continue; }
        if (this.isId('with_itemindex') && this.isOp('=', 1)) { this.next(); this.next(); opts.itemindex = this.parseName(); continue; }
        if (this.isId('hint') && this.isOp('.', 1)) { this.parseOptions([]); continue; }
        break;
      }
      const items = this.parseMvExpandItems();
      let limit = legacy ? 128 : null;
      if (this.acceptId('limit')) limit = this.parseExpr();
      return { op: 'mv-expand', opts, items, limit, pos };
    }
    parseMvApply(pos) {
      const opts = {};
      for (;;) {
        if (this.isId('with_itemindex') && this.isOp('=', 1)) { this.next(); this.next(); opts.itemindex = this.parseName(); continue; }
        if (this.isId('kind') && this.isOp('=', 1) && (this.isId('bag', 2) || this.isId('array', 2))) { this.next(); this.next(); opts.bagexpansion = this.next().v; continue; }
        if (this.isId('hint') && this.isOp('.', 1)) { this.parseOptions([]); continue; }
        break;
      }
      const items = this.parseMvExpandItems();
      let limit = null;
      if (this.acceptId('limit')) limit = this.parseExpr();
      this.expectId('on');
      this.expectOp('(');
      const ops = this.parseSubPipeline();
      this.expectOp(')');
      return { op: 'mv-apply', opts, items, limit, ops, pos };
    }

    parseParse(pos, name) {
      const opts = this.parseOptions(['kind', 'flags']);
      const src = this.parseExpr();
      this.expectId('with');
      const parts = [];
      for (;;) {
        const t = this.tok;
        if (t.t === 'str') { let v = this.next().v; while (this.tok.t === 'str') v += this.next().v; parts.push({ lit: v }); continue; }
        if (this.isOp('*')) { this.next(); parts.push({ star: true }); continue; }
        if (this.isNameStart() && !(this.isId('with') && false)) {
          // a name followed by ":" type, or plain name; stop at pipe
          const nm = this.parseName();
          let type = 'string';
          if (this.acceptOp(':')) type = K.normType(this.parseName('type'));
          parts.push({ col: nm, type });
          continue;
        }
        break;
      }
      if (!parts.length) this.fail('parse: expected a pattern after "with"');
      return { op: name, kind: (opts.kind || 'simple').toLowerCase(), flags: opts.flags || '', src, parts, pos };
    }

    parseParseKv(pos) {
      const src = this.parseExpr();
      this.expectId('as');
      this.expectOp('(');
      const cols = [];
      for (;;) { const cn = this.parseName('column name'); this.expectOp(':'); cols.push({ name: cn, type: K.normType(this.parseName('type')) }); if (!this.acceptOp(',')) break; }
      this.expectOp(')');
      const props = {};
      if (this.acceptId('with')) {
        this.expectOp('(');
        for (;;) {
          const k = this.parseName('property'); this.expectOp('=');
          const t = this.next();
          props[k] = t.t === 'raw' ? t.raw : t.v;
          if (!this.acceptOp(',')) break;
        }
        this.expectOp(')');
      }
      return { op: 'parse-kv', src, cols, props, pos };
    }

    parseMakeSeries(pos) {
      const opts = this.parseOptions(['kind']);
      const aggs = [];
      for (;;) {
        const a = this.parseAssign();
        let def = null;
        if (this.acceptId('default')) { this.expectOp('='); def = this.parseExpr(); }
        aggs.push({ name: a.name, expr: a.expr, def, pos: a.pos });
        if (!this.acceptOp(',')) break;
      }
      this.expectId('on');
      const axis = this.parseExpr();
      let from = null, to = null, step = null, inRange = false;
      if (this.acceptId('in')) {
        this.expectId('range'); this.expectOp('(');
        from = this.parseExpr(); this.expectOp(','); to = this.parseExpr(); this.expectOp(','); step = this.parseExpr();
        this.expectOp(')'); inRange = true;
      } else {
        if (this.acceptId('from')) from = this.parseExpr();
        if (this.acceptId('to')) to = this.parseExpr();
        this.expectId('step'); step = this.parseExpr();
      }
      let by = [];
      if (this.acceptId('by')) by = this.parseAssignList();
      return { op: 'make-series', kind: opts.kind || null, aggs, axis, from, to, step, inRange, by, pos };
    }

    parseRender(pos) {
      const type = this.parseName('chart type');
      const props = {};
      const readVal = () => {
        if (this.isOp('(')) { // list of names
          this.next(); const arr = [];
          if (!this.isOp(')')) for (;;) { arr.push(this.parseName('name-or-string')); if (!this.acceptOp(',')) break; }
          this.expectOp(')'); return arr;
        }
        const t = this.next();
        if (t.t === 'raw') return t.raw;
        if (t.t === 'id' && this.isOp(',') && false) return t.v;
        if (t.t === 'id') {
          // ycolumns=a,b,c  (comma separated names)
          const arr = [t.v];
          while (this.isOp(',') && this.peek(1).t === 'id' && !this.isOp('=', 2)) { this.next(); arr.push(this.next().v); }
          return arr.length === 1 ? arr[0] : arr;
        }
        if (t.t === 'op' && t.v === '-' && this.tok.t === 'num') return -this.next().v;
        return t.v;
      };
      // legacy: render timechart kind=stacked
      while (this.isId('kind') && this.isOp('=', 1)) { this.next(); this.next(); props.kind = readVal(); }
      if (this.acceptId('with')) {
        this.expectOp('(');
        if (!this.isOp(')')) for (;;) {
          const k = this.parseName('property'); this.expectOp('=');
          props[k] = readVal();
          if (!this.acceptOp(',')) break;
        }
        this.expectOp(')');
      }
      return { op: 'render', type, props, pos };
    }

    parseEvaluate(pos) {
      this.parseOptions([]);
      const call = this.parsePostfix();
      if (call.k !== 'call') this.fail('evaluate expects a plugin call like bag_unpack(Col)', pos);
      return { op: 'evaluate', call, pos };
    }

    parseTopNested(pos) {
      const levels = [];
      for (;;) {
        let n = null;
        if (!this.isId('of')) n = this.parseExpr();
        this.expectId('of');
        const a = this.parseAssign();
        let others = null;
        if (this.acceptId('with')) { this.expectId('others'); this.expectOp('='); others = this.parseExpr(); }
        this.expectId('by');
        const agg = this.parseAssign();
        let dir = 'desc';
        if (this.acceptId('asc')) dir = 'asc'; else this.acceptId('desc');
        levels.push({ n, name: a.name, expr: a.expr, others, aggName: agg.name, agg: agg.expr, dir });
        if (this.acceptOp(',')) { this.expectId('top-nested'); continue; }
        break;
      }
      return { op: 'top-nested', levels, pos };
    }

    // scan [with_match_id=Id] [declare (Col:type=default, ...)] with ( step s1 [output=all|last|none]: pred => assign, ...; ... )
    parseScan(pos) {
      const opts = {};
      for (;;) {
        if ((this.isId('with_match_id') || this.isId('order')) && this.isOp('=', 1)) { const k = this.next().v; this.next(); opts[k] = this.parseName(); continue; }
        if (this.isId('partition') && this.isId('by', 1)) { this.next(); this.next(); opts.partition = []; for (;;) { opts.partition.push(this.parseName()); if (!this.acceptOp(',')) break; } continue; }
        if (this.isId('order') && this.isId('by', 1)) { this.next(); this.next(); opts.orderBy = this.parseSortList(); continue; }
        break;
      }
      const declare = [];
      if (this.acceptId('declare')) {
        this.expectOp('(');
        for (;;) {
          const nm = this.parseName(); this.expectOp(':'); const tp = K.normType(this.parseName('type'));
          let def = null; if (this.acceptOp('=')) def = this.parseExpr();
          declare.push({ name: nm, type: tp, def });
          if (!this.acceptOp(',')) break;
        }
        this.expectOp(')');
      }
      this.expectId('with');
      this.expectOp('(');
      const steps = [];
      while (this.acceptId('step')) {
        const name = this.parseName('step name');
        let output = 'all';
        if (this.acceptId('output')) { this.expectOp('='); output = this.parseName(); }
        this.expectOp(':');
        const pred = this.parseExpr();
        const assigns = [];
        if (this.acceptOp('=>')) {
          for (;;) { const nm = this.parseName(); this.expectOp('='); assigns.push({ name: nm, expr: this.parseExpr() }); if (!this.acceptOp(',')) break; }
        }
        this.expectOp(';');
        steps.push({ name, output, pred, assigns });
      }
      this.expectOp(')');
      if (!steps.length) this.fail('scan requires at least one step', pos);
      return { op: 'scan', opts, declare, steps, pos };
    }

    // ------------------------------------------------------------------ expressions
    parseExpr() { return this.parseOr(); }
    parseOr() {
      let l = this.parseAnd();
      while (this.isId('or')) { const pos = this.next().s; l = { k: 'bin', op: 'or', l, r: this.parseAnd(), pos }; }
      return l;
    }
    parseAnd() {
      let l = this.parseCmpLevel();
      while (this.isId('and')) { const pos = this.next().s; l = { k: 'bin', op: 'and', l, r: this.parseCmpLevel(), pos }; }
      return l;
    }
    parseCmpLevel() {
      let l = this.parseAdd();
      for (;;) {
        const t = this.tok;
        const pos = t.s;
        if (t.t === 'op' && CMP_OPS.has(t.v)) { this.next(); l = { k: 'bin', op: t.v, l, r: this.parseAdd(), pos }; continue; }
        if (this.searchMode && t.t === 'op' && t.v === ':' ) { this.next(); l = { k: 'bin', op: 'has', l, r: this.parseAdd(), pos, colon: true }; continue; }
        if (t.t === 'id' && WORD_CMP.has(t.v)) {
          this.next();
          if (t.v === 'has_any' || t.v === 'has_all') { l = { k: 'inlist', op: t.v, not: false, l, list: this.parseInList(), pos }; continue; }
          if (t.v === 'like' || t.v === 'notlike' || t.v === 'likecs' || t.v === 'notlikecs') this.fail('"' + t.v + '" is not a KQL operator — use "contains", "startswith", "matches regex" or "has"', pos);
          const op = t.v === 'notcontains' ? '!contains' : t.v === 'notcontainscs' ? '!contains_cs' : t.v;
          l = { k: 'bin', op, l, r: this.parseAdd(), pos }; continue;
        }
        if (t.t === 'op' && NEG_CMP.has(t.v)) {
          this.next();
          if (t.v === '!has_any' || t.v === '!has_all') { l = { k: 'inlist', op: t.v.slice(1), not: true, l, list: this.parseInList(), pos }; continue; }
          l = { k: 'bin', op: t.v, l, r: this.parseAdd(), pos }; continue;
        }
        if ((t.t === 'id' && t.v === 'in') || (t.t === 'op' && (t.v === 'in~' || t.v === '!in' || t.v === '!in~'))) {
          this.next();
          const v = t.v;
          l = { k: 'inlist', op: 'in', not: v[0] === '!', ci: v.endsWith('~'), l, list: this.parseInList(), pos }; continue;
        }
        if ((t.t === 'id' && t.v === 'between') || (t.t === 'op' && t.v === '!between')) {
          this.next(); this.expectOp('(');
          const lo = this.parseAdd(); this.expectOp('..'); const hi = this.parseAdd(); this.expectOp(')');
          l = { k: 'between', not: t.v[0] === '!', l, lo, hi, pos }; continue;
        }
        if (t.t === 'id' && t.v === 'matches' && this.isId('regex', 1)) {
          this.next(); this.next();
          l = { k: 'bin', op: 'matches regex', l, r: this.parseAdd(), pos }; continue;
        }
        if (t.t === 'op' && t.v === '!matches' && this.isId('regex')) {
          this.next(); this.next();
          l = { k: 'un', op: 'not', e: { k: 'bin', op: 'matches regex', l, r: this.parseAdd(), pos }, pos }; continue;
        }
        break;
      }
      return l;
    }
    parseInList() {
      this.expectOp('(');
      const list = [];
      if (!this.isOp(')')) for (;;) {
        list.push(this.parseTabularOrExpr());
        if (!this.acceptOp(',')) break;
      }
      this.expectOp(')');
      return list;
    }
    parseAdd() {
      let l = this.parseMul();
      for (;;) {
        if (this.isOp('+') || this.isOp('-')) { const t = this.next(); l = { k: 'bin', op: t.v, l, r: this.parseMul(), pos: t.s }; continue; }
        break;
      }
      return l;
    }
    parseMul() {
      let l = this.parseUnary();
      for (;;) {
        if (this.isOp('*') || this.isOp('/') || this.isOp('%')) { const t = this.next(); l = { k: 'bin', op: t.v, l, r: this.parseUnary(), pos: t.s }; continue; }
        break;
      }
      return l;
    }
    parseUnary() {
      if (this.isOp('-')) {
        const t = this.next(); const e = this.parseUnary();
        if (e.k === 'lit' && (K.isNumType(e.t) || e.t === 'timespan') && e.v !== null) return { k: 'lit', t: e.t, v: -e.v, pos: t.s };
        return { k: 'un', op: '-', e, pos: t.s };
      }
      if (this.isOp('+')) { this.next(); return this.parseUnary(); }
      return this.parsePostfix();
    }
    parsePostfix() {
      let e = this.parsePrimary();
      for (;;) {
        if (this.isOp('.') ) {
          const pos = this.next().s;
          let name;
          const t = this.tok;
          if (t.t === 'id') name = this.next().v;
          else if (t.t === 'raw') { name = t.v; this.fail('Unexpected "(" after .' + t.v, t.s); }
          else if (t.t === 'num') { name = String(this.next().v); }
          else if (this.isOp('[') && this.peek(1).t === 'str') { this.next(); name = this.next().v; this.expectOp(']'); }
          else this.fail('Expected a property name after "."');
          e = { k: 'member', obj: e, name, pos };
          continue;
        }
        if (this.isOp('[')) {
          const pos = this.next().s;
          const idx = this.parseExpr();
          this.expectOp(']');
          e = { k: 'index', obj: e, idx, pos };
          continue;
        }
        break;
      }
      return e;
    }
    parseCallArgs() {
      this.expectOp('(');
      const args = [];
      if (this.acceptOp(')')) return args;
      for (;;) {
        const pos = this.tok.s;
        if (this.isOp('*') && (this.isOp(',', 1) || this.isOp(')', 1))) { this.next(); args.push({ k: 'star', pos }); }
        else if (this.isId() && this.isOp('=', 1)) { // named arg (plugins)
          const nm = this.next().v; this.next();
          const ex = this.parseTabularOrExpr(); ex.argName = nm; args.push(ex);
        } else args.push(this.parseTabularOrExpr());
        if (this.acceptOp(',')) continue;
        this.expectOp(')');
        return args;
      }
    }
    parsePrimary() {
      const t = this.tok;
      const pos = t.s;
      switch (t.t) {
        case 'num': this.next(); return { k: 'lit', t: t.real ? 'real' : 'long', v: t.v, pos };
        case 'ts': this.next(); return { k: 'lit', t: 'timespan', v: t.v, pos };
        case 'str': {
          let v = this.next().v;
          while (this.tok.t === 'str') v += this.next().v;
          if (this.searchMode) return { k: 'searchterm', v, pos };
          return { k: 'lit', t: 'string', v, pos };
        }
        case 'raw': this.next(); return this.rawLiteral(t);
        case 'op':
          if (t.v === '(') {
            this.next();
            const e = this.parseTabularOrExpr();
            if (this.isOp(',')) { // tuple-ish (used by in-lists in some contexts)
              this.fail('Unexpected "," inside parentheses');
            }
            this.expectOp(')');
            return e.k === 'pipe' ? { k: 'tabular', q: e, pos } : e;
          }
          if (t.v === '*') { this.next(); return { k: 'star', pos }; }
          if (t.v === '[' && this.peek(1).t === 'str' && this.isOp(']', 2)) {
            this.next(); const name = this.next().v; this.next();
            return { k: 'col', name, pos, bracket: true };
          }
          if (t.v === '[') { // dynamic array shorthand isn't KQL, but give a friendly error
            this.fail('Unexpected "[" — use dynamic([...]) for array literals');
          }
          break;
        case 'id': {
          const v = t.v;
          if (v === 'true' || v === 'false') { this.next(); return { k: 'lit', t: 'bool', v: v === 'true', pos }; }
          if (v === '$left' || v === '$right') {
            this.next(); this.expectOp('.');
            return { k: 'dollar', side: v.slice(1), name: this.parseName('column name'), pos };
          }
          if (v === 'typeof' && this.isOp('(', 1)) {
            this.next(); this.next();
            const ty = K.normType(this.parseName('type'));
            this.expectOp(')');
            return { k: 'typeof', t: ty, pos };
          }
          if (v === 'datatable' && this.isOp('(', 1)) return this.parseDatatable();
          if (v === 'range' && this.isNameStart(1) && !this.isOp('(', 1)) return this.parseRangeSource();
          if (v === 'print') return this.parsePrint();
          if (v === 'union' && !this.isOp('(', 1)) return this.parseUnion(null);
          if (this.isOp('(', 1)) {
            this.next();
            // a parenthesized tabular expression immediately followed by a name? no — function call
            const args = this.parseCallArgs();
            return { k: 'call', name: v, args, pos };
          }
          this.next();
          return { k: 'col', name: v, pos };
        }
      }
      this.fail('Unexpected ' + this.desc(t));
    }

    rawLiteral(t) {
      const pos = t.s;
      const raw = t.raw.trim();
      const type = K.normType(t.v, pos);
      if (raw === 'null') return { k: 'lit', t: type, v: type === 'string' ? '' : null, pos };
      switch (type) {
        case 'datetime': {
          if (raw === '') return { k: 'lit', t: 'datetime', v: null, pos };
          const v = K.parseDatetime(raw.replace(/^["']|["']$/g, ''));
          if (v === null) this.fail('Invalid datetime literal: ' + raw, pos);
          return { k: 'lit', t: 'datetime', v, pos };
        }
        case 'timespan': {
          const v = K.parseTimespan(raw.replace(/^["']|["']$/g, ''));
          if (v === null) this.fail('Invalid timespan literal: ' + raw, pos);
          return { k: 'lit', t: 'timespan', v, pos };
        }
        case 'guid': {
          const v = K.parseGuid(raw);
          if (v === null) this.fail('Invalid guid literal: ' + raw, pos);
          return { k: 'lit', t: 'guid', v, pos };
        }
        case 'dynamic': {
          let v;
          try { v = raw === '' ? null : K.parseDynamicLiteral(raw); } catch (e) { this.fail(e.message, pos); }
          return { k: 'lit', t: 'dynamic', v, pos };
        }
        case 'bool': {
          const v = K.toBool(raw);
          if (v === null) this.fail('Invalid bool literal: ' + raw, pos);
          return { k: 'lit', t: 'bool', v, pos };
        }
        default: { // int long real decimal
          let v = K.toNumber(raw);
          if (v === null) {
            // allow expressions like long(-1)?  treat as number parse failure
            this.fail('Invalid ' + type + ' literal: ' + raw, pos);
          }
          if (K.isIntType(type)) v = Math.trunc(v);
          return { k: 'lit', t: type, v, pos };
        }
      }
    }
  }

  const KNOWN_OPS = ['where', 'filter', 'extend', 'project', 'project-away', 'project-keep', 'project-rename', 'project-reorder',
    'summarize', 'count', 'take', 'limit', 'top', 'sort', 'order', 'distinct', 'join', 'lookup', 'union', 'mv-expand', 'mv-apply',
    'parse', 'parse-where', 'parse-kv', 'make-series', 'render', 'getschema', 'serialize', 'sample', 'sample-distinct', 'as',
    'invoke', 'evaluate', 'search', 'top-nested', 'top-hitters', 'facet', 'fork', 'partition', 'consume', 'scan'];
  K.KNOWN_OPS = KNOWN_OPS;
  function lev(a, b) {
    const m = a.length, n = b.length; const d = [];
    for (let i = 0; i <= m; i++) { d[i] = [i]; }
    for (let j = 0; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  K.lev = lev;
  function suggestOp(name) {
    const low = name.toLowerCase();
    if (KNOWN_OPS.includes(low)) return ' — KQL is case-sensitive, did you mean "' + low + '"?';
    let best = null, bd = 3;
    for (const o of KNOWN_OPS) { const d = lev(low, o); if (d < bd) { bd = d; best = o; } }
    return best ? ' — did you mean "' + best + '"?' : '';
  }
  K.suggestFrom = function (name, list) {
    const low = name.toLowerCase();
    for (const o of list) if (o.toLowerCase() === low) return o;
    let best = null, bd = Math.max(2, Math.floor(name.length / 3));
    for (const o of list) { const d = lev(low, o.toLowerCase()); if (d < bd) { bd = d; best = o; } }
    return best;
  };

  K.parse = function (src) { return new Parser(src).parseQuery(); };
  K.Parser = Parser;
})(globalThis.KQL = globalThis.KQL || {});
