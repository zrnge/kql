/* Regenerates docs/SUPPORTED.md from the engine's registries: node tests/gen-supported.js */
const fs = require('fs');
const path = require('path');
const K = require('./load.js');
const WIN = ['row_number', 'prev', 'next', 'row_cumsum', 'row_rank_dense', 'row_rank_min', 'row_window_session'];
const fn = Object.keys(K.FN).concat(Object.keys(K.SPECIAL).filter(x => !WIN.includes(x) && !['typeof', 'getschema', 'materialize', 'table'].includes(x))).sort();
const agg = Object.keys(K.AGG).sort();
const code = (a) => a.map(x => '`' + x + '`').join(', ');
const tpl = fs.readFileSync(path.join(__dirname, 'SUPPORTED.template.md'), 'utf8');
const out = tpl.replace('{{OPS_COUNT}}', K.KNOWN_OPS.length).replace('{{OPS}}', code(K.KNOWN_OPS))
  .replace('{{AGG_COUNT}}', agg.length).replace('{{AGG}}', code(agg))
  .replace('{{WIN}}', code(WIN))
  .replace('{{FN_COUNT}}', fn.length).replace('{{FN}}', code(fn));
fs.writeFileSync(path.join(__dirname, '..', 'docs', 'SUPPORTED.md'), out);
console.log('docs/SUPPORTED.md: ' + K.KNOWN_OPS.length + ' operators, ' + agg.length + ' aggregations, ' + fn.length + ' scalar functions');
