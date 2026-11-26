/* Runs every built-in example query against the sample data and checks it returns rows. */
const K = require('./load.js');
require('../js/samples.js');
require('../js/ui/examples.js');
const db = new Map();
for (const t of K.makeSamples(Date.UTC(2026, 10, 26, 12))) db.set(t.name, t);
let fail = 0;
for (const ex of K.EXAMPLES) {
  try {
    const r = K.run(ex.query, db, { now: Date.UTC(2026, 10, 26, 12) });
    const t = r.tables[0];
    const ok = t.rows.length > 0;
    if (!ok) fail++;
    console.log((ok ? '✓ ' : '✗ ') + ex.title + ' — ' + t.rows.length + ' rows, ' + Math.round(r.elapsedMs) + ' ms' + (r.warnings.length ? '  [warn: ' + r.warnings.map(w => w.msg).join('; ') + ']' : ''));
    if (process.env.SHOW) { console.log('   ' + t.columns.map(c => c.name).join(' | ')); t.rows.slice(0, 4).forEach(row => console.log('   ' + row.map((v, i) => K.toStr(v, t.columns[i].type)).join(' | ').slice(0, 300))); }
  } catch (e) { fail++; console.log('✗ ' + ex.title + ' — ERROR ' + e.message + (e.pos !== undefined ? ' @' + JSON.stringify(K.lineCol(ex.query, e.pos)) : '')); }
}
console.log(fail ? fail + ' example(s) failed' : 'all examples ok');
process.exit(fail ? 1 : 0);
