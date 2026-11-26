/* KQL Local — example queries (they run against the built-in sample data) */
(function (K) {
  'use strict';
  K.EXAMPLES = [
    { group: 'Hunting', title: 'Password spray: one IP, many accounts', query:
`SigninLogs
| where ResultType == "50126"
| summarize FailedUsers = dcount(UserPrincipalName), Attempts = count(),
            Users = make_set(UserPrincipalName, 10), First = min(TimeGenerated), Last = max(TimeGenerated)
    by IPAddress
| where FailedUsers >= 10
| join kind=leftouter (
    SigninLogs | where ResultType == "0" | summarize Successes = make_set(UserPrincipalName) by IPAddress
  ) on IPAddress
| project IPAddress, FailedUsers, Attempts, Successes, First, Last` },
    { group: 'Hunting', title: 'Brute force followed by a successful logon', query:
`let threshold = 20;
let failures = SecurityEvent
    | where EventID == 4625
    | summarize Failures = count(), FirstFail = min(TimeGenerated), LastFail = max(TimeGenerated)
        by TargetUserName, IpAddress, Computer
    | where Failures >= threshold;
failures
| join kind=inner (
    SecurityEvent | where EventID == 4624 | project SuccessTime = TimeGenerated, TargetUserName, IpAddress, Computer
  ) on TargetUserName, IpAddress, Computer
| where SuccessTime between (LastFail .. 10m)
| project Computer, TargetUserName, IpAddress, Failures, LastFail, SuccessTime` },
    { group: 'Hunting', title: 'Decode encoded PowerShell', query:
`DeviceProcessEvents
| where FileName =~ "powershell.exe" and ProcessCommandLine has "-enc"
| extend Encoded = extract(@"-enc(?:odedcommand)?\\s+([A-Za-z0-9+/=]+)", 1, ProcessCommandLine)
| extend Decoded = replace_string(base64_decode_tostring(Encoded), "\\u0000", "")
| extend Urls = extract_all(@"(https?://[^\\s'""]+)", Decoded)
| project Timestamp, DeviceName, AccountName, InitiatingProcessFileName, Decoded, Urls` },
    { group: 'Hunting', title: 'Living-off-the-land binaries (LOLBins)', query:
`let lolbins = dynamic(["certutil.exe", "rundll32.exe", "regsvr32.exe", "mshta.exe", "bitsadmin.exe", "schtasks.exe"]);
DeviceProcessEvents
| where FileName in~ (lolbins)
| extend Suspicious = case(
    ProcessCommandLine has_any ("urlcache", "http://", "https://"), "download",
    ProcessCommandLine has "MiniDump", "credential dump",
    ProcessCommandLine has "/create", "persistence",
    "review")
| project Timestamp, DeviceName, AccountName, FileName, Suspicious, ProcessCommandLine
| sort by Timestamp asc` },
    { group: 'Hunting', title: 'Impossible travel between sign-ins', query:
`SigninLogs
| where ResultType == "0"
| extend Lat = toreal(LocationDetails.geoCoordinates.latitude), Lon = toreal(LocationDetails.geoCoordinates.longitude)
| sort by UserPrincipalName asc, TimeGenerated asc
| extend PrevTime = prev(TimeGenerated), PrevLat = prev(Lat), PrevLon = prev(Lon),
         PrevCountry = prev(Location), SameUser = prev(UserPrincipalName) == UserPrincipalName
| where SameUser and Location != PrevCountry
| extend Km = 6371 * 2 * asin(sqrt(pow(sin(radians(Lat - PrevLat) / 2), 2)
           + cos(radians(PrevLat)) * cos(radians(Lat)) * pow(sin(radians(Lon - PrevLon) / 2), 2)))
| extend Hours = (TimeGenerated - PrevTime) / 1h
| extend SpeedKmh = round(Km / max_of(Hours, 0.01), 0)
| where SpeedKmh > 900
| project UserPrincipalName, PrevCountry, Location, PrevTime, TimeGenerated, Km = round(Km, 0), SpeedKmh` },
    { group: 'Hunting', title: 'Beaconing: regular outbound intervals', query:
`CommonSecurityLog
| where DeviceAction == "allow" and not(ipv4_is_private(DestinationIP))
| sort by SourceIP asc, DestinationIP asc, TimeGenerated asc
| extend Gap = (TimeGenerated - prev(TimeGenerated)) / 1s
| where prev(SourceIP) == SourceIP and prev(DestinationIP) == DestinationIP
| summarize Connections = count(), AvgGapSec = avg(Gap), StdevGap = stdev(Gap) by SourceIP, DestinationIP, DestinationPort
| where Connections > 50 and StdevGap < AvgGapSec * 0.2
| extend Jitter = round(StdevGap / AvgGapSec, 3)` },
    { group: 'Hunting', title: 'SSH brute force from syslog', query:
`Syslog
| where ProcessName == "sshd"
| parse-where kind=regex SyslogMessage with @"(Failed|Accepted) password for (invalid user )?" User " from " SrcIp " port " Port:long " ssh2"
| extend Outcome = iff(SyslogMessage startswith "Accepted", "success", "failure")
| summarize Failures = countif(Outcome == "failure"), Successes = countif(Outcome == "success"),
            Users = make_set(User) by Computer, SrcIp
| where Failures > 10` },
    { group: 'Hunting', title: 'New admin + service + log clear (sequence with scan)', query:
`SecurityEvent
| where EventID in (4720, 4732, 4697, 1102)
| sort by Computer asc, TimeGenerated asc
| scan with_match_id=Chain declare (Created: string) with (
    step created: EventID == 4720 => Created = TargetUserName;
    step elevated: EventID == 4732 and MemberName has created.Created;
    step service: EventID == 4697;
    step cleared: EventID == 1102;
  )
| project TimeGenerated, Computer, EventID, Activity, Created, Chain` },
    { group: 'Analysis', title: 'Sign-in failures over time', query:
`SigninLogs
| where TimeGenerated > ago(7d)
| summarize Failures = countif(ResultType != "0"), Successes = countif(ResultType == "0") by bin(TimeGenerated, 1h)
| render timechart with (title = "Sign-ins per hour")` },
    { group: 'Analysis', title: 'Top apps by sign-ins (column chart)', query:
`SigninLogs
| summarize SignIns = count() by AppDisplayName
| top 7 by SignIns
| render columnchart with (title = "Sign-ins by application")` },
    { group: 'Analysis', title: 'Anomalies with make-series', query:
`CommonSecurityLog
| make-series Bytes = sum(SentBytes) default = 0 on TimeGenerated from ago(2d) to now() step 30m
| extend (Flags, Score, Baseline) = series_decompose_anomalies(Bytes, 2.5)
| render anomalychart with (anomalycolumns = Flags, ycolumns = Bytes, title = "Outbound bytes, anomalies marked")` },
    { group: 'Analysis', title: 'Event mix per host (pivot)', query:
`SecurityEvent
| where EventID in (4624, 4625, 4688)
| extend Host = tostring(split(Computer, ".")[0])
| evaluate pivot(EventID, count(), Host)
| sort by Host asc` },
    { group: 'Analysis', title: 'Device details from dynamic columns', query:
`SigninLogs
| extend OS = tostring(DeviceDetail.operatingSystem), Compliant = tobool(DeviceDetail.isCompliant)
| summarize SignIns = count(), NonCompliant = countif(not(Compliant)) by OS
| extend PctNonCompliant = round(100.0 * NonCompliant / SignIns, 1)
| sort by SignIns desc
| render piechart` },
    { group: 'Language tour', title: 'datatable, let functions, mv-expand', query:
`let Tag = (s: string) { strcat("[", toupper(s), "]") };
datatable(Host: string, Ports: dynamic)
[
    "web-01", dynamic([80, 443]),
    "db-01",  dynamic([5432]),
]
| mv-expand Port = Ports to typeof(long)
| extend Label = Tag(Host), Service = case(Port == 443, "https", Port == 80, "http", "postgres")
| project-away Ports` },
    { group: 'Language tour', title: 'StormEvents classic (synthetic data)', query:
`StormEvents
| where StartTime between (datetime(2007-01-01) .. datetime(2007-12-31))
| summarize Events = count(), Injuries = sum(InjuriesDirect), Damage = sum(DamageProperty) by State
| top 10 by Events
| render barchart` },
    { group: 'Language tour', title: 'parse, parse-kv and regex', query:
`print line = "2026-11-26T10:00:00Z level=error user=alice src=10.1.1.7 msg=\\"disk full\\""
| parse line with Time:datetime " " Rest
| parse-kv Rest as (level: string, user: string, src: string, msg: string) with (pair_delimiter = " ", kv_delimiter = "=", quote = '"')
| extend IsPrivate = ipv4_is_private(src), Words = extract_all(@"(\\w+)", msg)` },
  ];
})(globalThis.KQL = globalThis.KQL || {});
