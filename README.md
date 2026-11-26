# KQL Local

Run Kusto Query Language (KQL) queries against your own log files, entirely inside your browser.

**Live:** https://zrnge.com/kql/

Drop JSON, CSV, Windows `.evtx`, syslog, web server, firewall or other log files onto the page. Each file becomes a table you can query with KQL: joins, `summarize`, `mv-expand`, `parse`, `make-series`, `scan`, `let` functions, charts and more. Nothing is uploaded anywhere.

## Your data stays on your machine, and the browser enforces it

The page ships a Content-Security-Policy with `connect-src 'none'`:

```
default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self';
connect-src 'none'; worker-src blob:; form-action 'none'; base-uri 'none'; object-src 'none'; frame-src 'none'
```

With that policy the browser refuses every `fetch`, XHR, WebSocket, beacon, remote image, remote font and remote script, whatever the page's code tries to do. The query engine runs in a Web Worker started from a `blob:` URL, which inherits the same policy.

The **Network sealed** badge in the header is a live self-test, not a label. On every load it:

1. tries a `fetch()` to example.com from the page,
2. sends a `navigator.sendBeacon()` to example.org,
3. asks the query worker to `fetch()` example.com,

and only shows **verified** if all three are refused. The deliberate failures appear as CSP errors in the browser console; that is the proof. To check for yourself, open developer tools, load a file and watch the Network panel: after the page's own files, nothing else is requested.

Other choices that follow from this:

- No CDNs, analytics, external fonts or third-party code. Fonts are self-hosted (SIL OFL).
- Loaded tables live only in the tab's memory. Reloading the page forgets them.
- `localStorage` keeps only your query text, query history and settings, never log data.
- The **Copy link** button puts only the query text in the URL fragment, which browsers never send to servers.
- `externaldata` works without the network: instead of downloading the URL, the page asks you to choose the file (matched by URL or file name) and runs the query on your copy. `http_request` and similar plugins are unavailable.

## Supported log formats

Detected automatically from content (file extension is a hint):

| Format | Notes |
|---|---|
| JSON array, JSON lines / NDJSON | Arrays inside `Records` (CloudTrail), `records` (Azure diagnostics), `value`, `events`, `hits.hits` (Elasticsearch) and similar wrappers are unwrapped. Nested objects become `dynamic` columns. |
| CSV, TSV, `;` and `\|` separated | RFC 4180 quoting, multi-line cells, BOM, Excel `sep=` line. Azure portal / Log Analytics exports work as-is (`TimeGenerated [UTC]` becomes `TimeGenerated`, US-style timestamps are parsed). |
| Windows `.evtx` | Native binary parser written in JavaScript, checked against python-evtx on six sample logs (5,992 records): every record and EventData field matches apart from formatting (hex vs base64, GUID case). Columns: `TimeCreated`, `EventID`, `Provider`, `Level`, `Task`, `Opcode`, `Keywords`, `EventRecordID`, `Channel`, `Computer`, `ProcessID`, `ThreadID`, `UserID`, and `EventData` as a `dynamic` bag (`EventData.TargetUserName`). |
| Event Viewer XML export | Same columns as `.evtx`. |
| Syslog | RFC 3164 (`/var/log/auth.log`, `messages`) and RFC 5424. Columns follow Sentinel's `Syslog` table. |
| Apache / nginx access logs | Common and combined formats. |
| IIS / W3C extended | `#Fields:` header; `date` + `time` become `TimeGenerated`. |
| Zeek (Bro) TSV logs | Uses `#types` for column types. |
| CEF, LEEF | Common CEF keys map to Sentinel `CommonSecurityLog` names (`src` → `SourceIP` …). |
| key=value (logfmt) | |
| Plain text | One row per line in `RawData`, plus `TimeGenerated` when lines start with timestamps. Use `parse` or `extract` from there. |
| `.gz` and `.zip` | Decompressed in the browser. Each file in a zip becomes a table. |

Column types are inferred (long, real, bool, datetime, dynamic, string). Column names are made query-friendly by default (`Event ID` → `Event_ID`, `@timestamp` → `timestamp`, `cs-method` → `cs_method`), so you don't have to write `['Event ID']`. In Settings you can keep the original names, keep every CSV column as `string`, or combine many files into one table.

## KQL coverage

KQL Local implements its own parser, type checker and execution engine in plain JavaScript. It covers the language analysts use daily:

- **41 tabular operators**, including `join` (all 9 kinds), `lookup`, `union`, `mv-expand`, `mv-apply`, `parse`, `parse-where`, `parse-kv`, `make-series`, `top-nested`, `scan`, `partition`, `fork`, `facet`, `evaluate` (`bag_unpack`, `pivot`, `narrow`, `ipv4_lookup`)
- **52 aggregation functions**, **7 window functions** and **285 scalar functions**: strings, regex, datetime, dynamic, IP (v4 and v6), hashing, base64, URL, series, math
- `let` statements with scalar and tabular functions, `materialize`, `toscalar`, subqueries in `in (...)`
- `externaldata` (csv, tsv, psv, scsv, txt, raw, json, multijson, w3clogfile; `ignoreFirstRecord`; `ingestionMapping`), resolved to files you choose; `data:` URLs work directly
- `render` charts: time, line, area, stacked area, column, bar, pie, scatter, anomaly and card

The full list, plus the known differences from Azure Data Explorer, is in [docs/SUPPORTED.md](docs/SUPPORTED.md). Anything that is not implemented fails with a clear error instead of returning a wrong answer.

Main differences from ADX: `dcount` and percentiles are exact here (ADX estimates them); `series_decompose_anomalies` uses a simplified model and says so; datetime precision is about 0.25 µs instead of 100 ns. Some type mismatches that ADX rejects (for example comparing a `long` column with a string) are converted with a warning.

## Using it

- **Shift+Enter** or **Ctrl+Enter** runs the query block under the cursor; blank lines separate queries (as in Azure Data Explorer). Select text to run just that.
- **Ctrl+Space** opens completions for operators, columns, tables and functions. **Ctrl+/** toggles comments.
- Double-click a row for its details. Right-click a cell to copy it, filter to it, exclude it or count by its column.
- Export results as CSV, TSV, JSON or JSON lines. Exports contain every row, not only those shown.
- **Examples** contains hunting queries for the built-in synthetic sample data (password spray, brute force, encoded PowerShell, LOLBins, impossible travel, beaconing, anomaly detection and more).

Performance, measured in headless Chrome in a test container: 500,000 JSON records (85 MB) load in about 1.6 s, and typical `where` + `summarize` queries over them return in 30 to 350 ms. Very large inputs are limited by browser memory (a few million rows per tab is realistic).

## Deploying to GitHub Pages at zrnge.com/kql

`zrnge.com` is the custom domain of the user site (`zrnge/zrnge.github.io`), so every project site of that account is served under it automatically. This repository therefore appears at `https://zrnge.com/kql/` without any DNS change.

1. Push this repository to `github.com/zrnge/kql` (branch `main`).
2. On GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, branch `main`, folder `/ (root)`.
3. Do **not** add a `CNAME` file or a custom domain to this repository. That would take `zrnge.com` away from the user site.
4. Wait for the Pages build, then open `https://zrnge.com/kql/` and check that the badge says **Network sealed · verified**.

There is no build step. The site is static HTML, CSS and JavaScript. `.nojekyll` stops GitHub from running Jekyll over it.

Run it locally with any static server (the worker needs `http://`; opening `index.html` from disk also works but runs queries on the main thread):

```sh
python3 -m http.server 8000
# then open http://localhost:8000/
```

## Tests

```sh
npm test        # or: node tests/engine.test.js && node tests/loaders.test.js && node tests/examples.test.js
```

- `tests/engine.test.js`: about 210 query tests. Expected values come from the documented examples in Microsoft's KQL reference wherever one exists.
- `tests/loaders.test.js`: format detection, parsing and typing for every supported log format.
- `tests/examples.test.js`: every built-in example query runs against the sample data and returns rows.

A GitHub Actions workflow runs these on every push and pull request.

## Project layout

```
index.html              page + Content-Security-Policy
css/app.css             styles (no inline styles anywhere, so style-src stays 'self')
fonts/                  Atkinson Hyperlegible and JetBrains Mono (SIL OFL)
js/engine/              lexer, parser, compiler, scalar functions, aggregations, operators
js/loaders/             CSV, XML, EVTX and text-format parsers
js/worker.js            query worker (also used on the main thread as a fallback)
js/samples.js           synthetic sample tables
js/ui/                  editor, grid, charts, examples, app glue
tests/                  Node test suites (no dependencies)
docs/SUPPORTED.md       generated coverage list (node tests/gen-supported.js)
```

## License

MIT, see [LICENSE](LICENSE). Bundled fonts are under the SIL Open Font License (see `fonts/`).

Kusto and KQL are Microsoft technologies. This project is an independent implementation and is not affiliated with or endorsed by Microsoft.
