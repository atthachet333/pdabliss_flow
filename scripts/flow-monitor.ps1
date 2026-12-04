<#
  PDA BLISS FLOW - EP05 FLOW monitor run (independent audit AUD-004). Windows PowerShell 5.1.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-monitor.ps1 [-Target production]
                 [-EnvFile <deployment env>] [-StateDir <dir>] [-Alerts] [-EventLog]

  One bounded run, normally every 5 minutes from the FLOW-only scheduled task
  (scripts\flow-monitor-task.ps1). It needs no coding agent and does not use the notification
  worker it watches:
   1. collects host facts: flow-worker in PM2 (guarded read, never starts a daemon), the approved
      worker launch from the deployment journal, backup status, free disk, clock offset and the
      previous monitor run;
   2. runs `flow-admin monitor` from the CURRENT release with the deployment env file: check rows
      and deduplicated incidents in the FLOW database (Owner Console > Notifications), CRITICAL
      conditions contained by an audited EMERGENCY_STOP (never resumed automatically);
   3. records shared\monitor\latest.json, state.json and ALERTS.log (works when the database is
      down) and, with -EventLog, one Windows Application event per NEW alert (source FLOW-Monitor).
  -Alerts additionally lets flow-admin send owner LINE alerts, which it does only when the env file
  carries FLOW_MONITOR_ALERTS=owner-approved:monitor-alerts (separate owner approval).
  Read-only towards PM2, services, other applications and LINE (quota reads only).
  Exit: 0 healthy, 2 warning/critical recorded, 1 the monitor could not run.
#>
[CmdletBinding()]
param(
  [ValidateSet('production', 'rehearsal')][string]$Target = 'production',
  [string]$EnvFile = '',
  [string]$StateDir = '',
  [string]$Release = '',
  [string]$FactsOverride = '',
  [switch]$Alerts,
  [switch]$EventLog
)
$ErrorActionPreference = 'Continue'
. (Join-Path $PSScriptRoot 'flow-lib.ps1')
if (-not $EnvFile) { $EnvFile = Join-Path $FlowSecretBase "$Target\$Target.env" }
if (-not $StateDir) { $StateDir = Join-Path $FlowShared $(if ($Target -eq 'production') { 'monitor' } else { "monitor-$Target" }) }
if (-not (Test-Path -LiteralPath $StateDir)) { New-Item -ItemType Directory -Force -Path $StateDir | Out-Null }
if (-not $Release) {
  $cur = Join-Path $FlowRoot $(if ($Target -eq 'production') { 'CURRENT_RELEASE.txt' } else { 'REHEARSAL_RELEASE.txt' })
  if (Test-Path -LiteralPath $cur) { $Release = (Get-Content -LiteralPath $cur -TotalCount 1).Trim() }
}
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { $node = 'C:\Program Files\nodejs\node.exe' }
$prefix = $FlowTargets[$Target].prefix

# ------------------------------------------------------------------ host facts (each optional)
$facts = [ordered]@{ collectedAt = (Get-Date).ToUniversalTime().ToString('o') }
try {
  $w = Get-FlowPm2 | Where-Object name -eq "$prefix-worker" | Select-Object -First 1
  $facts.worker = if ($w) { [ordered]@{ status = "$($w.status)"; restarts = $w.restarts; mode = $w.flowEnv.FLOW_OUTBOUND_MODE; label = $w.flowEnv.FLOW_PRODUCTION_LABEL } } else { $null }
} catch { } # PM2 not addressable: the worker fact stays unknown (never contains)

try {
  $js = Get-FlowJournalState
  $map = @{ 'worker-production' = 'PRODUCTION'; 'worker-canary' = 'LIVE_TEST'; 'worker-start' = 'DISABLED'; 'worker-production-end' = 'DISABLED'; 'worker-canary-end' = 'DISABLED'; 'worker-stop' = 'DISABLED' }
  $latest = $null
  foreach ($ph in $map.Keys) {
    $e = $js["$Target/$ph"]
    if (-not $e) { continue }
    if ($ph -in 'worker-production', 'worker-canary', 'worker-start' -and $e.status -ne 'PASS') { continue }
    if (-not $latest -or [datetime]$e.at -gt [datetime]$latest.at) { $latest = $e; $latest | Add-Member -NotePropertyName mode -NotePropertyValue $map[$ph] -Force }
  }
  $expected = if ($latest) { $latest.mode } else { 'DISABLED' }
  # A PRODUCTION worker must carry the approved label of that launch.
  if ($expected -eq 'PRODUCTION' -and $facts.worker -and $facts.worker.label -and $latest.detail.label -ne $facts.worker.label) { $expected = 'DISABLED' }
  $facts.expectedMode = $expected
} catch { }

try {
  if ($Release -and (Test-Path -LiteralPath (Join-Path $Release 'scripts\flow-backup.mjs'))) {
    Push-Location -LiteralPath $Release
    $raw = (& $node scripts/flow-backup.mjs status --target $Target 2>$null) -join "`n"
    Pop-Location
    if ($raw -match '\{') {
      $bs = $raw.Substring($raw.IndexOf('{')) | ConvertFrom-Json
      $facts.backup = [ordered]@{
        latestBackupAt = $(if ($bs.latest) { $bs.latest.createdAt } else { $null })
        lastRunAt      = $(if ($bs.lastRun) { $bs.lastRun.at } else { $null })
        lastResult     = $(if ($bs.lastRun -and -not $bs.lastRun.ok) { 1 } elseif ($bs.lastRun) { 0 } else { $null })
      }
    } else { $facts.backup = $null }
  }
} catch { }

try { $facts.disks = @(Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Name -in 'C', 'D' } | ForEach-Object { [ordered]@{ drive = "$($_.Name):"; freeGB = [math]::Round($_.Free / 1GB, 1) } }) } catch { }

try {
  $samples = @(w32tm /stripchart /computer:time.windows.com /samples:2 /dataonly 2>$null | Where-Object { $_ -match ',\s*([+-]\d+\.\d+)s' } | ForEach-Object { [double]($_ -replace '^.*,\s*([+-]\d+\.\d+)s.*$', '$1') })
  $off = if ($samples.Count) { ($samples | Sort-Object { [math]::Abs($_) } -Descending | Select-Object -First 1) } else { $null }
  $svc = (Get-CimInstance Win32_Service -Filter "Name='W32Time'").State
  $facts.clock = [ordered]@{ offsetSeconds = $off; service = "$svc" }
} catch { }

$statePath = Join-Path $StateDir 'state.json'
if (Test-Path -LiteralPath $statePath) {
  try { $st = Get-Content -Raw -LiteralPath $statePath | ConvertFrom-Json; $facts.previousRun = [ordered]@{ at = $st.lastRunAt; exitCode = $st.lastExitCode } } catch { }
}

$factsPath = Join-Path $StateDir 'facts.json'
if ($FactsOverride) { Copy-Item -LiteralPath $FactsOverride -Destination $factsPath -Force }
else { [IO.File]::WriteAllText($factsPath, ($facts | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false))) }

# ------------------------------------------------------------------ run flow-admin monitor
$outPath = Join-Path $StateDir 'last-run.out'
$code = 1
if ($Release -and (Test-Path -LiteralPath (Join-Path $Release 'apps\api\dist\cli\flow-admin.js')) -and (Test-Path -LiteralPath $EnvFile)) {
  $old = @{ NODE_ENV = $env:NODE_ENV; FLOW_ENV_FILE = $env:FLOW_ENV_FILE }
  $env:NODE_ENV = 'production'; $env:FLOW_ENV_FILE = $EnvFile
  Push-Location -LiteralPath $Release
  try {
    $args2 = @('apps/api/dist/cli/flow-admin.js', 'monitor', '--facts', $factsPath)
    if ($Alerts) { $args2 += '--alerts' }
    $out = & $node @args2 2>&1 | ForEach-Object { "$_" }
    $code = $LASTEXITCODE
    [IO.File]::WriteAllText($outPath, ($out -join "`n"), (New-Object Text.UTF8Encoding($false)))
  } finally {
    Pop-Location
    foreach ($k in $old.Keys) { if ($null -eq $old[$k]) { Remove-Item "Env:$k" -ErrorAction SilentlyContinue } else { Set-Item "Env:$k" $old[$k] } }
  }
} else { [IO.File]::WriteAllText($outPath, 'release, flow-admin or env file missing', (New-Object Text.UTF8Encoding($false))) }

# ------------------------------------------------------------------ local record + event log
$rep = (& $node (Join-Path $PSScriptRoot 'flow-monitor-report.mjs') --dir $StateDir --exit $code --out $outPath) | Select-Object -Last 1
$summary = $null
try { $summary = $rep | ConvertFrom-Json } catch { }
if ($EventLog -and $summary) {
  foreach ($a in @($summary.newAlerts)) {
    $type = if ($a -match ' CRITICAL ') { 'ERROR' } elseif ($a -match ' WARNING ') { 'WARNING' } else { 'INFORMATION' }
    & eventcreate.exe /T $type /ID 905 /L APPLICATION /SO 'FLOW-Monitor' /D ($a.Substring(0, [math]::Min(900, $a.Length))) 2>$null | Out-Null
  }
}
if ($summary) { Write-Host "FLOW monitor: level=$($summary.level) newAlerts=$(@($summary.newAlerts).Count) exit=$code" }
exit $code
