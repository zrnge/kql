# What KQL Local supports

This list is generated from the engine itself (`node tests/gen-supported.js`), so it matches the code.

## Statements
`let` (scalars, tabular expressions, scalar and tabular functions with typed and default parameters, `view`), `materialize()`, `toscalar()`, multiple tabular statements (one result tab each), `set` (ignored), `declare query_parameters` (defaults only).

## Tabular sources
Table names, `datatable`, `range`, `print`, `externaldata` (see below), `union` (with wildcards, `kind=`, `withsource=`), `search` (terms, `Col:term`, `*` wildcards, `in (T1, T2)`), `table()`, tabular `let` functions.

## Tabular operators ({{OPS_COUNT}})
{{OPS}}

Join kinds: `innerunique` (default), `inner`, `leftouter`, `rightouter`, `fullouter`, `leftsemi`, `leftanti` (`anti`, `leftantisemi`), `rightsemi`, `rightanti`. Hints (`hint.strategy` …) are accepted and ignored.

## externaldata without a network
`externaldata (Col:type, ...) [ "url", ... ] with (format=..., ignoreFirstRecord=..., ingestionMapping=...)` is supported, but KQL Local never downloads the URL. Each location is matched to a file you choose (by full URL, URL without its query string such as a SAS token, or file name, case-insensitive); when one is missing, the page asks for it and re-runs the query. `data:` URLs are decoded directly. Formats: `csv`, `tsv`, `tsve`, `psv`, `scsv`, `sohsv`, `txt`, `raw`, `json`, `multijson`, `singlejson`, `w3clogfile`. Chosen files stay in the tab's memory only.

## evaluate plugins
`bag_unpack`, `pivot`, `narrow`, `ipv4_lookup`, `ipv6_lookup`

## render
`timechart`, `linechart`, `areachart`, `stackedareachart`, `columnchart`, `barchart`, `piechart`, `scatterchart`, `anomalychart`, `card`, `table`, with `title`, `xtitle`, `ytitle`, `xcolumn`, `ycolumns`, `series`, `kind` (`stacked`, `stacked100`), `legend`, `ymin`, `ymax`, `anomalycolumns`.

## Aggregation functions ({{AGG_COUNT}})
{{AGG}}

## Window functions
{{WIN}}

## Scalar functions ({{FN_COUNT}})
{{FN}}

## Scalar operators
`==` `!=` `<` `<=` `>` `>=` `=~` `!~` `+` `-` `*` `/` `%` `and` `or`, `contains` `has` `hasprefix` `hassuffix` `startswith` `endswith` (each with `_cs` and `!` forms), `in` `!in` `in~` `!in~` (lists, dynamic arrays and subqueries), `has_any` `has_all`, `between` `!between` (including `datetime .. timespan`), `matches regex`.

## Literals
`long`, `real`, hex, `1d` / `2h` / `30m` / `10s` / `100ms` / `1tick` timespans, `datetime(...)`, `timespan(...)`/`time(...)`, `dynamic(...)` (JSON, single quotes allowed), `guid(...)`, typed nulls such as `int(null)`, strings `"..."` `'...'` `@"verbatim"` `h"obfuscated"` and `\`\`\`multi-line\`\`\``, adjacent string concatenation, `//` comments.

## Not available
- `cluster()`, `database()`, `http_request`, `sql_request`, `python()`, `r()`: they need network access or a sandbox, which this page forbids by design.
- `find`, `reduce`, graph operators (`make-graph`, `graph-match`), `evaluate autocluster / basket / diffpatterns / sequence_detect`.
- Management commands (`.show`, `.create`, …).

## Differences from Azure Data Explorer
| Area | KQL Local | ADX |
|---|---|---|
| `dcount`, `hll`, `percentile(s)` | exact (nearest-rank percentiles) | estimates (HyperLogLog, T-Digest); can differ slightly on large data |
| `series_decompose_anomalies`, `series_decompose`, `series_outliers` | simplified model (autocorrelation season + Tukey fences); a warning is shown | ADX's full algorithm |
| `hash()` | stable 53-bit hash, good for sampling | xxHash64 values (different numbers) |
| `datetime` precision | about 0.25 µs (values are JavaScript doubles) | 100 ns ticks |
| `long` | exact up to 2^53 | 64-bit |
| `decimal` | stored as a double | 128-bit decimal |
| Type errors | some mismatches (e.g. comparing a `long` column with a string) are converted with a warning | rejected |
| `has` | term boundaries are any non-alphanumeric character (underscore separates terms) | term index; identical results expected on typical data |
