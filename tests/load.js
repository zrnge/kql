// Loads the browser engine files into Node (they attach to globalThis.KQL)
const path = require('path');
const files = ['core', 'lexer', 'parser', 'compiler', 'hashes', 'functions', 'aggregates', 'operators'];
globalThis.KQL = globalThis.KQL || {};
for (const f of files) require(path.join(__dirname, '..', 'js', 'engine', f + '.js'));
const loaders = ['csv', 'xml', 'formats', 'evtx'];
for (const f of loaders) { try { require(path.join(__dirname, '..', 'js', 'loaders', f + '.js')); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; } }
module.exports = globalThis.KQL;
