/* Loader tests: format detection, parsing and column typing. Run: node tests/loaders.test.js */
const K = require('./load.js');
let pass = 0, fail = 0;
function check(name, text, file, expect) {
  try {
    const r = K.parseLogText(text, file);
    const t = r.tables[0];
    const cols = t.columns.map(c => c.name + ':' + c.type);
    const errs = [];
    if (expect.format && r.format !== expect.format) errs.push('format ' + r.format + ' != ' + expect.format);
    if (expect.rows !== undefined && t.rows.length !== expect.rows) errs.push('rows ' + t.rows.length + ' != ' + expect.rows);
    for (const c of expect.cols || []) if (!cols.includes(c)) errs.push('missing column ' + c + ' (have ' + cols.join(', ') + ')');
    if (expect.cell) for (const [row, col, val] of expect.cell) {
      const ci = t.columns.findIndex(c => c.name === col);
      const got = ci < 0 ? '(no column)' : K.toStr(t.rows[row][ci], t.columns[ci].type);
      if (got !== val) errs.push(col + '[' + row + '] = ' + JSON.stringify(got) + ' != ' + JSON.stringify(val));
    }
    if (errs.length) { fail++; console.log('✗ ' + name + '\n   ' + errs.join('\n   ')); } else pass++;
  } catch (e) { fail++; console.log('✗ ' + name + ': ' + e.message); }
}

check('JSON array', '[{"a":1,"b":"2024-01-01T00:00:00Z","c":{"x":1}},{"a":2.5,"d":true}]', 'x.json',
  { format: 'json', rows: 2, cols: ['a:real', 'b:datetime', 'c:dynamic', 'd:bool'], cell: [[0, 'c', '{"x":1}']] });
check('JSON wrapper (CloudTrail Records)', '{"Records":[{"eventTime":"2024-05-01T10:00:00Z","eventName":"ConsoleLogin"}]}', 'ct.json',
  { format: 'json', rows: 1, cols: ['eventTime:datetime', 'eventName:string'] });
check('JSON wrapper (Azure records)', '{"records":[{"time":"2024-05-01T10:00:00Z","category":"AuditEvent","properties":{"a":1}}]}', 'azure.json',
  { rows: 1, cols: ['time:datetime', 'category:string', 'properties:dynamic'] });
check('Elasticsearch hits', '{"hits":{"total":1,"hits":[{"_index":"logs","_id":"1","_source":{"msg":"hi","n":3}}]}}', 'es.json',
  { rows: 1, cols: ['_id:string', '_index:string', 'msg:string', 'n:long'] });
check('JSON lines', '{"a":1}\n{"a":2,"b":"x"}\n\n', 'y.log', { format: 'ndjson', rows: 2, cols: ['a:long', 'b:string'] });
check('JSON lines with bad line', '{"a":1}\nnot json\n{"a":3}\n', 'z.jsonl', { format: 'ndjson', rows: 3, cols: ['a:long', 'RawData:string'] });
check('concatenated JSON objects', '{"a":1}{"a":2}', 'c.json', { rows: 2, cols: ['a:long'] });
check('CSV (Azure portal export)', 'TimeGenerated [UTC],Account,Count,Props\n"11/26/2026, 10:15:30.123 AM",alice,5,"{""k"":1}"\n"11/26/2026, 11:00:00.000 PM","bob, jr",7,"{""k"":2}"\n', 'export.csv',
  { format: 'csv', rows: 2, cols: ['TimeGenerated:datetime', 'Account:string', 'Count:long', 'Props:dynamic'], cell: [[1, 'TimeGenerated', '2026-11-26T23:00:00Z'], [1, 'Account', 'bob, jr']] });
check('CSV with quoted newline and BOM', '\uFEFFa,b\n"line1\nline2",2\n', 'q.csv', { rows: 1, cols: ['a:string', 'b:long'], cell: [[0, 'a', 'line1\nline2']] });
check('CSV keeps ids with leading zeros as string', 'zip,n\n00501,1\n02134,2\n', 'z.csv', { cols: ['zip:string', 'n:long'] });
check('TSV', 'a\tb\n1\tx\n2\ty\n', 'data.tsv', { format: 'csv', rows: 2, cols: ['a:long', 'b:string'] });
check('Excel sep= line', 'sep=;\na;b\n1;2\n', 'e.csv', { rows: 1, cols: ['a:long', 'b:long'] });
check('syslog RFC 3164', "<34>Oct 11 22:14:15 mymachine su[123]: 'su root' failed\nNov 26 10:00:01 host sshd[99]: Failed password for root\n", 'auth.log',
  { format: 'syslog', rows: 2, cols: ['TimeGenerated:datetime', 'HostName:string', 'Facility:string', 'SeverityLevel:string', 'ProcessName:string', 'ProcessID:long', 'SyslogMessage:string'], cell: [[0, 'Facility', 'auth'], [0, 'SeverityLevel', 'crit'], [1, 'ProcessName', 'sshd']] });
check('syslog RFC 5424', '<165>1 2003-10-11T22:14:15.003Z mymachine.example.com evntslog - ID47 [exampleSDID@32473 iut="3"] An application event\n<165>1 2003-10-11T22:14:16Z h app 12 ID48 - Another\n', 'r.log',
  { format: 'syslog', rows: 2, cell: [[0, 'TimeGenerated', '2003-10-11T22:14:15.0030000Z'], [0, 'Facility', 'local4'], [0, 'StructuredData', '[exampleSDID@32473 iut="3"]'], [1, 'ProcessID', '12']] });
check('Apache combined', '127.0.0.1 - frank [10/Oct/2000:13:55:36 -0700] "GET /apache_pb.gif HTTP/1.0" 200 2326 "http://www.example.com/start.html" "Mozilla/4.08"\n10.0.0.2 - - [10/Oct/2000:13:55:37 -0700] "POST /login HTTP/1.1" 401 12 "-" "curl/8.0"\n', 'access.log',
  { format: 'apache', rows: 2, cols: ['TimeGenerated:datetime', 'ClientIP:string', 'Status:long', 'Bytes:long', 'UserAgent:string'], cell: [[0, 'TimeGenerated', '2000-10-10T20:55:36Z'], [1, 'Method', 'POST']] });
check('CEF', 'Sep 19 08:26:10 host CEF:0|Security|threatmanager|1.0|100|worm successfully stopped|10|src=10.0.0.1 dst=2.1.2.2 spt=1232 msg=Hello world act=blocked foo=bar\n', 'cef.log',
  { format: 'cef', rows: 1, cols: ['DeviceVendor:string', 'DeviceVersion:string', 'SourceIP:string', 'SourcePort:long', 'Message:string', 'AdditionalExtensions:string'], cell: [[0, 'Message', 'Hello world'], [0, 'DeviceVersion', '1.0'], [0, 'AdditionalExtensions', 'foo=bar']] });
check('LEEF', 'LEEF:1.0|Microsoft|MSExchange|4.0 SP1|15345|src=192.0.2.0\tdst=172.50.123.1\tsev=5\n', 'leef.log',
  { format: 'leef', rows: 1, cell: [[0, 'DeviceVendor', 'Microsoft'], [0, 'src', '192.0.2.0'], [0, 'sev', '5']] });
check('IIS / W3C', '#Software: Microsoft Internet Information Services 10.0\n#Version: 1.0\n#Fields: date time s-ip cs-method cs-uri-stem sc-status\n2024-01-01 00:00:01 10.0.0.1 GET /index.html 200\n2024-01-01 00:00:02 10.0.0.1 POST /login -\n', 'u_ex.log',
  { format: 'w3c', rows: 2, cols: ['TimeGenerated:datetime', 'cs_method:string', 'sc_status:long'], cell: [[1, 'TimeGenerated', '2024-01-01T00:00:02Z']] });
check('Zeek TSV', '#separator \\x09\n#set_separator\t,\n#empty_field\t(empty)\n#unset_field\t-\n#path\tconn\n#fields\tts\tuid\tid.orig_h\tid.orig_p\tduration\tproto\n#types\ttime\tstring\taddr\tport\tinterval\tenum\n1300475167.096535\tC1\t141.142.220.202\t5353\t-\tudp\n1300475168.5\tC2\t10.0.0.1\t80\t1.5\ttcp\n', 'conn.log',
  { format: 'zeek', rows: 2, cols: ['ts:datetime', 'id_orig_p:long', 'duration:timespan'], cell: [[0, 'ts', '2011-03-18T19:06:07.0965350Z'], [1, 'duration', '00:00:01.5000000']] });
check('key=value', 'time=2024-01-01T00:00:00Z level=info msg="user login" user=alice\ntime=2024-01-01T00:00:05Z level=error msg="bad" user=bob\n', 'app.log',
  { format: 'kv', rows: 2, cols: ['time:datetime', 'level:string', 'msg:string'], cell: [[0, 'msg', 'user login']] });
check('plain text with timestamps', '2024-01-01 10:00:00,123 INFO Starting\n2024-01-01 10:00:01,456 ERROR Broke\n  at line 5\n', 'server.log',
  { format: 'text', rows: 3, cols: ['TimeGenerated:datetime', 'RawData:string'], cell: [[2, 'TimeGenerated', '2024-01-01T10:00:01.4560000Z']] });
check('plain text', 'just some\nplain text\n', 'notes.txt', { format: 'text', rows: 2, cols: ['RawData:string'] });
check('Event Viewer XML', '<Events><Event xmlns="http://schemas.microsoft.com/win/2004/08/events/event"><System><Provider Name="Microsoft-Windows-Security-Auditing"/><EventID>4625</EventID><TimeCreated SystemTime="2024-01-01T10:00:00.1234560Z"/><EventRecordID>12</EventRecordID><Channel>Security</Channel><Computer>DC01</Computer></System><EventData><Data Name="TargetUserName">admin</Data><Data Name="IpAddress">10.1.1.1</Data></EventData></Event></Events>', 'sec.xml',
  { format: 'xml-events', rows: 1, cols: ['TimeCreated:datetime', 'EventID:long', 'EventData:dynamic'], cell: [[0, 'EventData', '{"TargetUserName":"admin","IpAddress":"10.1.1.1"}'], [0, 'TimeCreated', '2024-01-01T10:00:00.1234560Z']] });

check('query-friendly column names', 'Level,Date and Time,Source,Event ID,Task Category\nInformation,11/26/2026 10:00:01 AM,Security,4624,Logon\n', 'eventviewer.csv',
  { rows: 1, cols: ['Level:string', 'Date_and_Time:datetime', 'Event_ID:long', 'Task_Category:string'] });
check('JSON keys made query-friendly', '[{"@timestamp":"2024-01-01T00:00:00Z","source.ip":"10.0.0.1","user name":"bob"}]', 'elk.json',
  { cols: ['timestamp:datetime', 'source_ip:string', 'user_name:string'] });
check('CSV with spaces after delimiters', '"Time", "User", "Action"\n"2026-11-26T10:00:00Z", "alice", "login, ok"\n', 'spaced.csv',
  { rows: 1, cols: ['Time:datetime', 'User:string', 'Action:string'], cell: [[0, 'User', 'alice'], [0, 'Action', 'login, ok']] });
check('bracketed header names', '["Computer"],["Event ID"]\nDC01,4624\n', 'b.csv', { cols: ['Computer:string', 'Event_ID:long'] });
{
  const t = K.parseLogText('Level,Date and Time\nInfo,2024-01-01\n', 'keep.csv', { keepNames: true }).tables[0];
  const ok = t.columns.map(c => c.name).join('|') === 'Level|Date and Time';
  if (ok) pass++; else { fail++; console.log('✗ keepNames setting: ' + t.columns.map(c => c.name).join('|')); }
}

console.log('\n' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);
