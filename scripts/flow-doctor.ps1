<#
  PDA BLISS FLOW - EP05 Deployment Doctor (Windows PowerShell 5.1). READ-ONLY.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-doctor.ps1 [-Target production] [-Quick]
      ... -Snapshot <label>          save a sanitized non-interference baseline (no app data)
      ... -CompareTo <snapshot.json> compare the shared server with a saved baseline

  Every check reports: observed, expected, status (PASS | FAIL | BLOCKED | AWAITING_APPROVAL | INFO),
  remediation and the deployment phases it gates. Nothing is changed; no secret value is printed.
  Exit: 0 = no FAIL/BLOCKED, 1 = at least one FAIL/BLOCKED. JSON evidence is saved under
  D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\evidence.
#>
[CmdletBinding()]
param(
  [ValidateSet('production', 'rehearsal')][string]$Target = 'production',
  [string]$Snapshot = '',
  [string]$CompareTo = '',
  [switch]$Quick
)

$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'flow-lib.ps1')
$cfg = $FlowTargets[$Target]
$checks = [Collections.Generic.List[object]]::new()
function C([string]$Id, [string]$Status, [string]$Observed, [string]$Expected, [string]$Fix = '', [string]$Phases = '') {
  $checks.Add([pscustomobject][ordered]@{ id = $Id; status = $Status; observed = $Observed; expected = $Expected; remediation = $Fix; phases = $Phases })
}

# ------------------------------------------------------------------ non-interference snapshot
function Get-ServerSnapshot {
  $pm = Get-FlowPm2 | Where-Object { $_.name -notmatch '^flow-' } | Sort-Object name | ForEach-Object { [ordered]@{ name = $_.name; status = $_.status; restarts = $_.restarts; memoryMB = $_.memoryMB } }
  $ports = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty LocalPort -Unique | Sort-Object)
  $svcs = Get-Service MariaDB, postgresql-x64-18, Cloudflared, CloudflaredS2A -ErrorAction SilentlyContinue | ForEach-Object { [ordered]@{ name = $_.Name; status = "$($_.Status)" } }
  $ing = Get-FlowTunnelIngress
  $public = @()
  foreach ($h in (@($ing | ForEach-Object { $_.ingress.hostname }) | Where-Object { $_ -and $_ -notmatch '^flow\.' } | Sort-Object -Unique)) {
    $p = Invoke-FlowProbe "https://$h/" 'GET' 12
    $public += [ordered]@{ host = $h; status = $p.status }
  }
  $os = Get-CimInstance Win32_OperatingSystem
  return [ordered]@{
    at = (Get-Date).ToString('o'); host = $env:COMPUTERNAME
    pm2 = @($pm); listeningPorts = $ports; services = @($svcs)
    tunnels = @($ing | ForEach-Object { [ordered]@{ metricsPort = $_.metricsPort; version = $_.version; hostnames = @($_.ingress | ForEach-Object { $_.hostname }) } })
    publicStatus = $public
    memoryFreeGB = [math]::Round($os.FreePhysicalMemory / 1MB, 1); cpuLoad = (Get-CimInstance Win32_Processor).LoadPercentage
  }
}

if ($Snapshot) {
  $snap = Get-ServerSnapshot
  $p = Save-FlowEvidence "baseline-$Snapshot" $snap
  Write-Host "Baseline saved: $p ($(@($snap.pm2).Count) PM2 apps, $(@($snap.publicStatus).Count) public hostnames)"
  exit 0
}

if ($CompareTo) {
  $base = Get-Content -Raw -LiteralPath $CompareTo | ConvertFrom-Json
  $now = Get-ServerSnapshot
  $diff = @()
  foreach ($b in $base.pm2) {
    $n = $now.pm2 | Where-Object { $_.name -eq $b.name }
    if (-not $n) { $diff += "PM2 $($b.name) disappeared" }
    elseif ($n.status -ne $b.status) { $diff += "PM2 $($b.name) status $($b.status) -> $($n.status)" }
    elseif ($n.restarts -gt $b.restarts) { $diff += "PM2 $($b.name) restarts $($b.restarts) -> $($n.restarts)" }
  }
  foreach ($s in $base.services) { $n = $now.services | Where-Object { $_.name -eq $s.name }; if (-not $n -or $n.status -ne $s.status) { $diff += "service $($s.name) $($s.status) -> $($n.status)" } }
  $gone = @($base.listeningPorts | Where-Object { $now.listeningPorts -notcontains $_ -and $_ -lt 49152 })
  if ($gone) { $diff += "listening ports no longer present: $($gone -join ',')" }
  foreach ($p in $base.publicStatus) {
    $n = $now.publicStatus | Where-Object { $_.host -eq $p.host }
    $ok = { param($c) $c -ge 200 -and $c -lt 500 }
    if ($n -and (& $ok $p.status) -and -not (& $ok $n.status)) { $diff += "public $($p.host) $($p.status) -> $($n.status)" }
  }
  $res = [ordered]@{ comparedTo = (Split-Path -Leaf $CompareTo); at = (Get-Date).ToString('o'); differences = $diff; unchanged = ($diff.Count -eq 0); now = $now }
  $ev = Save-FlowEvidence 'noninterference' $res
  if ($diff.Count) { Write-Host 'NON-INTERFERENCE: differences found' -ForegroundColor Red; $diff | ForEach-Object { Write-Host "  - $_" -ForegroundColor Red } }
  else { Write-Host "NON-INTERFERENCE: PASS - shared PM2 apps, services, ports and $(@($base.publicStatus).Count) public hostnames unchanged" -ForegroundColor Green }
  Write-Host "Evidence: $ev"
  exit $(if ($diff.Count) { 1 } else { 0 })
}

# ------------------------------------------------------------------ host and runtime
C 'host.identity' $(if ($env:COMPUTERNAME -eq 'S2A-SERVER') { 'PASS' } else { 'FAIL' }) $env:COMPUTERNAME 'S2A-SERVER (authorized company server)' 'Run only on the company server.' 'all'
$nodeV = (node -v) 2>$null
C 'runtime.node' $(if ($nodeV -match '^v(2[2-9]|[3-9]\d)\.') { 'PASS' } else { 'FAIL' }) "$nodeV" '>= 22.12 (repository engines)' 'Use the installed shared Node; do not upgrade globally without approval.' 'D,G'
# Version from the installed package (no pm2 CLI call: from a non-elevated shell it would spawn a daemon).
$pm2Pkg = Join-Path (Split-Path -Parent $FlowPm2Cmd) 'node_modules\pm2\package.json'
$pm2V = if (Test-Path -LiteralPath $pm2Pkg) { (Get-Content -Raw -LiteralPath $pm2Pkg | ConvertFrom-Json).version } else { $null }
C 'runtime.pm2' $(if ($pm2V) { 'PASS' } else { 'FAIL' }) "$pm2V at $FlowPm2Cmd" 'PM2 installed at the pinned path' '' 'G'
$daemon = Get-FlowPm2DaemonState
$dsum = ($daemon.daemons | ForEach-Object { "$($_.pid)[$($_.owner) s$($_.session) e$($_.elevation) apps=$($_.appChildren)]" }) -join ' '
C 'pm2.daemon' $(if ($daemon.verdict -eq 'ROUTABLE') { 'PASS' } else { 'BLOCKED' }) $(if ($daemon.verdict -eq 'ROUTABLE') { "pipes served by $($daemon.serverPid) only; daemons: $dsum" } else { $daemon.reasons -join ' | ' }) 'elevated caller; rpc+pub pipes served by one Daemon.js; no other daemon supervises apps' 'Run from an elevated PowerShell. If ownership is ambiguous: no PM2 mutation (docs\EP05-PM2-DAEMON.md).' 'G,L,M'
if ($daemon.orphanDaemons.Count) {
  C 'pm2.orphans' 'INFO' "inert daemon(s) $($daemon.orphanDaemons -join ',') serve no pipe and supervise nothing" 'none' 'Owner decision (docs\EP05-PM2-DAEMON.md); not required for FLOW.' ''
}
C 'pm2.pidfile' $(if ($daemon.pidFile.isPipeServer) { 'PASS' } else { 'INFO' }) "pm2.pid=$($daemon.pidFile.value) alive=$($daemon.pidFile.alive) isPipeServer=$($daemon.pidFile.isPipeServer)" "pm2.pid = serving daemon $($daemon.serverPid)" 'FLOW never uses pm2.pid; other tooling (hr-line-bot deploy) does. Owner decision.' ''
$pm2Ok = $daemon.verdict -eq 'ROUTABLE'
$drive = Get-PSDrive D
C 'host.disk' $(if ($drive.Free -gt 20GB) { 'PASS' } else { 'FAIL' }) ("D: {0:N0} GB free" -f ($drive.Free / 1GB)) '> 20 GB' 'Free space on D:' 'D,J'
$os = Get-CimInstance Win32_OperatingSystem
C 'host.memory' $(if ($os.FreePhysicalMemory -gt 4MB) { 'PASS' } else { 'FAIL' }) ("{0:N1} GB free" -f ($os.FreePhysicalMemory / 1MB)) '> 4 GB free' '' 'G'
$maria = Get-Service MariaDB -ErrorAction SilentlyContinue
C 'db.service' $(if ($maria.Status -eq 'Running') { 'PASS' } else { 'BLOCKED' }) "MariaDB $($maria.Status)" 'Running (shared; never restarted by FLOW)' 'Owner/IT: start the shared MariaDB service.' 'E,F,G'
$mbin = Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mariadb-dump.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
C 'db.tools' $(if ($mbin) { 'PASS' } else { 'FAIL' }) $(if ($mbin) { $mbin.DirectoryName } else { 'not found' }) 'mariadb + mariadb-dump' '' 'J'

# ------------------------------------------------------------------ time
if (-not $Quick) {
  $samples = @(w32tm /stripchart /computer:time.windows.com /samples:3 /dataonly 2>$null | Where-Object { $_ -match ',\s*([+-]\d+\.\d+)s' } | ForEach-Object { [double]($_ -replace '^.*,\s*([+-]\d+\.\d+)s.*$', '$1') })
  $max = if ($samples.Count) { ($samples | ForEach-Object { [math]::Abs($_) } | Measure-Object -Maximum).Maximum } else { $null }
  C 'time.offset' $(if ($null -ne $max -and $max -lt 1) { 'PASS' } elseif ($null -eq $max) { 'BLOCKED' } else { 'FAIL' }) $(if ($null -ne $max) { "max |offset| {0:N3} s ({1} samples, time.windows.com)" -f $max, $samples.Count } else { 'no NTP sample' }) '< 1 s, repeatable' 'Investigate before worker activation; system clock changes need approval.' 'M,N'
}
$w32 = Get-CimInstance Win32_Service -Filter "Name='W32Time'"
C 'time.discipline' $(if ($w32.StartMode -eq 'Auto') { 'PASS' } else { 'AWAITING_APPROVAL' }) "W32Time start=$($w32.StartMode) state=$($w32.State)" 'Automatic, running (continuous discipline)' 'Owner approval: sc config w32time start= auto; net start w32time (system-wide).' 'M,N (not passive)'
C 'time.zone' $(if ((Get-TimeZone).Id -eq 'SE Asia Standard Time') { 'PASS' } else { 'FAIL' }) (Get-TimeZone).Id 'SE Asia Standard Time (UTC+07:00)' '' 'all'

# ------------------------------------------------------------------ protected configuration
$envFile = Join-Path $FlowSecretBase "$Target\$Target.env"
if (Test-Path -LiteralPath $envFile) {
  $keys = @{}; foreach ($l in Get-Content -LiteralPath $envFile) { if ($l -match '^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$') { $keys[$Matches[1]] = $Matches[2].Trim() } }
  $required = 'NODE_ENV', 'FLOW_DEPLOYMENT', 'FLOW_DEPLOYMENT_HOST', 'FLOW_DB_EXPECTED_HOST', 'FLOW_DB_EXPECTED_PORT', 'DATABASE_URL', 'DATABASE_MIGRATE_URL', 'SESSION_SECRET', 'LINE_LOGIN_CHANNEL_ID', 'LINE_LIFF_ID', 'PUBLIC_BASE_URL', 'API_HOST'
  $missing = @($required | Where-Object { -not $keys[$_] })
  C 'config.keys' $(if ($missing.Count) { 'FAIL' } else { 'PASS' }) $(if ($missing.Count) { "missing: $($missing -join ', ')" } else { "$($required.Count) required keys present (values not shown)" }) 'all required keys' 'Re-run scripts\flow-db-provision.ps1 (idempotent).' 'F,G'
  $bound = $keys['FLOW_DEPLOYMENT_HOST'] -eq $env:COMPUTERNAME -and $keys['FLOW_DEPLOYMENT'] -eq $Target -and $keys['NODE_ENV'] -eq 'production' -and $keys['API_HOST'] -eq '127.0.0.1' -and $keys['FLOW_OUTBOUND_MODE'] -in @($null, '', 'DISABLED')
  C 'config.binding' $(if ($bound) { 'PASS' } else { 'FAIL' }) "target=$($keys['FLOW_DEPLOYMENT']) host-bound=$($keys['FLOW_DEPLOYMENT_HOST'] -eq $env:COMPUTERNAME) api=$($keys['API_HOST']) outbound=$($keys['FLOW_OUTBOUND_MODE'])" "production target bound to $env:COMPUTERNAME, loopback API, outbound DISABLED" '' 'G'
  $acl = Get-Acl -LiteralPath $envFile
  $who = @($acl.Access | Where-Object { $_.AccessControlType -eq 'Allow' } | ForEach-Object { $_.IdentityReference.Value } | Sort-Object -Unique)
  $okAcl = $acl.AreAccessRulesProtected -and -not ($who | Where-Object { $_ -notmatch '(?i)^(NT AUTHORITY\\SYSTEM|BUILTIN\\Administrators|' + [regex]::Escape("$env:USERDOMAIN\$env:USERNAME") + ')$' })
  C 'config.acl' $(if ($okAcl) { 'PASS' } else { 'FAIL' }) "inheritance=$(-not $acl.AreAccessRulesProtected) allow=$($who -join '; ')" 'protected; service user + SYSTEM (+Administrators) only' 'icacls <file> /inheritance:r /grant:r "<user>:F" "*S-1-5-18:F"' 'G'
  $lineSecrets = @('LINE_MESSAGING_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN' | Where-Object { $keys[$_] })
  C 'config.line-secrets' 'INFO' "$($lineSecrets.Count)/2 present (channel secret, access token)" 'needed only for webhook verification / quota read / canary' 'scripts\flow-set-secret.ps1 (masked) when that gate is approved.' 'N'
} else {
  C 'config.file' 'BLOCKED' 'missing' $envFile 'Owner: run scripts\flow-db-provision.ps1 once (masked MariaDB admin login).' 'E,F,G'
}

# ------------------------------------------------------------------ release
$currentFile = Join-Path $FlowRoot 'CURRENT_RELEASE.txt'
$rel = $null
if ($Target -eq 'production' -and (Test-Path $currentFile)) { $rel = (Get-Content $currentFile -TotalCount 1).Trim() }
if (-not $rel) { $rel = (Get-ChildItem $FlowReleases -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending | Select-Object -First 1).FullName }
if ($rel -and (Get-FlowManifest $rel)) {
  $m = Get-FlowManifest $rel
  $d = Get-FlowArtifactDigests $rel
  $same = -not ($FlowArtifactDirs | Where-Object { $d.$_.sha256 -ne $m.artifacts.$_.sha256 })
  C 'release.identity' $(if ($same) { 'PASS' } else { 'FAIL' }) "$($m.releaseId) commit $($m.commit.Substring(0,12))" 'artifact digests = manifest' 'Rebuild with scripts\flow-release.ps1; never edit a release in place.' 'D,G'
  # database (through the guarded migration status, migration account, read-only)
  if (-not (Test-Path -LiteralPath $envFile)) {
    C 'db.identity' 'BLOCKED' 'not checked: deployment configuration missing (see config.file)' 'verified connection' 'Owner: run scripts\flow-db-provision.ps1 once.' 'E,F'
  } else {
    $old = $env:FLOW_ENV_FILE; $env:FLOW_ENV_FILE = $envFile
    Push-Location $rel
    $raw = (node scripts/flow-migrate.mjs status --target $Target 2>$null) -join "`n"
    Pop-Location
    if ($null -eq $old) { Remove-Item Env:FLOW_ENV_FILE -ErrorAction SilentlyContinue } else { $env:FLOW_ENV_FILE = $old }
    if ($raw -match '\{') {
      $st = $raw.Substring($raw.IndexOf('{')) | ConvertFrom-Json
      if ($st.before) {
        C 'db.identity' $(if ($st.before.identity.database -eq $cfg.db) { 'PASS' } else { 'FAIL' }) "$($st.before.identity.database) as $($st.before.identity.account) on $($st.before.identity.serverHost) ($($st.before.identity.server)) tz=$($st.before.identity.sessionTimeZone) fk=$($st.before.identity.foreignKeyChecks)" "$($cfg.db), migration account, this host, UTC, FK on" '' 'F'
        C 'db.migrations' $(if (-not $st.problems -and @($st.before.pending).Count -eq 0) { 'PASS' } elseif (-not $st.problems) { 'INFO' } else { 'FAIL' }) "state=$($st.before.state) applied=$(@($st.before.applied).Count) pending=$(@($st.before.pending).Count) tables=$(@($st.before.tables).Count) fks=$($st.before.foreignKeys) charset=$($st.before.schema.charset)" 'all committed migrations applied, no drift' $(if ($st.problems) { $st.problems -join '; ' } else { 'flow-deploy.ps1 -Step migrate' }) 'F'
      } else { C 'db.identity' 'FAIL' "$($st.error)" 'verified connection' 'See error; database guard refused or unreachable.' 'E,F' }
    } else { C 'db.identity' 'BLOCKED' 'migration status produced no result' 'verified connection' '' 'E,F' }
  }
} else {
  C 'release.identity' 'BLOCKED' 'no staged release' 'identified release with manifest' 'scripts\flow-release.ps1' 'D,G'
}

# ------------------------------------------------------------------ PM2, ports, local HTTP
$pm = if ($pm2Ok) { Get-FlowPm2 } else { @() }
$flow = @($pm | Where-Object { $_.name -like "$($cfg.prefix)-*" -and ($cfg.prefix -ne 'flow' -or $_.name -notlike 'flow-reh-*') })
$foreignNames = @($pm | Where-Object { $_.name -in "$($cfg.prefix)-api", "$($cfg.prefix)-gateway", "$($cfg.prefix)-worker" -and -not ($_.cwd -like "$FlowReleases\*") })
C 'pm2.names' $(if (-not $pm2Ok) { 'BLOCKED' } elseif ($foreignNames.Count) { 'FAIL' } else { 'PASS' }) $(if ($flow.Count) { ($flow | ForEach-Object { "$($_.name)=$($_.status)/r$($_.restarts)" }) -join ' ' } else { 'no FLOW processes registered' }) 'FLOW names unused or owned by a FLOW release' 'Never reuse a name owned by another system.' 'G'
foreach ($p in $flow) {
  C "pm2.env.$($p.name)" $(if (@($p.secretLikeEnvKeys).Count -eq 0 -and @($p.envKeysOutsideAllowList).Count -eq 0) { 'PASS' } else { 'FAIL' }) "secret-like keys=$(@($p.secretLikeEnvKeys).Count) outside allow-list=$(@($p.envKeysOutsideAllowList).Count) [$($p.envKeysOutsideAllowList -join ',')]" 'no secret-like / non-allow-listed keys in PM2 env (dump.pm2)' 'Restart from deploy\ecosystem.config.cjs.' 'G'
}
$wk = $pm | Where-Object name -eq "$($cfg.prefix)-worker"
# An online worker is expected only after the owner-approved DISABLED start (stage 3), evidenced by
# a passing worker-verify of the same release in the deployment journal, or as the owner-approved
# stage 4 canary: LIVE_TEST with the session, release and window of the last passing worker-canary
# launch, before that window ends. Anything else is a FAIL.
$wkState = if (-not $pm2Ok) { 'BLOCKED' } elseif (-not $wk -or $wk.status -ne 'online') { 'PASS' } else {
  $js = Get-FlowJournalState
  $wv = $js["$Target/worker-verify"]; $wc = $js["$Target/worker-canary"]; $wpr = $js["$Target/worker-production"]
  if ($wk.flowEnv.FLOW_OUTBOUND_MODE -eq 'PRODUCTION') {
    # EP05 internal beta: only the approved worker-production launch, before its approval expires.
    if ($Target -eq 'production' -and $wpr -and $wpr.status -eq 'PASS' -and $wpr.detail.releaseId -eq $wk.flowEnv.FLOW_RELEASE_ID -and $wpr.detail.label -eq $wk.flowEnv.FLOW_PRODUCTION_LABEL -and $wpr.detail.until -eq $wk.flowEnv.FLOW_PRODUCTION_UNTIL -and [datetime]::Parse($wpr.detail.until).ToUniversalTime() -gt (Get-Date).ToUniversalTime()) { 'PASS' } else { 'FAIL' }
  }
  elseif ($wk.flowEnv.FLOW_OUTBOUND_MODE -eq 'LIVE_TEST') {
    if ($wc -and $wc.status -eq 'PASS' -and $wc.detail.releaseId -eq $wk.flowEnv.FLOW_RELEASE_ID -and $wc.detail.session -eq $wk.flowEnv.FLOW_LIVE_TEST_SESSION -and $wc.detail.until -eq $wk.flowEnv.FLOW_LIVE_TEST_UNTIL -and [datetime]::Parse($wc.detail.until).ToUniversalTime() -gt (Get-Date).ToUniversalTime()) { 'PASS' } else { 'FAIL' }
  }
  elseif ($wk.flowEnv.FLOW_OUTBOUND_MODE -ne 'DISABLED') { 'FAIL' }
  elseif ($wv -and $wv.status -eq 'PASS' -and $wv.detail.releaseId -eq $wk.flowEnv.FLOW_RELEASE_ID) { 'PASS' }
  else { 'AWAITING_APPROVAL' }
}
C 'worker.state' $wkState $(if ($wk) { "$($wk.status) mode=$($wk.flowEnv.FLOW_OUTBOUND_MODE) release=$($wk.flowEnv.FLOW_RELEASE_ID) restarts=$($wk.restarts)$(if ($wk.flowEnv.FLOW_LIVE_TEST_SESSION) { " canary=$($wk.flowEnv.FLOW_LIVE_TEST_SESSION) until=$($wk.flowEnv.FLOW_LIVE_TEST_UNTIL)" })$(if ($wk.flowEnv.FLOW_PRODUCTION_LABEL) { " production=$($wk.flowEnv.FLOW_PRODUCTION_LABEL) until=$($wk.flowEnv.FLOW_PRODUCTION_UNTIL)" })" } else { 'not registered' }) 'not running; online DISABLED after a verified worker-start of this release; the approved canary inside its window; or the approved PRODUCTION launch before its expiry' 'Stop with flow-deploy.ps1 -Step worker-canary-end / worker-production-end (or worker-stop).' 'M'
# Reboot recovery (EP05 internal beta): is the worker in the dump the SYSTEM boot task resurrects?
$dumpFile = Join-Path $FlowPm2Home 'dump.pm2'
if ($Target -eq 'production' -and (Test-Path $dumpFile)) {
  $dw = @((& node (Join-Path $FlowScriptDir 'flow-pm2-list.mjs') --dump $dumpFile) | ConvertFrom-Json | ForEach-Object { $_ }) | Where-Object name -eq "$($cfg.prefix)-worker"
  C 'worker.persistence' 'INFO' $(if ($dw) { "worker persisted mode=$($dw.mode) label=$($dw.label) secretKeys=$(@($dw.secretLikeEnvKeys).Count)" } else { 'worker not persisted: after a reboot it stays stopped until worker-start' }) 'persisted only after the owner approves worker-persist' 'flow-deploy.ps1 -Step worker-persist -Approval ''Approve worker persistence''' 'M'
}
$ls = Get-FlowListeners @($cfg.api, $cfg.gateway)
$own = @($flow | Where-Object status -eq 'online' | ForEach-Object { $_.pid })
$foreignL = @($ls | Where-Object { $own -notcontains $_.pid })
C 'ports' $(if ($foreignL.Count) { 'FAIL' } else { 'PASS' }) $(if ($ls.Count) { ($ls | ForEach-Object { "$($_.address):$($_.port)/$($_.process)" }) -join ' ' } else { "$($cfg.api),$($cfg.gateway) free" }) 'free, or FLOW-owned on 127.0.0.1' 'Choose another FLOW port; never stop the other process.' 'G'
if ($flow | Where-Object { $_.name -eq "$($cfg.prefix)-gateway" -and $_.status -eq 'online' }) {
  $h = Invoke-FlowProbe "http://127.0.0.1:$($cfg.gateway)/api/health" 'GET' 5
  C 'http.local' $(if ($h.status -eq 200) { 'PASS' } else { 'FAIL' }) "gateway /api/health $($h.status)" '200' 'Inspect D:\S2A_PROJECT\PDA_BLISS_FLOW\logs\*-error.log' 'G'
}

# ------------------------------------------------------------------ routing
if ($Target -eq 'production') {
  $ing = Get-FlowTunnelIngress
  $route = @($ing | ForEach-Object { $_.ingress } | Where-Object { $_.hostname -eq 'flow.pdabliss.com' })
  $routeOk = $route.Count -ge 1 -and -not ($route | Where-Object { $_.service -notmatch "^https?://(127\.0\.0\.1|localhost):$($cfg.gateway)/?$" })
  C 'routing.ingress' $(if ($routeOk) { 'PASS' } elseif ($route.Count) { 'FAIL' } else { 'AWAITING_APPROVAL' }) $(if ($route.Count) { ($route | ForEach-Object { "$($_.hostname) -> $($_.service)" }) -join '; ' } else { 'no ingress rule for flow.pdabliss.com' }) "flow.pdabliss.com -> http://127.0.0.1:$($cfg.gateway)" 'Owner (Cloudflare dashboard): add public hostname on the tunnel that serves *.pdabliss.com.' 'H'
  $dns = Resolve-DnsName flow.pdabliss.com -ErrorAction SilentlyContinue
  C 'routing.dns' $(if ($dns) { 'PASS' } else { 'AWAITING_APPROVAL' }) $(if ($dns) { 'resolves' } else { 'NXDOMAIN' }) 'resolves (created with the public hostname)' '' 'H'
  if ($dns) {
    $pub = Invoke-FlowProbe 'https://flow.pdabliss.com/api/health' 'GET' 15
    C 'routing.https' $(if ($pub.status -eq 200 -and $pub.body -match '"status":"ok"') { 'PASS' } else { 'FAIL' }) "https /api/health $($pub.status)" '200' '' 'H'
  }
}

# ------------------------------------------------------------------ backup
$bs = $null
if ($rel) { Push-Location $rel; $raw = (node scripts/flow-backup.mjs status --target $Target 2>$null) -join "`n"; Pop-Location; if ($raw -match '\{') { $bs = $raw.Substring($raw.IndexOf('{')) | ConvertFrom-Json } }
C 'backup.latest' $(if ($bs -and $bs.health -eq 'HEALTHY') { 'PASS' } elseif ($bs -and $bs.copies) { 'FAIL' } else { 'BLOCKED' }) $(if ($bs) { "copies=$($bs.copies) latest age h=$($bs.latestAgeHours) health=$($bs.health)" } else { 'no status' }) 'a verified backup < 26 h old' 'node scripts\flow-backup.mjs backup --target production --kind manual' 'J,L'
$task = Get-ScheduledTask -TaskName 'PDA BLISS FLOW Backup' -ErrorAction SilentlyContinue
C 'backup.schedule' $(if ($task -and $task.State -ne 'Disabled') { 'PASS' } else { 'BLOCKED' }) $(if ($task) { "$($task.State)" } else { 'not registered' }) 'FLOW-only daily task' 'scripts\flow-backup-task.ps1 -Register' 'J'

# ------------------------------------------------------------------ monitor (EP05 AUD-004)
$mt = Get-ScheduledTask -TaskName 'PDA BLISS FLOW Monitor' -ErrorAction SilentlyContinue
$mLatest = Join-Path $FlowShared $(if ($Target -eq 'production') { 'monitor\latest.json' } else { "monitor-$Target\latest.json" })
$ml = if (Test-Path -LiteralPath $mLatest) { try { Get-Content -Raw -LiteralPath $mLatest | ConvertFrom-Json } catch { $null } } else { $null }
$mAge = if ($ml -and $ml.at) { [math]::Round(((Get-Date).ToUniversalTime() - ([datetime]$ml.at).ToUniversalTime()).TotalMinutes, 1) } else { $null }
C 'monitor.schedule' 'INFO' $(if ($mt) { "$($mt.State)" } else { 'not registered' }) 'FLOW-only task every 5 minutes (owner approval: Approve FLOW monitor task)' 'scripts\flow-monitor-task.ps1 -Register -Approval ...' 'M'
C 'monitor.latest' $(if (-not $ml) { 'INFO' } elseif ($mAge -le 20 -and $ml.ran) { 'PASS' } else { 'FAIL' }) $(if ($ml) { "level=$($ml.level) ran=$($ml.ran) age=$mAge min" } else { 'no monitor run recorded' }) 'a monitor run < 20 min old (once the task is registered)' 'scripts\flow-monitor.ps1 / shared\monitor\ALERTS.log' 'M'

# ------------------------------------------------------------------ report
$order = @{ FAIL = 0; BLOCKED = 1; AWAITING_APPROVAL = 2; INFO = 3; PASS = 4 }
Write-Host ''
Write-Host "FLOW Deployment Doctor - $Target - $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" -ForegroundColor Cyan
foreach ($c in ($checks | Sort-Object { $order[$_.status] }, id)) {
  $color = switch ($c.status) { 'PASS' { 'Green' } 'INFO' { 'Gray' } 'AWAITING_APPROVAL' { 'Yellow' } default { 'Red' } }
  Write-Host ("{0,-18} {1,-24} {2}" -f $c.status, $c.id, $c.observed) -ForegroundColor $color
  if ($c.status -notin 'PASS', 'INFO' -and $c.remediation) { Write-Host ("{0,-18} {1,-24} -> {2} [gates {3}]" -f '', '', $c.remediation, $c.phases) -ForegroundColor DarkGray }
}
$bad = @($checks | Where-Object { $_.status -in 'FAIL', 'BLOCKED' }).Count
$ev = Save-FlowEvidence "doctor-$Target" ([ordered]@{ target = $Target; at = (Get-Date).ToString('o'); checks = $checks })
Write-Host "Summary: $(@($checks | Where-Object status -eq 'PASS').Count) PASS, $bad FAIL/BLOCKED, $(@($checks | Where-Object status -eq 'AWAITING_APPROVAL').Count) AWAITING_APPROVAL. Evidence: $ev"
exit $(if ($bad) { 1 } else { 0 })
