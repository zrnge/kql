/* KQL Local engine tests. Run: node tests/engine.test.js
 * Expected values are taken from the documented examples in the Kusto Query Language reference
 * (learn.microsoft.com/kusto) wherever one exists; the rest follow documented semantics. */
const K = require('./load.js');
let pass = 0, fail = 0;
const failures = [];
const NOW = Date.UTC(2026, 10, 26, 12, 0, 0);

function fmt(t) { return t.rows.map(r => r.map((v, i) => K.toStr(v, t.columns[i].type))); }
function run(q, db) { return K.run(q, db || DB, { now: NOW }); }
function t(name, q, expected, opts) { if (process.env.DBG) process.stderr.write(name + '\n');
  opts = opts || {};
  try {
    const r = run(q, opts.db);
    const tb = r.tables[opts.table || 0];
    let got = fmt(tb);
    if (opts.sortRows) { got = got.slice().sort(); expected = expected.slice().sort(); }
    const okRows = JSON.stringify(got) === JSON.stringify(expected);
    const okCols = !opts.cols || JSON.stringify(tb.columns.map(c => c.name)) === JSON.stringify(opts.cols);
    const okTypes = !opts.types || JSON.stringify(tb.columns.map(c => c.type)) === JSON.stringify(opts.types);
    if (okRows && okCols && okTypes) pass++;
    else { fail++; failures.push({ name, q, expected, got, cols: tb.columns.map(c => c.name + ':' + c.type), wantCols: opts.cols, wantTypes: opts.types }); }
  } catch (e) { fail++; failures.push({ name, q, error: e.message, stack: e.stack.split('\n').slice(1, 3).join(' | ') }); }
}
function terr(name, q, rx) { if (process.env.DBG) process.stderr.write(name + '\n');
  try { run(q); fail++; failures.push({ name, q, error: 'expected an error matching ' + rx }); }
  catch (e) { if (rx.test(e.message)) pass++; else { fail++; failures.push({ name, q, error: 'wrong error: ' + e.message }); } }
}

// ---------------------------------------------------------------- fixtures
const db = new Map();
const add = (name, q) => { db.set(name, K.run(q, db, { now: NOW }).tables[0]); };
add('Events', `datatable(Timestamp:datetime, Computer:string, EventID:long, Account:string, Ip:string, Props:dynamic)[
  datetime(2024-01-01 10:00:00), "DC01", 4625, "admin", "10.0.0.5", dynamic({"LogonType": 3, "Tags": ["a","b"]}),
  datetime(2024-01-01 10:05:00), "DC01", 4625, "admin", "10.0.0.5", dynamic({"LogonType": 3, "Tags": []}),
  datetime(2024-01-01 10:06:00), "DC01", 4624, "admin", "10.0.0.5", dynamic({"LogonType": 10}),
  datetime(2024-01-01 11:00:00), "WS02", 4688, "bob", "192.168.1.20", dynamic({"Cmd": "powershell -enc SQBFAFgA"}),
  datetime(2024-01-02 09:00:00), "WS02", 4624, "bob", "192.168.1.20", dynamic({"LogonType": 2})
]`);
add('Users', `datatable(Account:string, Dept:string)["admin","IT","bob","Sales","carol","HR"]`);
const DB = db;

// ---------------------------------------------------------------- literals & arithmetic
t('int division', 'print a = 5/2, b = 5.0/2, c = -5 % 3, d = 7 % 3', [['2', '2.5', '-2', '1']]);
t('timespan literals', 'print a = 1d + 2h, b = 90m, c = 1.5s, d = 100ms, e = 2h * 3, f = 1d / 1h', [['1.02:00:00', '01:30:00', '00:00:01.5000000', '00:00:00.1000000', '06:00:00', '24']]);
t('datetime arithmetic', 'print a = datetime(2024-01-02) - datetime(2024-01-01), b = datetime(2024-01-01) + 36h', [['1.00:00:00', '2024-01-02T12:00:00Z']]);
t('string literal kinds', 'print a = "x\\ty", b = @"C:\\temp", c = \'single\', d = "con" "cat", e = h"hidden"', [['x\ty', 'C:\\temp', 'single', 'concat', 'hidden']]);
t('typed nulls', 'print a = isnull(int(null)), b = isnull(datetime(null)), c = isempty(""), d = isnull("")', [['true', 'true', 'true', 'false']]);
t('dynamic literal', 'print d = dynamic({"a": [1, 2, {"b": "c"}]}) | project x = d.a[2].b, y = d["a"][0], z = array_length(d.a)', [['c', '1', '3']]);
t('dynamic single quotes', "print d = dynamic(['x', 'y'])", [['["x","y"]']]);
t('real formatting', 'print a = 1.0, b = 0.1 + 0.2, c = 1e3, d = real(nan), e = toreal(5)', [['1', '0.30000000000000004', '1000', 'NaN', '5']]);
t('let scalar', 'let x = 10; let y = x * 2; print y', [['20']]);
t('comments', 'print 1 // a comment\n| extend b = 2 // another', [['1', '2']]);

// ---------------------------------------------------------------- string operators (docs: datatypes-string-operators)
t('has is term based', 'print a = "KustoExplorerQueryRun" has "Explorer", b = "KustoExplorerQueryRun" contains "Explorer"', [['false', 'true']]);
t('hasprefix/hassuffix', 'print a = "North America" hasprefix "ame", b = "North America" hassuffix "ica", c = "North America" has "america"', [['true', 'true', 'true']]);
t('has with separators', 'print a = "ad67d136-c1db-4f9f-88ef-d94f3b6b0b5a;KustoExplorerQueryRun" has "c1db"', [['true']]);
t('case sensitivity', 'print a = "ABC" contains "b", b = "ABC" contains_cs "b", c = "ABC" =~ "abc", d = "ABC" == "abc", e = "ABC" !~ "abd"', [['true', 'false', 'true', 'false', 'true']]);
t('startswith/endswith', 'print a = "Hello" startswith "he", b = "Hello" startswith_cs "he", c = "Hello" endswith "LO", d = "Hello" !endswith "x"', [['true', 'false', 'true', 'true']]);
t('in / in~ / !in', 'print a = "a" in ("A", "b"), b = "a" in~ ("A", "b"), c = 3 in (1, 2, 3), d = 4 !in (1, 2)', [['false', 'true', 'true', 'true']]);
t('in dynamic array', 'let l = dynamic(["x", "y"]); print a = "y" in (l), b = "z" in (l)', [['true', 'false']]);
t('has_any / has_all', 'print a = "Failed password for root" has_any ("root", "admin"), b = "a b c" has_all ("a", "c"), c = "a b c" has_all ("a", "d")', [['true', 'true', 'false']]);
t('matches regex', 'print a = "abc123" matches regex @"\\d+$", b = "abc" matches regex "^\\\\d"', [['true', 'false']]);
t('between', 'print a = 5 between (1 .. 10), b = 5 !between (1 .. 4), c = datetime(2024-01-02) between (datetime(2024-01-01) .. 2d)', [['true', 'true', 'true']]);

// ---------------------------------------------------------------- string functions (docs examples)
t('strlen/substring', 'print a = strlen("hello"), b = substring("ABCD", 1, 2), c = substring("ABCD", 2), d = toupper("x")', [['5', 'BC', 'CD', 'X']]);
t('indexof docs', 'print idx1 = indexof("abcdefg","cde"), idx2 = indexof("abcdefg","cde",1,4), idx3 = indexof("abcdefg","cde",1,2), idx4 = indexof("abcdefg","cde",3,4), idx5 = indexof("abcdefg","cde",-5), idx6 = indexof(1234567,5,1,4), idx7 = indexof("abcdefg","cde",2,-1), idx8 = indexof("abcdefgabcdefg", "cde", 1, 10, 2), idx9 = indexof("abcdefgabcdefg", "cde", 1, -1, 3)', [['2', '2', '-1', '-1', '2', '4', '2', '9', '-1']]);
t('countof docs', 'print a = countof("aaa", "a"), b = countof("aaaa", "aa"), c = countof("ababa", "ab", "normal"), d = countof("ababa", "aba"), e = countof("ababa", "aba", "regex")', [['3', '3', '2', '2', '1']]);
t('extract docs', 'print a = extract("x=([0-9.]+)", 1, "hello x=45.6|wo"), b = extract("x=([0-9.]+)", 1, "hello x=45.6|wo", typeof(real)), c = extract("nomatch(\\\\d)", 1, "abc")', [['45.6', '45.6', '']]);
t('extract_all', 'print a = extract_all(@"(\\d+)", "a1 b22 c333"), b = extract_all(@"(\\w)(\\d)", "a1 b2")', [['["1","22","333"]', '[["a","1"],["b","2"]]']]);
t('split docs', 'print a = split("aa_bb", "_"), b = split("aaa_bbb_ccc", "_", 1), c = split("", "_"), d = split("a__b", "_")', [['["aa","bb"]', '["bbb"]', '[""]', '["a","","b"]']]);
t('replace_regex', 'print a = replace_regex("A magic trick can turn a cat into a dog", @"cat", "hamster"), b = replace_regex("ab12", @"(\\d)", @"<\\1>"), c = replace_string("aaa", "a", "b")', [['A magic trick can turn a hamster into a dog', 'ab<1><2>', 'bbb']]);
t('trim docs', 'print a = trim("--", "--Text--"), b = trim_start("--", "--Text--"), c = trim_end("--", "--Text--"), d = trim(@"[^\\w]+", "- Te xt  1-")', [['Text', 'Text--', '--Text', 'Te xt  1']]);
t('strcat and friends', 'print a = strcat("a", 1, true, 2.5), b = strcat_delim("-", "a", "b", "c"), c = strrep("ab", 3), d = strrep("x", 2, ","), e = reverse("abc")', [['a1true2.5', 'a-b-c', 'ababab', 'x,x', 'cba']]);
t('base64 docs', 'print a = base64_encode_tostring("Kusto1"), b = base64_decode_tostring("S3VzdG8="), c = base64_decode_toarray("S3VzdG8=")', [['S3VzdG8x', 'Kusto', '[75,117,115,116,111]']]);
t('url encode docs', 'print a = url_encode("https://www.bing.com/hello world"), b = url_encode_component("https://www.bing.com/hello world"), c = url_decode("https%3a%2f%2fwww.bing.com%2f")', [['https%3a%2f%2fwww.bing.com%2fhello+world', 'https%3a%2f%2fwww.bing.com%2fhello%20world', 'https://www.bing.com/']]);
t('hashes', 'print a = hash_md5("World"), b = hash_sha256("World"), c = hash_sha1("World")', [['f5a7924e621e84c9280a9a27e1bcb7f6', '78ae647dc5544d227130a0682a51e30bc7777fbb6d8a8f17007463a3ecd1d524', '70c07ec18ef89c5309bbb0937f3a6342411e1fdd']]);
t('translate', 'print a = translate("abc", "x", "abc"), b = translate("abc", "", "ab"), c = translate("krasp", "otsku", "spark")', [['xxx', '', 'kusto']]);
t('parse_url', 'print u = parse_url("https://user:pass@bing.com:1234/this/is/a/path?k1=v1&k2=v2#fragment") | project u.Scheme, u.Host, u.Port, u.Path, u.Username, u.["Query Parameters"].k2, u.Fragment', [['https', 'bing.com', '1234', '/this/is/a/path', 'user', 'v2', 'fragment']]);
t('parse_path', 'print p = parse_path(@"C:\\Users\\bob\\file.txt") | project p.DirectoryPath, p.Filename, p.Extension, p.DirectoryName', [['C:\\Users\\bob', 'file.txt', 'txt', 'bob']]);
t('parse_command_line', 'print a = parse_command_line(@"cmd.exe /c ""echo hi"" C:\\x\\", "windows")', [['["cmd.exe","/c","echo hi","C:\\\\x\\\\"]']]);
t('parse_csv', 'print a = parse_csv(\'aa,"b,b,b",cc,"Escaping quotes: ""Title""","line1\\nline2"\')', [['["aa","b,b,b","cc","Escaping quotes: \\"Title\\"","line1\\nline2"]']]);
t('parse_xml', 'print x = parse_xml("<event><Data Name=\\"a\\">1</Data><Data Name=\\"b\\">2</Data></event>") | project v = x.event.Data[1]["#text"], n = x.event.Data[0]["@Name"]', [['2', 'a']]);
t('extract_json', 'print a = extract_json("$.a.b[1]", \'{"a":{"b":[10,20]}}\', typeof(long)), b = extract_json("$[\'x\']", \'{"x":"y"}\')', [['20', 'y']]);

// ---------------------------------------------------------------- conversions
t('tostring', 'print a = tostring(datetime(2020-01-01)), b = tostring(1d), c = tostring(dynamic({"a":1})), d = tostring(1.5), e = tostring(true), f = tostring(int(null))', [['2020-01-01T00:00:00Z', '1.00:00:00', '{"a":1}', '1.5', 'true', '']]);
t('todatetime / totimespan', 'print a = todatetime("2015-12-31 23:59:59.9"), b = totimespan("0.00:01:00"), c = todatetime("not a date"), d = totimespan("1d")', [['2015-12-31T23:59:59.9000000Z', '00:01:00', '', '1.00:00:00']]);
t('toint / tolong / toreal', 'print a = toint("123"), b = toint(2.9), c = toint("abc"), d = tolong(-2.5), e = toreal("1.5"), f = tobool("TRUE"), g = toint(dynamic(7))', [['123', '2', '', '-2', '1.5', 'true', '7']]);
t('gettype', 'print a = gettype(1), b = gettype(1.0), c = gettype("x"), d = gettype(dynamic([1])), e = gettype(dynamic({})), f = gettype(now()), g = gettype(1d)', [['long', 'real', 'string', 'array', 'dictionary', 'datetime', 'timespan']]);
t('tolong(datetime) = ticks', 'print a = tolong(datetime(1970-01-01))', [['621355968000000000']]);

// ---------------------------------------------------------------- math & conditionals
t('round docs', 'print a = round(2.98765, 3), b = round(2.15, 1), c = round(2.15), d = round(-50.55, -2), e = round(21.5, -1)', [['2.988', '2.2', '2', '-100', '20']]);
t('math', 'print a = abs(-3), b = sqrt(16), c = pow(2, 10), d = log10(1000), e = floor(4.7, 1), f = ceiling(4.1), g = sign(-2), h = exp2(3)', [['3', '4', '1024', '3', '4', '5', '-1', '8']]);
t('iff / case / coalesce', 'print a = iff(1 > 2, "a", "b"), b = case(1 > 2, "a", 2 > 1, "b", "c"), c = coalesce(int(null), 5), d = coalesce("", "x"), e = iif(true, 1, 2.5)', [['b', 'b', '5', 'x', '1']]);
t('min_of / max_of', 'print a = max_of(1, 5, 3), b = min_of(4, 2), c = max_of(datetime(2020-01-01), datetime(2021-01-01))', [['5', '2', '2021-01-01T00:00:00Z']]);
t('bin docs', 'print a = bin(4.5, 1), b = bin(datetime(1970-05-11 13:45:07), 1d), c = bin(time(16d), 7d), d = bin(4, 3), e = bin(-1.5, 1)', [['4', '1970-05-11T00:00:00Z', '14.00:00:00', '3', '-2']]);
t('bin_at docs', 'print a = bin_at(6.5, 2.5, 7), b = bin_at(time(1h), 1d, 12h), c = bin_at(datetime(2017-05-15 10:20:00.0), 1d, datetime(1970-01-01 12:00:00.0))', [['4.5', '-12:00:00', '2017-05-14T12:00:00Z']]);
t('binary ops', 'print a = binary_and(6, 3), b = binary_or(6, 3), c = binary_xor(6, 3), d = binary_shift_left(1, 4), e = bitset_count_ones(255)', [['2', '7', '5', '16', '8']]);

// ---------------------------------------------------------------- datetime functions (docs)
t('datetime_diff docs', "print year = datetime_diff('year',datetime(2017-01-01),datetime(2000-12-31)), quarter = datetime_diff('quarter',datetime(2017-07-01),datetime(2017-03-30)), month = datetime_diff('month',datetime(2017-01-01),datetime(2015-12-30)), week = datetime_diff('week',datetime(2017-10-29 00:00),datetime(2017-09-30 23:59)), day = datetime_diff('day',datetime(2017-10-29 00:00),datetime(2017-09-30 23:59)), hour = datetime_diff('hour',datetime(2017-10-31 01:00),datetime(2017-10-30 23:59)), minute = datetime_diff('minute',datetime(2017-10-30 23:05:01.0000000),datetime(2017-10-30 23:00:59.999)), second = datetime_diff('second',datetime(2017-10-30 23:00:10.100),datetime(2017-10-30 23:00:00.900)), millisecond = datetime_diff('millisecond',datetime(2017-10-30 23:00:00.200100),datetime(2017-10-30 23:00:00.100900))", [['17', '2', '13', '5', '29', '2', '5', '10', '100']]);
t('datetime_add docs', "print a = datetime_add('month', 1, datetime(2017-01-31)), b = datetime_add('year', 1, datetime(2016-02-29)), c = datetime_add('hour', -1, datetime(2017-01-01))", [['2017-02-28T00:00:00Z', '2017-02-28T00:00:00Z', '2016-12-31T23:00:00Z']]);
t('datetime_part', "print a = datetime_part('year', datetime(2017-10-30 01:02:03.7654321)), b = datetime_part('quarter', datetime(2017-10-30)), c = datetime_part('dayOfYear', datetime(2017-10-30)), d = datetime_part('hour', datetime(2017-10-30 01:02:03)), e = datetime_part('week_of_year', datetime(2017-10-30))", [['2017', '4', '303', '1', '44']]);
t('startof/endof docs', 'print a = startofmonth(datetime(2017-01-01 10:10:17), -1), b = endofmonth(datetime(2017-01-01 10:10:17), 1), c = startofweek(datetime(2017-01-04)), d = startofyear(datetime(2017-06-01)), e = endofday(datetime(2017-01-01 10:10:17))', [['2016-12-01T00:00:00Z', '2017-02-28T23:59:59.9999999Z', '2017-01-01T00:00:00Z', '2017-01-01T00:00:00Z', '2017-01-01T23:59:59.9999999Z']]);
t('dayofweek & friends', 'print a = dayofweek(datetime(1947-11-30 10:00:05)), b = dayofweek(datetime(1970-05-11)), c = dayofmonth(datetime(2015-12-14)), d = dayofyear(datetime(2015-12-14)), e = hourofday(datetime(2015-12-14 18:54)), f = getmonth(datetime(2015-10-12)), g = week_of_year(datetime(2020-12-31))', [['00:00:00', '1.00:00:00', '14', '348', '18', '10', '53']]);
t('format_datetime docs', "print a = format_datetime(datetime(2015-12-14 02:03:04.12345), 'y-M-d h:m:s.fffffff'), b = format_datetime(datetime(2015-12-14 02:03:04.12345), 'yy-MM-dd hh:mm:ss'), c = format_datetime(datetime(2015-12-14 22:03:04), 'yyyy-MM-dd [HH:mm] tt')", [['15-12-14 2:3:4.1234500', '15-12-14 02:03:04', '2015-12-14 [22:03] PM']]);
t('format_timespan docs', "print a = format_timespan(time(14.02:03:04.12345), 'h:m:s.fffffff'), b = format_timespan(time(29.09:00:05.12345), 'dd.hh:mm:ss [fffffff]'), c = format_timespan(time(1.12:00:00), 'd.HH')", [['2:3:4.1234500', '29.09:00:05 [1234500]', '1.12']]);
t('make_datetime / make_timespan', 'print a = make_datetime(2017,10,01,12,10), b = make_timespan(1,12,30,55.2), c = make_timespan(2, 30)', [['2017-10-01T12:10:00Z', '1.12:30:55.2000000', '02:30:00']]);
t('unixtime', 'print a = unixtime_seconds_todatetime(1546300800), b = unixtime_milliseconds_todatetime(1546300800123), c = unixtime_microseconds_todatetime(1546300800123456)', [['2019-01-01T00:00:00Z', '2019-01-01T00:00:00.1230000Z', '2019-01-01T00:00:00.1234560Z']]);
t('now/ago', 'print a = now(), b = ago(1d), c = now(-1h)', [['2026-11-26T12:00:00Z', '2026-11-25T12:00:00Z', '2026-11-26T11:00:00Z']]);
t('timezone conversion', "print a = datetime_utc_to_local(datetime(2020-07-01 12:00), 'America/New_York'), b = datetime_local_to_utc(datetime(2020-07-01 08:00), 'America/New_York')", [['2020-07-01T08:00:00Z', '2020-07-01T12:00:00Z']]);

// ---------------------------------------------------------------- dynamic / arrays
t('array functions', 'print a = array_slice(dynamic([1,2,3,4]), 1, 2), b = array_concat(dynamic([1,2]), dynamic([3])), c = array_reverse(dynamic([1,2,3])), d = array_index_of(dynamic(["a","b"]), "b"), e = array_sum(dynamic([1,2,3.5])), f = array_length(dynamic({}))', [['[2,3]', '[1,2,3]', '[3,2,1]', '1', '6.5', '']]);
t('array sort/rotate/shift', 'print a = array_sort_asc(dynamic([3,1,2])), b = array_sort_desc(dynamic(["b","a","c"])), c = array_rotate_left(dynamic([1,2,3,4,5]), 2), d = array_shift_right(dynamic([1,2,3,4,5]), 1, -1)', [['[1,2,3]', '["c","b","a"]', '[3,4,5,1,2]', '[-1,1,2,3,4]']]);
t('set functions', 'print a = set_union(dynamic([1,2]), dynamic([2,3])), b = set_intersect(dynamic([1,2,3]), dynamic([2,3,4])), c = set_difference(dynamic([1,2,3]), dynamic([2])), d = set_has_element(dynamic(["a"]), "a")', [['[1,2,3]', '[2,3]', '[1,3]', 'true']]);
t('bag functions', 'print a = bag_keys(dynamic({"a":1,"b":2})), b = bag_pack("x", 1, "y", "z"), c = bag_merge(dynamic({"a":1}), dynamic({"a":2,"b":3})), d = bag_remove_keys(dynamic({"a":1,"b":2}), dynamic(["a"])), e = bag_has_key(dynamic({"a":{"b":1}}), "$.a.b")', [['["a","b"]', '{"x":1,"y":"z"}', '{"a":1,"b":3}', '{"b":2}', 'true']]);
t('pack_array / zip / repeat / range', 'print a = pack_array(1, "x", true), b = zip(dynamic([1,2]), dynamic(["a","b"])), c = repeat("x", 3), d = range(1, 7, 3)', [['[1,"x",true]', '[[1,"a"],[2,"b"]]', '["x","x","x"]', '[1,4,7]']]);
t('todynamic indexing', 'print a = todynamic("[1,2]")[1], b = parse_json(\'{"k":{"v":5}}\').k.v, c = parse_json("not json"), d = todynamic(\'{"a":1}\')["a"]', [['2', '5', 'not json', '1']]);
t('pack_all', 'datatable(a:long, b:string)[1, "x"] | extend p = pack_all()', [['1', 'x', '{"a":1,"b":"x"}']]);
t('dynamic comparisons', 'print d = dynamic({"lvl": "Error", "n": 5}) | where d.lvl == "Error" and d.n > 3 | project ok = 1', [['1']]);
t('treepath', 'print a = treepath(dynamic({"a":1, "b":{"c":[1]}}))', [['["$.a","$.b","$.b.c","$.b.c[0]"]']]);

// ---------------------------------------------------------------- IP functions (docs)
t('ipv4 functions', 'print a = ipv4_is_in_range("192.168.1.6", "192.168.1.1/24"), b = ipv4_is_private("10.1.2.3"), c = ipv4_is_private("8.8.8.8"), d = parse_ipv4("127.0.0.1"), e = ipv4_compare("192.168.1.1", "192.168.1.255", 24), f = format_ipv4_mask("192.168.1.255", 24), g = ipv4_is_match("192.168.1.1/24", "192.168.1.255")', [['true', 'true', 'false', '2130706433', '0', '192.168.1.0/24', 'true']]);
t('ipv4 any range / has_ipv4', 'print a = ipv4_is_in_any_range("10.0.0.5", "192.168.0.0/16", "10.0.0.0/8"), b = has_ipv4("login from 10.1.1.1 port 22", "10.1.1.1"), c = has_ipv4("x 10.1.1.12", "10.1.1.1"), d = has_ipv4_prefix("x 10.1.1.12 y", "10.1.")', [['true', 'true', 'false', 'true']]);
t('ipv6 functions', 'print a = ipv6_compare("::ffff:7f00:1", "127.0.0.1"), b = ipv6_is_match("fe80::85d:e82c:9446:7994", "fe80::85d:e82c:9446:7995", 120), c = parse_ipv6("fe80::85d:e82c:9446:7994"), d = ipv6_is_in_range("2001:db8::1", "2001:db8::/32")', [['0', 'true', 'fe80:0000:0000:0000:085d:e82c:9446:7994', 'true']]);

// ---------------------------------------------------------------- tabular operators
t('where/project/sort', 'Events | where EventID == 4625 | project Computer, Account | take 1', [['DC01', 'admin']], { cols: ['Computer', 'Account'] });
t('sort default desc', 'range x from 1 to 3 step 1 | sort by x', [['3'], ['2'], ['1']]);
t('sort asc + nulls', 'datatable(x:long)[2, long(null), 1] | sort by x asc', [[''], ['1'], ['2']]);
t('sort desc nulls last', 'datatable(x:long)[2, long(null), 1] | order by x desc', [['2'], ['1'], ['']]);
t('top', 'range x from 1 to 10 step 1 | top 3 by x', [['10'], ['9'], ['8']]);
t('top asc', 'range x from 1 to 10 step 1 | top 2 by x asc', [['1'], ['2']]);
t('extend sequential', 'print a = 1 | extend b = a + 1, c = b * 2', [['1', '2', '4']]);
t('extend replace in place', 'print a = 1, b = 2 | extend a = "x"', [['x', '2']], { types: ['string', 'long'] });
t('extend auto names', 'print a = 1 | extend strlen("ab"), a * 2', [['1', '2', '2']], { cols: ['a', 'Column1', 'Column2'] });
t('member auto names', 'Events | take 1 | project Props.LogonType', [['3']], { cols: ['Props_LogonType'] });
t('project-away wildcard', 'Events | take 1 | project-away P*, Ip, Timestamp', [['DC01', '4625', 'admin']]);
t('project-keep', 'Events | take 1 | project-keep *ount*', [['admin']], { cols: ['Account'] });
t('project-rename', 'Events | take 1 | project-rename Host = Computer | project Host', [['DC01']]);
t('project-reorder', 'print b = 2, a = 1, c = 3 | project-reorder c, a', [['3', '1', '2']], { cols: ['c', 'a', 'b'] });
t('distinct', 'Events | distinct Computer, Account | sort by Computer asc', [['DC01', 'admin'], ['WS02', 'bob']]);
t('distinct *', 'datatable(a:long)[1,1,2] | distinct *', [['1'], ['2']]);
t('count operator', 'Events | count', [['5']], { cols: ['Count'] });
t('take / limit', 'range x from 1 to 100 step 1 | limit 2', [['1'], ['2']]);
t('getschema', 'Users | getschema', [['Account', '0', 'System.String', 'string'], ['Dept', '1', 'System.String', 'string']]);
t('serialize + row_number', 'datatable(x:string)["a","b","c"] | serialize rn = row_number()', [['a', '1'], ['b', '2'], ['c', '3']]);
t('prev / next / row_cumsum', 'range x from 1 to 4 step 1 | serialize | extend p = prev(x), n = next(x, 1, -1), s = row_cumsum(x)', [['1', '', '2', '1'], ['2', '1', '3', '3'], ['3', '2', '4', '6'], ['4', '3', '-1', '10']]);
t('row_number restart', 'datatable(k:string, v:long)["a",1,"a",2,"b",3] | sort by k asc, v asc | extend rn = row_number(1, prev(k) != k)', [['a', '1', '1'], ['a', '2', '2'], ['b', '3', '1']]);
t('range operator', 'range d from datetime(2024-01-01) to datetime(2024-01-03) step 1d', [['2024-01-01T00:00:00Z'], ['2024-01-02T00:00:00Z'], ['2024-01-03T00:00:00Z']]);
t('print', 'print x = 1, "two"', [['1', 'two']], { cols: ['x', 'print_1'] });

// ---------------------------------------------------------------- summarize
t('summarize count by', 'Events | summarize count() by Computer | sort by Computer asc', [['DC01', '3'], ['WS02', '2']], { cols: ['Computer', 'count_'] });
t('summarize aggregates', 'range x from 1 to 10 step 1 | summarize sum(x), avg(x), min(x), max(x), dcount(x % 3), countif(x > 5), stdev(x), variance(x)', [['55', '5.5', '1', '10', '3', '5', '3.0276503540974917', '9.166666666666666']], { cols: ['sum_x', 'avg_x', 'min_x', 'max_x', 'dcount_', 'countif_', 'stdev_x', 'variance_x'] });
t('summarize by bin', 'Events | summarize c = count() by bin(Timestamp, 1d) | sort by Timestamp asc', [['2024-01-01T00:00:00Z', '4'], ['2024-01-02T00:00:00Z', '1']], { cols: ['Timestamp', 'c'] });
t('summarize expression of aggs', 'range x from 1 to 4 step 1 | summarize ratio = round(todouble(countif(x > 2)) / count(), 2), total = sum(x) * 10', [['0.5', '100']]);
t('summarize no by on empty', 'datatable(x:long)[] | summarize count(), sum(x)', [['0', '0']]);
t('summarize by only', 'Events | summarize by Account | sort by Account asc', [['admin'], ['bob']]);
t('arg_max *', 'Events | summarize arg_max(Timestamp, *) by Computer | project Computer, Timestamp, EventID | sort by Computer asc', [['DC01', '2024-01-01T10:06:00Z', '4624'], ['WS02', '2024-01-02T09:00:00Z', '4624']]);
t('arg_max columns', 'Events | summarize arg_min(Timestamp, EventID, Account) by Computer | sort by Computer asc', [['DC01', '2024-01-01T10:00:00Z', '4625', 'admin'], ['WS02', '2024-01-01T11:00:00Z', '4688', 'bob']], { cols: ['Computer', 'Timestamp', 'EventID', 'Account'] });
t('percentiles', 'range x from 1 to 100 step 1 | summarize percentile(x, 50), percentiles(x, 25, 75, 95)', [['50', '25', '75', '95']], { cols: ['percentile_x_50', 'percentile_x_25', 'percentile_x_75', 'percentile_x_95'] });
t('make_list / make_set / make_bag', 'datatable(k:string, v:long)["a",1,"a",1,"a",2] | summarize make_list(v), make_set(v), make_bag(bag_pack(k, v))', [['[1,1,2]', '[1,2]', '{"a":1}']], { cols: ['list_v', 'set_v', 'bag_'] });
t('make_set of arrays flattens', 'Events | summarize tags = make_set(Props.Tags)', [['["a","b"]']]);
t('take_any', 'Users | summarize take_any(Dept)', [['IT']], { cols: ['any_Dept'] });
t('sumif / avgif / dcountif', 'Events | summarize s = sumif(EventID, Computer == "DC01"), d = dcountif(Account, EventID == 4624)', [['13874', '2']]);
t('summarize two keys', 'Events | summarize n = count() by Computer, EventID | sort by Computer asc, EventID asc', [['DC01', '4624', '1'], ['DC01', '4625', '2'], ['WS02', '4624', '1'], ['WS02', '4688', '1']]);

// ---------------------------------------------------------------- join / lookup / union (documented semantics)
const L = 'let L = datatable(Id:int, LVal:string)[1,"a", 2,"b", 3,"c"]; let R = datatable(Id:int, RVal:string)[2,"x", 3,"y", 3,"z", 4,"w"];';
t('join inner', L + ' L | join kind=inner R on Id | sort by RVal asc', [['2', 'b', '2', 'x'], ['3', 'c', '3', 'y'], ['3', 'c', '3', 'z']], { cols: ['Id', 'LVal', 'Id1', 'RVal'] });
t('join leftouter', L + ' L | join kind=leftouter R on Id | sort by Id asc, RVal asc', [['1', 'a', '', ''], ['2', 'b', '2', 'x'], ['3', 'c', '3', 'y'], ['3', 'c', '3', 'z']]);
t('join rightouter', L + ' L | join kind=rightouter R on Id | sort by Id1 asc, RVal asc', [['2', 'b', '2', 'x'], ['3', 'c', '3', 'y'], ['3', 'c', '3', 'z'], ['', '', '4', 'w']]);
t('join fullouter count', L + ' L | join kind=fullouter R on Id | count', [['5']]);
t('join leftsemi', L + ' L | join kind=leftsemi R on Id', [['2', 'b'], ['3', 'c']]);
t('join leftanti', L + ' L | join kind=leftanti R on Id', [['1', 'a']]);
t('join rightsemi', L + ' L | join kind=rightsemi R on Id', [['2', 'x'], ['3', 'y'], ['3', 'z']]);
t('join rightanti', L + ' L | join kind=rightanti R on Id', [['4', 'w']]);
t('join innerunique dedupes left', 'let A = datatable(k:string, v:long)["a",1,"a",2]; let B = datatable(k:string, w:long)["a",10]; A | join B on k | count', [['1']]);
t('join $left/$right', 'Events | join kind=inner (Users | project User = Account, Dept) on $left.Account == $right.User | distinct Account, Dept | sort by Account asc', [['admin', 'IT'], ['bob', 'Sales']]);
t('lookup', 'Events | lookup Users on Account | distinct Account, Dept | sort by Account asc', [['admin', 'IT'], ['bob', 'Sales']]);
t('lookup columns', 'Events | take 1 | lookup kind=leftouter Users on Account | getschema | project ColumnName', [['Timestamp'], ['Computer'], ['EventID'], ['Account'], ['Ip'], ['Props'], ['Dept']]);
t('union outer with source', 'union withsource=Src (print a = 1), (print b = "x") | project Src, a, b', [['union_arg0', '1', ''], ['union_arg1', '', 'x']]);
t('union type conflict', 'union (print a = 1), (print a = "x") | getschema | project ColumnName', [['a_long'], ['a_string']]);
t('union inner', 'union kind=inner (print a = 1, b = 2), (print a = 3) ', [['1'], ['3']]);
t('pipe union', 'print a = 1 | union (print a = 2) | sort by a asc', [['1'], ['2']]);
t('union wildcard', 'union Us* | count', [['3']]);

// ---------------------------------------------------------------- mv-expand / mv-apply (docs)
t('mv-expand zip', 'datatable (a: int, b: dynamic, c: dynamic)[1, dynamic({"prop1": "a", "prop2": "b"}), dynamic([5, 4, 3])] | mv-expand b, c', [['1', '{"prop1":"a"}', '5'], ['1', '{"prop2":"b"}', '4'], ['1', '', '3']]);
t('mv-expand kind=array', 'datatable (a: int, b: dynamic)[1, dynamic({"prop1": "a1", "prop2": "b1"}), 2, dynamic({"prop1": "a2", "prop2": "b2"})] | mv-expand kind=array b | extend key = b[0], val=b[1]', [['1', '["prop1","a1"]', 'prop1', 'a1'], ['1', '["prop2","b1"]', 'prop2', 'b1'], ['2', '["prop1","a2"]', 'prop1', 'a2'], ['2', '["prop2","b2"]', 'prop2', 'b2']]);
t('mv-expand with_itemindex', 'range x from 1 to 4 step 1 | summarize x = make_list(x) | mv-expand with_itemindex=Index x', [['1', '0'], ['2', '1'], ['3', '2'], ['4', '3']]);
t('mv-expand to typeof', 'datatable (a: string, b: dynamic, c: dynamic)["Constant", dynamic([1, 2, 3, 4]), dynamic([6, 7, 8, 9])] | mv-expand b, c to typeof(int) | getschema | project ColumnName, ColumnType', [['a', 'string'], ['b', 'dynamic'], ['c', 'int']]);
t('mv-expand empty & null', 'datatable(k:long, d:dynamic)[1, dynamic([]), 2, dynamic(null), 3, dynamic([7])] | mv-expand d', [['2', ''], ['3', '7']]);
t('mv-expand named + limit', 'print arr = dynamic([1,2,3]) | mv-expand v = arr limit 2 | project v', [['1'], ['2']]);
t('mv-expand split', 'print s = "a,b,c" | mv-expand p = split(s, ",") to typeof(string) | project p', [['a'], ['b'], ['c']]);
t('mv-apply docs', 'let _data = range x from 1 to 8 step 1 | summarize l=make_list(x) by xMod2 = x % 2; _data | mv-apply element=l to typeof(long) on (top 1 by element) | sort by xMod2 asc', [['0', '[2,4,6,8]', '8'], ['1', '[1,3,5,7]', '7']]);
t('mv-apply summarize', 'print id = 1, arr = dynamic([1, 2, 3]) | mv-apply v = arr to typeof(long) on (summarize total = sum(v))', [['1', '[1,2,3]', '6']]);

// ---------------------------------------------------------------- parse / parse-where / parse-kv (docs)
t('parse simple', 'print s = "name=John age=30 city=Paris" | parse s with "name=" Name " age=" Age:long " city=" City | project Name, Age, City', [['John', '30', 'Paris']], { types: ['string', 'long', 'string'] });
t('parse with star', 'print s = "Event: NotifySliceRelease (resourceName=PipelineScheduler, totalSlices=27, sliceNumber=23)" | parse s with * "resourceName=" resourceName ", totalSlices=" totalSlices:long * "sliceNumber=" sliceNumber:long * | project resourceName, totalSlices, sliceNumber', [['PipelineScheduler', '27', '23']]);
t('parse no match -> null', 'print s = "nothing here" | parse s with "x=" X:long | project isnull(X)', [['true']]);
t('parse kind=regex greedy', 'print s = "resourceName=PipelineScheduler, totalSlices=27, sliceNumber=23" | parse kind=regex s with * "resourceName=" resourceName \',\' * | project resourceName', [['PipelineScheduler, totalSlices=27']]);
t('parse kind=regex flags=U', 'print s = "resourceName=PipelineScheduler, totalSlices=27, sliceNumber=23" | parse kind=regex flags=U s with * "resourceName=" resourceName \',\' * | project resourceName', [['PipelineScheduler']]);
t('parse kind=relaxed', 'print s = "n=abc v=12" | parse kind=relaxed s with "n=" N:long " v=" V:long | project isnull(N), V', [['true', '12']]);
t('parse-where', 'datatable(s:string)["id=1", "junk", "id=2"] | parse-where s with "id=" Id:long | project Id', [['1'], ['2']]);
t('parse-kv docs', 'print str="ThreadId:458745723, Machine:Node001, Text: The service is up, Level: Info" | parse-kv str as (Text: string, ThreadId:long, Machine: string) with (pair_delimiter=\',\', kv_delimiter=\':\') | project-away str', [['The service is up', '458745723', 'Node001']]);
t('parse-kv quote', 'print str=\'src="10.0.0.1" user="bob smith" ok=true\' | parse-kv str as (src:string, user:string, ok:bool) with (pair_delimiter=\' \', kv_delimiter=\'=\', quote=\'"\') | project-away str', [['10.0.0.1', 'bob smith', 'true']]);

// ---------------------------------------------------------------- make-series (docs)
const MS = `let data=datatable(timestamp:datetime, metric: real)[
  datetime(2016-12-31T06:00), 50, datetime(2017-01-01), 4, datetime(2017-01-02), 3, datetime(2017-01-03), 4,
  datetime(2017-01-03T03:00), 6, datetime(2017-01-05), 8, datetime(2017-01-05T13:40), 13, datetime(2017-01-06), 4,
  datetime(2017-01-07), 3, datetime(2017-01-08), 8, datetime(2017-01-08T21:00), 8, datetime(2017-01-09), 2,
  datetime(2017-01-09T12:00), 11, datetime(2017-01-10T05:00), 5,
]; let interval = 1d; let stime = datetime(2017-01-01); let etime = datetime(2017-01-10);`;
t('make-series docs', MS + ' data | make-series avg(metric) on timestamp from stime to etime step interval', [['[4,3,5,0,10.5,4,3,8,6.5]', '["2017-01-01T00:00:00Z","2017-01-02T00:00:00Z","2017-01-03T00:00:00Z","2017-01-04T00:00:00Z","2017-01-05T00:00:00Z","2017-01-06T00:00:00Z","2017-01-07T00:00:00Z","2017-01-08T00:00:00Z","2017-01-09T00:00:00Z"]']], { cols: ['avg_metric', 'timestamp'] });
t('make-series default', MS + ' data | make-series c = count() default = -1 on timestamp from stime to etime step 1d | project c', [['[1,1,2,-1,2,1,1,2,2]']]);
t('make-series nonempty', MS + ' data | take 0 | make-series kind=nonempty avg(metric) default=1.0 on timestamp from stime to etime step interval | project avg_metric', [['[1,1,1,1,1,1,1,1,1]']]);
t('make-series by + series_stats', 'datatable(t:datetime, k:string, v:long)[datetime(2024-01-01), "a", 1, datetime(2024-01-02), "a", 3, datetime(2024-01-01), "b", 5] | make-series s = sum(v) on t from datetime(2024-01-01) to datetime(2024-01-03) step 1d by k | extend series_stats(s) | project k, s, series_stats_s_max, series_stats_s_avg | sort by k asc', [['a', '[1,3]', '3', '2'], ['b', '[5,0]', '5', '2.5']]);
t('series_fit_line', 'print y = dynamic([1, 2, 3, 4]) | extend (rsq, slope) = series_fit_line(y) | project rsq, slope', [['1', '1']]);
t('series_fill', 'print a = series_fill_forward(dynamic([null, 1, null, 3])), b = series_fill_backward(dynamic([null, 1, null, 3])), c = series_fill_linear(dynamic([1, null, 3])), d = series_fill_const(dynamic([1, null]), 0)', [['[null,1,1,3]', '[1,1,3,3]', '[1,2,3]', '[1,0]']]);
t('series arithmetic', 'print a = series_add(dynamic([1,2]), dynamic([10,20])), b = series_multiply(dynamic([1,2]), 2), c = series_greater(dynamic([1,5]), 3)', [['[11,22]', '[2,4]', '[false,true]']]);

// ---------------------------------------------------------------- let, functions, toscalar, materialize
t('let function scalar', 'let f = (x:long) { x * 2 }; print f(5)', [['10']]);
t('let function default arg', 'let f = (x:long, y:long = 10) { x + y }; print a = f(1), b = f(1, 2)', [['11', '3']]);
t('let function on columns', 'let isAdmin = (acct:string) { acct =~ "ADMIN" }; Events | where isAdmin(Account) | count', [['3']]);
t('let function with inner let', 'let f = (x:long) { let y = x * 3; y + 1 }; print f(2)', [['7']]);
t('tabular function', 'let T = (n:long) { range x from 1 to n step 1 }; T(3) | count', [['3']]);
t('tabular param function', 'let topN = (t:(*), n:long) { t | take n }; Events | invoke topN(2) | count', [['2']]);
t('let tabular', 'let fails = Events | where EventID == 4625; fails | summarize count()', [['2']]);
t('toscalar', 'let m = toscalar(range x from 1 to 10 step 1 | summarize max(x)); print m', [['10']]);
t('in tabular subquery', 'Events | where Account in ((Users | where Dept == "IT" | project Account)) | distinct Account', [['admin']]);
t('in subquery no extra parens', 'Events | where Account in (Users | where Dept == "Sales" | project Account) | distinct Account', [['bob']]);
t('materialize', 'let m = materialize(Events | summarize c = count() by Computer); m | join (m | extend d = c * 2) on Computer | project Computer, c, d | sort by Computer asc', [['DC01', '3', '6'], ['WS02', '2', '4']]);
t('as operator', 'Events | where EventID == 4625 | as F | join kind=leftsemi (F) on Account | count', [['2']]);
t('column_ifexists', 'Users | extend x = column_ifexists("Nope", "default"), y = column_ifexists("Dept", "") | take 1 | project x, y', [['default', 'IT']]);
t('multiple results', 'print a = 1; print b = 2', [['2']], { table: 1 });
t('view function', 'let v = view () { Users | where Dept == "HR" }; v | project Account', [['carol']]);

// ---------------------------------------------------------------- search / evaluate / misc ops
t('search term', 'search in (Users) "sales" | project Account', [['bob']]);
t('search column', 'Users | search Dept:"HR" | project Account', [['carol']]);
t('search wildcard', 'Users | search "car*" | project Account', [['carol']]);
t('search all tables', 'search "carol" | project $table', [['Users']]);
t('bag_unpack', 'datatable(d:dynamic)[dynamic({"Name":"John","Age":20}), dynamic({"Name":"Dave","Age":40})] | evaluate bag_unpack(d)', [['John', '20'], ['Dave', '40']], { cols: ['Name', 'Age'], types: ['string', 'long'] });
t('bag_unpack prefix', 'datatable(id:long, d:dynamic)[1, dynamic({"a":"x"})] | evaluate bag_unpack(d, "p_")', [['1', 'x']], { cols: ['id', 'p_a'] });
t('pivot', 'Events | project Computer, EventID | evaluate pivot(EventID, count(), Computer) | sort by Computer asc', [['DC01', '2', '1', '0'], ['WS02', '0', '1', '1']], { cols: ['Computer', '4625', '4624', '4688'] });
t('narrow', 'print a = 1, b = "x" | evaluate narrow()', [['0', 'a', '1'], ['0', 'b', 'x']]);
t('ipv4_lookup', 'let ranges = datatable(net:string, label:string)["10.0.0.0/8", "corp", "192.168.0.0/16", "home"]; Events | distinct Ip | evaluate ipv4_lookup(ranges, Ip, net) | project Ip, label | sort by Ip asc', [['10.0.0.5', 'corp'], ['192.168.1.20', 'home']]);
t('top-nested', 'Events | top-nested 1 of Computer by count(), top-nested 1 of Account by count()', [['DC01', '3', 'admin', '3']], { cols: ['Computer', 'aggregated_Computer', 'Account', 'aggregated_Account'] });
t('top-nested others', 'Events | top-nested 1 of Computer with others = "Other" by count()', [['DC01', '3'], ['Other', '2']]);
t('top-hitters', 'Events | top-hitters 1 of Computer', [['DC01', '3']]);
t('sample-distinct size', 'Events | sample-distinct 5 of Computer | count', [['2']]);
t('sample size', 'Events | sample 2 | count', [['2']]);
t('facet', 'Events | facet by Computer', [['DC01', '3'], ['WS02', '2']]);
t('fork', 'Events | fork (count) (take 1 | project Account)', [['admin']], { table: 1 });
t('partition', 'Events | partition by Computer (top 1 by Timestamp) | project Computer, EventID | sort by Computer asc', [['DC01', '4624'], ['WS02', '4624']]);
t('render attaches', 'range x from 1 to 3 step 1 | render columnchart with (title="t")', [['1'], ['2'], ['3']]);
t('scan cumulative sum (docs)', 'range x from 1 to 5 step 1 | scan declare (cumulative_x:long=0) with (step s1: true => cumulative_x = x + s1.cumulative_x;)', [['1', '1'], ['2', '3'], ['3', '6'], ['4', '10'], ['5', '15']]);
t('scan sessions (docs)', `let Events = datatable (Ts: timespan, Event: string) [0m, "A", 1m, "A", 2m, "B", 3m, "D", 32m, "B", 36m, "C", 38m, "D", 41m, "E", 75m, "A"];
 Events | sort by Ts asc | scan with_match_id=session_id declare (sessionStart: timespan) with (
   step inSession: true => sessionStart = iff(isnull(inSession.sessionStart), Ts, inSession.sessionStart);
   step endSession output=none: Ts - inSession.sessionStart > 30m; )`,
  [['00:00:00', 'A', '00:00:00', '0'], ['00:01:00', 'A', '00:00:00', '0'], ['00:02:00', 'B', '00:00:00', '0'], ['00:03:00', 'D', '00:00:00', '0'], ['00:32:00', 'B', '00:32:00', '1'], ['00:36:00', 'C', '00:32:00', '1'], ['00:38:00', 'D', '00:32:00', '1'], ['00:41:00', 'E', '00:32:00', '1'], ['01:15:00', 'A', '01:15:00', '2']]);
t('scan fail-then-success', `datatable(ts:datetime, user:string, ev:string)[
 datetime(2024-01-01 10:00), "a", "fail", datetime(2024-01-01 10:01), "a", "fail", datetime(2024-01-01 10:02), "a", "success"]
 | sort by ts asc | scan with_match_id=m declare (fails:long = 0) with (step s1: ev == "fail" => fails = s1.fails + 1; step s2: ev == "success" and s1.fails >= 2; ) | project user, ev, fails, m`, [['a', 'fail', '1', '0'], ['a', 'fail', '2', '0'], ['a', 'success', '2', '0']]);

// ---------------------------------------------------------------- semantics edge cases
t('null comparisons in where', 'datatable(x:long)[1, long(null)] | where x != 1 | count', [['0']]);
t('string never null', 'print s = "" | extend a = isempty(s), b = isnotempty(s), c = strlen(s)', [['', 'true', 'false', '0']]);
t('and/or 3-valued', 'print a = true or bool(null), b = false and bool(null), c = isnull(true and bool(null))', [['true', 'false', 'true']]);
t('datetime string compare (lenient)', 'Events | where Timestamp > "2024-01-02" | count', [['1']]);
t('dynamic arithmetic', 'Events | where isnotnull(Props.LogonType) | summarize s = sum(toint(Props.LogonType))', [['18']]);
t('member on dynamic string json', 'print s = \'{"a":{"b":7}}\' | extend v = toint(parse_json(s).a.b)', [['{"a":{"b":7}}', '7']]);
t('auto-name collision', 'print a = 1 | extend a1 = 2, Column1 = 3 | extend strlen("x")', [['1', '2', '3', '1']], { cols: ['a', 'a1', 'Column1', 'Column2'] });
t('case-insensitive op hint', 'print 1 | extend x = 1', [['1', '1']]);
t('where on bool column', 'print b = true | where b', [['true']]);

// ---------------------------------------------------------------- errors
terr('unknown table', 'Nope | take 1', /Failed to resolve table or column expression named "Nope"/);
terr('sort without by explains the fix', 'range x from 1 to 3 step 1 | summarize count() by x\n| sort count_ desc', /"sort" needs the keyword "by".*Write: sort by count_ desc/);
terr('order without by explains the fix', 'range x from 1 to 3 step 1 | order x asc', /Write: order by x asc/);
terr('top without by explains the fix', 'range x from 1 to 3 step 1 | top 2 x desc', /Write: top 2 by x desc/);
terr('unknown column suggestion', 'Events | where Computr == "x"', /did you mean "Computer"/);
terr('case-sensitive operator hint', 'Events | Where EventID == 1', /did you mean "where"/);
terr('unknown function', 'print foo(1)', /Unknown function "foo"/);
terr('string plus', 'print "a" + "b"', /strcat/);
terr('agg outside summarize', 'Events | extend c = count()', /can only be used in summarize/);
terr('externaldata asks for the file', 'externaldata(x:string)["https://example.com/a.csv"]', /externaldata needs the file "a.csv"/);
terr('unterminated string', 'print "abc', /Unterminated string/);
terr('bad datetime literal', 'print datetime(2024-13-45)', /Invalid datetime literal/);
terr('scalar statement', '1 + 1', /print/);

// ---------------------------------------------------------------- externaldata (resolved to local files, never downloaded)
{
  const ext = new Map();
  const attach = (url, text) => { const k = K.externalKeys(url); const e = { name: k.name, text }; ext.set(k.url, e); ext.set(k.noQuery, e); ext.set('name:' + k.name, e); };
  attach('https://raw.githubusercontent.com/org/repo/main/ips.txt', '1.2.3.4\n5.6.7.8\n\n9.9.9.9\n');
  attach('https://acct.blob.core.windows.net/c/iocs.csv?sv=2020&sig=SECRET', 'ip,score,first\n1.2.3.4,90,2024-01-01\n10.0.0.1,20,2024-02-01\n');
  attach('https://x/events.json', '[{"user":"a","n":1,"tags":["x"]},{"user":"b","n":2}]');
  const xdb = { db: new Map(), ext };
  const tx = (name, q, rows, opts) => { const r = K.run(q, xdb.db, { now: NOW, external: ext }); const tb = r.tables[0]; const got = fmt(tb); if (JSON.stringify(got) === JSON.stringify(rows) && (!opts || !opts.types || JSON.stringify(tb.columns.map(c => c.type)) === JSON.stringify(opts.types))) pass++; else { fail++; failures.push({ name, q, expected: rows, got, cols: tb.columns.map(c => c.name + ':' + c.type) }); } };
  const safe = (name, fn) => { try { fn(); } catch (e) { fail++; failures.push({ name, q: '', error: e.message }); } };
  safe('externaldata txt', () => tx('externaldata txt', 'externaldata(IP:string)[@"https://raw.githubusercontent.com/org/repo/main/ips.txt"] with (format="txt")', [['1.2.3.4'], ['5.6.7.8'], ['9.9.9.9']]));
  safe('externaldata csv + SAS + ignoreFirstRecord', () => tx('externaldata csv + SAS + ignoreFirstRecord', 'externaldata(ip:string, score:long, first:datetime)[h@"https://acct.blob.core.windows.net/c/iocs.csv?sv=2020&sig=SECRET"] with (format="csv", ignoreFirstRecord=true) | where score > 50', [['1.2.3.4', '90', '2024-01-01T00:00:00Z']], { types: ['string', 'long', 'datetime'] }));
  safe('externaldata matched by file name', () => tx('externaldata matched by file name', 'let iocs = externaldata(ip:string)["https://mirror.example/feeds/IOCS.csv"] with (ignoreFirstRecord=true); iocs | count', [['2']]));
  safe('externaldata json by column name', () => tx('externaldata json by column name', 'externaldata(user:string, n:long, tags:dynamic)["https://x/events.json"] with (format="multijson")', [['a', '1', '["x"]'], ['b', '2', '']]));
  safe('externaldata data: url', () => tx('externaldata data: url', 'externaldata(a:long, b:string)["data:text/csv,1,x%0A2,y"]', [['1', 'x'], ['2', 'y']]));
  safe('externaldata ingestionMapping', () => tx('externaldata ingestionMapping', 'externaldata(who:string)["https://x/events.json"] with (format="json", ingestionMapping=\'[{"Column":"who","Properties":{"Path":"$.user"}}]\')', [['a'], ['b']]));
  safe('externaldata join (threat intel)', () => tx('externaldata join (threat intel)', 'let bad = externaldata(ip:string)[@"https://raw.githubusercontent.com/org/repo/main/ips.txt"] with (format="txt"); datatable(src:string)["1.2.3.4", "8.8.8.8"] | where src in (bad)', [['1.2.3.4']]));
}

// ---------------------------------------------------------------- loaders
const loadT = (text, name) => K.parseLogText(text, name).tables[0];
{
  const csvDb = new Map();
  csvDb.set('Csv', loadT('TimeGenerated [UTC],User,Count,Detail\n"11/26/2026, 10:15:30.123 AM",alice,5,"{""k"":1}"\n"11/26/2026, 11:00:00.000 PM","bob, jr",7,"{""k"":2}"\n', 'export.csv'));
  t('csv load + types', 'Csv | project TimeGenerated, User, Count, k = toint(Detail.k)', [['2026-11-26T10:15:30.1230000Z', 'alice', '5', '1'], ['2026-11-26T23:00:00Z', 'bob, jr', '7', '2']], { db: csvDb, types: ['datetime', 'string', 'long', 'int'] });
  csvDb.set('J', loadT('{"Records":[{"eventTime":"2024-05-01T10:00:00Z","eventName":"ConsoleLogin","userIdentity":{"type":"IAMUser","userName":"bob"}}]}', 'ct.json'));
  t('cloudtrail json', 'J | project eventName, tostring(userIdentity.userName)', [['ConsoleLogin', 'bob']], { db: csvDb });
  csvDb.set('S', loadT('Nov 26 10:00:01 host sshd[99]: Failed password for root from 10.0.0.1 port 22 ssh2\nNov 26 10:00:05 host sshd[99]: Accepted password for bob from 10.0.0.2 port 22 ssh2\n', 'auth.log'));
  t('syslog + parse', 'S | where SyslogMessage startswith "Failed" | parse SyslogMessage with * "from " SrcIp " port " Port:long * | project HostName, ProcessName, SrcIp, Port', [['host', 'sshd', '10.0.0.1', '22']], { db: csvDb });
  csvDb.set('N', loadT('{"a":1,"tags":["x"]}\n{"a":2,"tags":["y","z"]}\n', 'x.ndjson'));
  t('ndjson mv-expand', 'N | mv-expand tags | summarize count()', [['3']], { db: csvDb });
}

// ---------------------------------------------------------------- report
for (const f of failures) {
  console.log('\n✗ ' + f.name + '\n  query: ' + f.q.replace(/\s+/g, ' ').slice(0, 300));
  if (f.error) console.log('  error: ' + f.error + (f.stack ? '\n  at ' + f.stack : ''));
  else { console.log('  want:  ' + JSON.stringify(f.expected)); console.log('  got:   ' + JSON.stringify(f.got)); console.log('  cols:  ' + f.cols.join(', ') + (f.wantCols ? '  (want ' + f.wantCols.join(', ') + ')' : '') + (f.wantTypes ? '  (want types ' + f.wantTypes.join(', ') + ')' : '')); }
}
console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
