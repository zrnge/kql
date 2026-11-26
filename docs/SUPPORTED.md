# What KQL Local supports

This list is generated from the engine itself (`node tests/gen-supported.js`), so it matches the code.

## Statements
`let` (scalars, tabular expressions, scalar and tabular functions with typed and default parameters, `view`), `materialize()`, `toscalar()`, multiple tabular statements (one result tab each), `set` (ignored), `declare query_parameters` (defaults only).

## Tabular sources
Table names, `datatable`, `range`, `print`, `externaldata` (see below), `union` (with wildcards, `kind=`, `withsource=`), `search` (terms, `Col:term`, `*` wildcards, `in (T1, T2)`), `table()`, tabular `let` functions.

## Tabular operators (41)
`where`, `filter`, `extend`, `project`, `project-away`, `project-keep`, `project-rename`, `project-reorder`, `summarize`, `count`, `take`, `limit`, `top`, `sort`, `order`, `distinct`, `join`, `lookup`, `union`, `mv-expand`, `mv-apply`, `parse`, `parse-where`, `parse-kv`, `make-series`, `render`, `getschema`, `serialize`, `sample`, `sample-distinct`, `as`, `invoke`, `evaluate`, `search`, `top-nested`, `top-hitters`, `facet`, `fork`, `partition`, `consume`, `scan`

Join kinds: `innerunique` (default), `inner`, `leftouter`, `rightouter`, `fullouter`, `leftsemi`, `leftanti` (`anti`, `leftantisemi`), `rightsemi`, `rightanti`. Hints (`hint.strategy` …) are accepted and ignored.

## externaldata without a network
`externaldata (Col:type, ...) [ "url", ... ] with (format=..., ignoreFirstRecord=..., ingestionMapping=...)` is supported, but KQL Local never downloads the URL. Each location is matched to a file you choose (by full URL, URL without its query string such as a SAS token, or file name, case-insensitive); when one is missing, the page asks for it and re-runs the query. `data:` URLs are decoded directly. Formats: `csv`, `tsv`, `tsve`, `psv`, `scsv`, `sohsv`, `txt`, `raw`, `json`, `multijson`, `singlejson`, `w3clogfile`. Chosen files stay in the tab's memory only.

## evaluate plugins
`bag_unpack`, `pivot`, `narrow`, `ipv4_lookup`, `ipv6_lookup`

## render
`timechart`, `linechart`, `areachart`, `stackedareachart`, `columnchart`, `barchart`, `piechart`, `scatterchart`, `anomalychart`, `card`, `table`, with `title`, `xtitle`, `ytitle`, `xcolumn`, `ycolumns`, `series`, `kind` (`stacked`, `stacked100`), `legend`, `ymin`, `ymax`, `anomalycolumns`.

## Aggregation functions (52)
`any`, `anyif`, `arg_max`, `arg_min`, `avg`, `avgif`, `binary_all_and`, `binary_all_or`, `binary_all_xor`, `buildschema`, `count`, `count_distinct`, `count_distinctif`, `countif`, `dcount`, `dcountif`, `hll`, `hll_if`, `hll_merge`, `make_bag`, `make_bag_if`, `make_list`, `make_list_if`, `make_list_with_nulls`, `make_set`, `make_set_if`, `makelist`, `makelist_if`, `makeset`, `makeset_if`, `max`, `maxif`, `merge_tdigest`, `min`, `minif`, `percentile`, `percentiles`, `percentiles_array`, `percentilesw`, `percentilew`, `stdev`, `stdevif`, `stdevp`, `sum`, `sumif`, `take_any`, `take_anyif`, `tdigest`, `tdigest_merge`, `variance`, `varianceif`, `variancep`

## Window functions
`row_number`, `prev`, `next`, `row_cumsum`, `row_rank_dense`, `row_rank_min`, `row_window_session`

## Scalar functions (285)
`abs`, `acos`, `ago`, `array_concat`, `array_iff`, `array_iif`, `array_index_of`, `array_length`, `array_reverse`, `array_rotate_left`, `array_rotate_right`, `array_shift_left`, `array_shift_right`, `array_slice`, `array_sort_asc`, `array_sort_desc`, `array_split`, `array_sum`, `asin`, `atan`, `atan2`, `bag_has_key`, `bag_keys`, `bag_merge`, `bag_pack`, `bag_pack_all`, `bag_pack_columns`, `bag_remove_keys`, `bag_set_key`, `bag_zip`, `base64_decode_toarray`, `base64_decode_toguid`, `base64_decode_tostring`, `base64_decodestring`, `base64_encode_fromarray`, `base64_encode_fromguid`, `base64_encode_tostring`, `base64_encodestring`, `bin`, `bin_at`, `binary_and`, `binary_not`, `binary_or`, `binary_shift_left`, `binary_shift_right`, `binary_xor`, `bitset_count_ones`, `case`, `ceiling`, `coalesce`, `column_ifexists`, `cos`, `cot`, `countof`, `current_cluster_endpoint`, `current_cursor`, `current_database`, `current_principal`, `current_principal_details`, `cursor_current`, `dateadd`, `datediff`, `datepart`, `datetime_add`, `datetime_diff`, `datetime_local_to_utc`, `datetime_part`, `datetime_to_unixtime_seconds`, `datetime_utc_to_local`, `dayofmonth`, `dayofweek`, `dayofyear`, `dcount_hll`, `degrees`, `dynamic_to_json`, `endofday`, `endofmonth`, `endofweek`, `endofyear`, `estimate_data_size`, `exp`, `exp10`, `exp2`, `extract`, `extract_all`, `extract_json`, `extractjson`, `floor`, `format_bytes`, `format_datetime`, `format_ipv4`, `format_ipv4_mask`, `format_timespan`, `gamma`, `getmonth`, `gettype`, `getyear`, `has_any_ipv4`, `has_any_ipv4_prefix`, `has_ipv4`, `has_ipv4_prefix`, `hash`, `hash_combine`, `hash_many`, `hash_md5`, `hash_sha1`, `hash_sha256`, `hourofday`, `iff`, `iif`, `indexof`, `indexof_regex`, `ingestion_time`, `ipv4_compare`, `ipv4_is_in_any_range`, `ipv4_is_in_range`, `ipv4_is_match`, `ipv4_is_private`, `ipv4_netmask_suffix`, `ipv6_compare`, `ipv6_is_in_any_range`, `ipv6_is_in_range`, `ipv6_is_match`, `isascii`, `isempty`, `isfinite`, `isinf`, `isnan`, `isnotempty`, `isnotnull`, `isnull`, `isutf8`, `jaccard_index`, `log`, `log10`, `log1p`, `log2`, `loggamma`, `make_datetime`, `make_string`, `make_timespan`, `max_of`, `min_of`, `monthofyear`, `new_guid`, `not`, `notempty`, `notnull`, `now`, `pack`, `pack_all`, `pack_array`, `pack_dictionary`, `parse_command_line`, `parse_csv`, `parse_ipv4`, `parse_ipv4_mask`, `parse_ipv6`, `parse_ipv6_mask`, `parse_json`, `parse_path`, `parse_url`, `parse_urlquery`, `parse_user_agent`, `parse_version`, `parse_xml`, `percentile_array_tdigest`, `percentile_tdigest`, `pi`, `pow`, `radians`, `rand`, `range`, `rank_tdigest`, `regex_quote`, `repeat`, `replace`, `replace_regex`, `replace_string`, `replace_strings`, `reverse`, `round`, `series_abs`, `series_acos`, `series_add`, `series_asin`, `series_atan`, `series_atan2`, `series_avg`, `series_ceiling`, `series_cos`, `series_cot`, `series_decompose`, `series_decompose_anomalies`, `series_decompose_forecast`, `series_divide`, `series_equals`, `series_exp`, `series_fill_backward`, `series_fill_const`, `series_fill_forward`, `series_fill_linear`, `series_fir`, `series_fit_line`, `series_fit_line_dynamic`, `series_floor`, `series_greater`, `series_greater_equals`, `series_iir`, `series_less`, `series_less_equals`, `series_log`, `series_max`, `series_min`, `series_multiply`, `series_not_equals`, `series_outliers`, `series_pow`, `series_sign`, `series_sin`, `series_stats`, `series_stats_dynamic`, `series_stdev`, `series_subtract`, `series_sum`, `series_tan`, `series_variance`, `set_difference`, `set_has_element`, `set_intersect`, `set_union`, `sign`, `sin`, `split`, `sqrt`, `startofday`, `startofmonth`, `startofweek`, `startofyear`, `strcat`, `strcat_array`, `strcat_delim`, `strcmp`, `string_size`, `strlen`, `strrep`, `substring`, `tan`, `tobool`, `toboolean`, `todatetime`, `todecimal`, `todouble`, `todynamic`, `toguid`, `tohex`, `toint`, `tolong`, `tolower`, `toobject`, `toreal`, `toscalar`, `tostring`, `totime`, `totimespan`, `tounixtime`, `toupper`, `translate`, `treepath`, `trim`, `trim_end`, `trim_start`, `unicode_codepoints_from_string`, `unicode_codepoints_to_string`, `unixtime_microseconds_todatetime`, `unixtime_milliseconds_todatetime`, `unixtime_nanoseconds_todatetime`, `unixtime_seconds_todatetime`, `url_decode`, `url_encode`, `url_encode_component`, `utcnow`, `week_of_year`, `weekofyear`, `zip`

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
