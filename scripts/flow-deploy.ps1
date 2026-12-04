<#
  PDA BLISS FLOW - EP05 guarded deployment steps (Windows PowerShell 5.1). Idempotent, resumable.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-deploy.ps1 -Target rehearsal|production -Release <dir> -Step <step>[,<step>...]

  Steps (each checks current state first and only changes FLOW-owned resources):
    identity      release-manifest.json present; artifact digests unchanged since build
    migrate       guarded `flow-migrate deploy` (pre-migration backup first when the DB has data)
    control-init  persistent notification control = EMERGENCY_STOP if absent (never changes an existing row)
    start         PM2 start <prefix>-api and <prefix>-gateway ONLY (worker is never started here)
    verify        local acceptance: PM2 identity/env hygiene, loopback listeners, HTTP boundaries,
                  served artifact = release artifact, DB control state, worker not running
    promote       (production) CURRENT_RELEASE.txt + deploys.log, only after a passing verify of this release
    persist       (production) pm2 save, only if the sole change vs the shared dump.pm2 is FLOW api/gateway
    worker-start  (separately owner-approved) register + start <prefix>-worker in DISABLED mode only,
                  after the gates: control EMERGENCY_STOP, config DISABLED, |clock offset| < 1 s
    worker-verify worker online from this release, clean env, mode DISABLED, start-up log, no errors,
                  control EMERGENCY_STOP, api/gateway unaffected
    worker-stop   stop + delete <prefix>-worker only (exact name, FLOW release ownership)
    worker-canary (EP05 stage 4, owner-approved) replace the DISABLED worker with a bounded LIVE_TEST
                  canary worker: -Session <label> -Cap <n> -WindowMinutes <m> -Destination <uuid>
                  -Approval '<the owner's exact approval phrase>'. Gates: phrase matches the values,
                  single-use session, promoted + verified release, control EMERGENCY_STOP, clock
                  |offset| < 1 s, and flow-admin canary-preflight (owner's own ACTIVE private chat,
                  LINE friend, quota >= cap, no reminder already due in the window). Never persisted,
                  never auto-restarted. Delivery stays EMERGENCY_STOP: only the owner resumes it.
    worker-canary-watch  follows the approved canary; as soon as the cap is used and nothing is in
                  flight (or the window ends, or the canary worker exits) it runs worker-canary-end
    worker-canary-end    audited server-side emergency-stop, canary worker stopped, worker back to
                  DISABLED (same gates as worker-start). Idempotent; safe at any time.
    worker-production    (EP05 internal beta, owner-approved, production only) replace the DISABLED
                  worker with a PRODUCTION worker: -Label <label> -Until <yyyy-MM-dd> -MonthlyBudget <n>
                  [-SafetyReserve 30] [-HourlyLimit 20] [-DailyLimit 60] -Approval 'Approve production
                  sending <label> budget <n> until <yyyy-MM-dd>'. Gates: phrase matches, promoted +
                  verified release, config file DISABLED, clock, flow-admin production-preflight
                  (control EMERGENCY_STOP, nothing in flight, LINE quota above the reserve). Auto-restart
                  with back-off; groups never sent. Delivery stays EMERGENCY_STOP: the owner resumes it
                  from the Owner Console. Any start failure is contained (EMERGENCY_STOP, DISABLED).
    worker-production-end  audited emergency-stop, worker back to DISABLED. Safe at any time.
    worker-persist (owner-approved: -Approval 'Approve worker persistence') pm2 save WITH the
                  online DISABLED or approved PRODUCTION worker (never a canary), so it returns after a
                  reboot; same unrelated-application check as persist. Re-run after every deploy
                  (a deploy stops the worker and persist then saves without it).
    stop          stop + delete <prefix>-api / <prefix>-gateway by exact name (rehearsal cleanup /
                  production containment). Never touches other PM2 processes. Never runs pm2 save.
  Production additionally requires -Confirm production for migrate/start/stop.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('production', 'rehearsal')][string]$Target,
  [Parameter(Mandatory)][string]$Release,
  [Parameter(Mandatory)][string[]]$Step,
  [string]$Confirm = '',
  # worker-canary only (EP05 stage 4)
  [string]$Session = '',
  [int]$Cap = 0,
  [int]$WindowMinutes = 0,
  [string]$Destination = '',
  [string]$Approval = '',
  # worker-production only (EP05 internal beta)
  [string]$Label = '',
  [string]$Until = '',
  [int]$MonthlyBudget = 0,
  [int]$SafetyReserve = 30,
  [int]$HourlyLimit = 20,
  [int]$DailyLimit = 60
)

$ErrorActionPreference = 'Stop'
# `powershell -File ... -Step a,b,c` passes ONE string "a,b,c" (no array binding with -File).
$Step = @($Step | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
. (Join-Path $PSScriptRoot 'flow-lib.ps1')
Initialize-FlowDirs
$Release = (Resolve-Path -LiteralPath $Release).Path
if (-not $Release.StartsWith($FlowReleases + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Release must be inside the FLOW releases directory.' }
$cfg = $FlowTargets[$Target]
$api = "$($cfg.prefix)-api"; $gw = "$($cfg.prefix)-gateway"; $wk = "$($cfg.prefix)-worker"
$envFile = Join-Path $FlowSecretBase "$Target\$Target.env"
$manifest = Get-FlowManifest $Release
if (-not $manifest) { throw 'Not an identified release (release-manifest.json missing).' }
$apiPort = $cfg.api; $gwPort = $cfg.gateway
if (Test-Path -LiteralPath $envFile) {
  foreach ($line in Get-Content -LiteralPath $envFile) {
    if ($line -match '^\s*API_PORT\s*=\s*(\d+)') { $apiPort = [int]$Matches[1] }
    if ($line -match '^\s*GATEWAY_PORT\s*=\s*(\d+)') { $gwPort = [int]$Matches[1] }
  }
}
$results = [Collections.Generic.List[object]]::new()
function Add-Check([string]$Name, [bool]$Pass, [string]$Observed, [string]$Expected = '') {
  $results.Add([pscustomobject]@{ check = $Name; status = $(if ($Pass) { 'PASS' } else { 'FAIL' }); observed = $Observed; expected = $Expected })
  $color = if ($Pass) { 'Green' } else { 'Red' }
  Write-Host ("  {0,-4} {1} :: {2}" -f $(if ($Pass) { 'PASS' } else { 'FAIL' }), $Name, $Observed) -ForegroundColor $color
}
function Require-Confirm { if ($Target -eq 'production' -and $Confirm -ne 'production') { throw "Step requires -Confirm production." } }
function Invoke-FlowNode([string[]]$NodeArgs) {
  $ErrorActionPreference = 'Continue' # PS 5.1: native stderr must not abort; exit codes decide
  $old = @{ NODE_ENV = $env:NODE_ENV; FLOW_ENV_FILE = $env:FLOW_ENV_FILE }
  $env:NODE_ENV = 'production'; $env:FLOW_ENV_FILE = $envFile
  Push-Location -LiteralPath $Release
  try { $out = & node @NodeArgs 2>&1 | ForEach-Object { "$_" }; return [pscustomobject]@{ code = $LASTEXITCODE; out = $out } }
  finally {
    Pop-Location
    foreach ($k in $old.Keys) { if ($null -eq $old[$k]) { Remove-Item "Env:$k" -ErrorAction SilentlyContinue } else { Set-Item "Env:$k" $old[$k] } }
  }
}

function Get-FlowDeploymentState {
  $st = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'deployment-state')
  return ($st.out | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
}
# flow-admin command printing one JSON line; returns the exit code and the parsed object.
function Invoke-FlowAdminJson([string[]]$AdminArgs) {
  $r = Invoke-FlowNode (@('apps/api/dist/cli/flow-admin.js') + $AdminArgs)
  $line = $r.out | Where-Object { $_ -match '^\{' } | Select-Object -Last 1
  return [pscustomobject]@{ code = $r.code; json = $(if ($line) { $line | ConvertFrom-Json } else { $null }); out = $r.out }
}
function Assert-FlowClock {
  $samples = @(w32tm /stripchart /computer:time.windows.com /samples:3 /dataonly 2>$null | Where-Object { $_ -match ',\s*([+-]\d+\.\d+)s' } | ForEach-Object { [double]($_ -replace '^.*,\s*([+-]\d+\.\d+)s.*$', '$1') })
  $maxOff = if ($samples.Count) { ($samples | ForEach-Object { [math]::Abs($_) } | Measure-Object -Maximum).Maximum } else { $null }
  $w32 = Get-CimInstance Win32_Service -Filter "Name='W32Time'"
  if ($null -eq $maxOff -or $maxOff -ge 1 -or $w32.State -ne 'Running') { throw "time gate failed (max |offset| $maxOff s, W32Time $($w32.State)); worker not started." }
  return $maxOff
}
function Stop-FlowWorker {
  Assert-FlowName $wk
  $p = Get-FlowPm2 | Where-Object name -eq $wk
  if ($p) {
    if (-not ($p.cwd -like "$FlowReleases\*")) { throw "$wk is not a FLOW release process. Not touching it." }
    $null = Invoke-FlowPm2Mutation "stop $wk" @('stop', $wk)
    $null = Invoke-FlowPm2Mutation "delete $wk" @('delete', $wk)
    Write-Host "   stopped and removed $wk (graceful IPC shutdown)"
  } else { Write-Host "   $wk not registered (no change)" }
}
# Starts the worker from this release. Mode DISABLED, or LIVE_TEST with the five canary values.
# FLOW_PM2_START_WORKER and the canary values exist only for the duration of this one pm2 call.
function Start-FlowWorker([string]$Mode, [hashtable]$CanaryEnv = @{}) {
  $pm = Get-FlowPm2
  $p = $pm | Where-Object name -eq $wk
  if ($p -and -not ($p.cwd -like "$FlowReleases\*")) { throw "PM2 name $wk is used by a non-FLOW process. Not touching it." }
  if ($p -and $p.status -eq 'online') { throw "$wk is already online; stop it first (worker-stop)." }
  if ($p) { Assert-FlowName $wk; $null = Invoke-FlowPm2Mutation "delete $wk" @('delete', $wk) }
  $env:FLOW_PM2_TARGET = $Target; $env:FLOW_PM2_START_WORKER = $Mode
  foreach ($k in $CanaryEnv.Keys) { Set-Item "Env:$k" $CanaryEnv[$k] }
  try {
    $r = Invoke-FlowPm2Mutation "start $wk ($Mode)" @('start', (Join-Path $Release 'deploy\ecosystem.config.cjs'), '--only', $wk)
    if ($r.code -ne 0) { throw "pm2 start (worker $Mode) failed" }
  } finally {
    Remove-Item Env:FLOW_PM2_TARGET, Env:FLOW_PM2_START_WORKER -ErrorAction SilentlyContinue
    foreach ($k in $CanaryEnv.Keys) { Remove-Item "Env:$k" -ErrorAction SilentlyContinue }
  }
  Start-Sleep -Seconds 8
  return (Get-FlowPm2 | Where-Object name -eq $wk)
}
# Every journal entry of a phase for this target (the resume state keeps only the last one).
function Get-FlowJournalEntries([string]$Phase) {
  if (-not (Test-Path -LiteralPath $FlowJournal)) { return @() }
  return @(Get-Content -LiteralPath $FlowJournal -Encoding UTF8 | Where-Object { $_.Trim() } | ForEach-Object { $_ | ConvertFrom-Json } | Where-Object { $_.phase -eq $Phase -and $_.target -eq $Target })
}
# Containment for a canary: stop dispatch first (audited, never resumes), then the canary worker,
# then the worker back to DISABLED. Safe to run at any time, any number of times.
function Stop-FlowCanary([string]$Why, [string]$Phase = 'worker-canary-end') {
  $es = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'emergency-stop', '--confirm')
  $es.out | Where-Object { $_ -match '^control ' } | ForEach-Object { Write-Host "   $_" }
  $state = Get-FlowDeploymentState
  Add-Check 'delivery control restored' ($es.code -eq 0 -and $state.control.state -eq 'EMERGENCY_STOP') "control=$($state.control.state) v$($state.control.version)" 'EMERGENCY_STOP'
  Stop-FlowWorker
  $p = $null
  try {
    $off = Assert-FlowClock
    if ($state.control.state -ne 'EMERGENCY_STOP') { throw 'control is not EMERGENCY_STOP; the worker stays stopped.' }
    $p = Start-FlowWorker 'DISABLED'
  } catch { Write-Host "   worker not restarted DISABLED: $($_.Exception.Message)" -ForegroundColor Yellow }
  $ok = [bool]$p -and $p.status -eq 'online' -and $p.flowEnv.FLOW_OUTBOUND_MODE -eq 'DISABLED' -and -not $p.flowEnv.FLOW_LIVE_TEST_SESSION -and -not $p.flowEnv.FLOW_PRODUCTION_LABEL
  Add-Check 'worker back to DISABLED' $ok $(if ($p) { "$($p.name)=$($p.status)/r$($p.restarts) mode=$($p.flowEnv.FLOW_OUTBOUND_MODE)" } else { 'stopped' }) 'online DISABLED, no canary or production values'
  $fail = @($results | Where-Object status -eq 'FAIL').Count
  Write-FlowJournal $Phase $(if ($fail) { 'FAIL' } else { 'PASS' }) $Target @{ releaseId = $manifest.releaseId; reason = $Why; control = $state.control.state; worker = $(if ($p) { $p.flowEnv.FLOW_OUTBOUND_MODE } else { 'stopped' }) }
  if ($fail) { throw 'Canary containment incomplete (see FAIL lines). Delivery control was set to EMERGENCY_STOP first.' }
}

foreach ($s in $Step) {
  Write-Host ">> [$Target] $s ($($manifest.releaseId))" -ForegroundColor Cyan
  switch ($s) {
    'identity' {
      $now = Get-FlowArtifactDigests $Release
      $ok = $true
      foreach ($k in $FlowArtifactDirs) { if ($now.$k.sha256 -ne $manifest.artifacts.$k.sha256) { $ok = $false } }
      Add-Check 'release artifacts match manifest' $ok "$($manifest.commit.Substring(0,12)) web=$($now.'apps/web/dist'.sha256.Substring(0,12))" 'unchanged since build'
      Write-FlowJournal 'identity' $(if ($ok) { 'PASS' } else { 'FAIL' }) $Target @{ releaseId = $manifest.releaseId; commit = $manifest.commit }
      if (-not $ok) { throw 'Release artifacts changed after build. Stop.' }
    }
    'migrate' {
      Require-Confirm
      $statusOut = Invoke-FlowNode @('scripts/flow-migrate.mjs', 'status', '--target', $Target)
      $st = ($statusOut.out -join "`n"); $st = $st.Substring($st.IndexOf('{')) | ConvertFrom-Json
      if (-not $st.ok) { Write-FlowJournal 'migrate' 'FAIL' $Target @{ problems = $st.problems; error = $st.error }; throw "Migration status refused: $($st.error) $($st.problems -join '; ')" }
      $migArgs = @('scripts/flow-migrate.mjs', 'deploy', '--target', $Target, '--confirm', $Target, '--release', $manifest.commit)
      if ($st.before.pending.Count -gt 0 -and $st.before.state -eq 'managed') {
        Write-Host '   database has applied migrations and pending ones: taking a pre-migration backup first'
        $b = Invoke-FlowNode @('scripts/flow-backup.mjs', 'backup', '--target', $Target, '--kind', 'pre-migration')
        $bj = ($b.out -join "`n"); $bj = $bj.Substring($bj.IndexOf('{')) | ConvertFrom-Json
        if (-not $bj.ok) { throw "Pre-migration backup failed: $($bj.error)" }
        $migArgs += @('--backup', $bj.meta)
      }
      $evidence = Join-Path $FlowEvidence ("{0}-migrate-{1}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $Target)
      $r = Invoke-FlowNode ($migArgs + @('--out', $evidence))
      $j = Get-Content -Raw -LiteralPath $evidence | ConvertFrom-Json
      $final = if ($j.after) { $j.after } else { $j.before }
      Add-Check 'guarded migration' ([bool]$j.ok -and $r.code -eq 0) "$($j.outcome); applied=$(@($final.applied).Count) pending=$(@($final.pending).Count) tables=$(@($final.tables).Count) fks=$($final.foreignKeys)" 'all committed migrations applied, no drift'
      Write-FlowJournal 'migrate' $(if ($j.ok) { 'PASS' } else { 'FAIL' }) $Target @{ outcome = $j.outcome; evidence = $evidence }
      if (-not $j.ok) { throw "Migration failed: $($j.error)" }
    }
    'control-init' {
      $r = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'control-init', '--confirm')
      $r.out | ForEach-Object { Write-Host "   $_" }
      if ($r.code -eq 3) {
        # The committed EP03 migration SEEDS the control row as RUNNING, so a freshly migrated
        # deployment database is never "absent". Passive deployment requires EMERGENCY_STOP:
        # apply the audited, never-resuming emergency-stop (stopping is always the safe direction).
        Write-Host '   control row exists and is not EMERGENCY_STOP (migration seed): applying audited emergency-stop'
        $r = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'emergency-stop', '--confirm')
        $r.out | ForEach-Object { Write-Host "   $_" }
      }
      $st = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'deployment-state')
      $json = ($st.out | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
      $ok = $r.code -eq 0 -and $json.control.state -eq 'EMERGENCY_STOP'
      Add-Check 'persistent control' $ok "state=$($json.control.state) owners=$($json.owners)" 'EMERGENCY_STOP'
      Write-FlowJournal 'control-init' $(if ($ok) { 'PASS' } else { 'FAIL' }) $Target @{ control = $json.control.state; owners = $json.owners }
      if (-not $ok) { throw 'Persistent control is not EMERGENCY_STOP.' }
    }
    'start' {
      Require-Confirm
      $pm = Get-FlowPm2
      foreach ($n in $api, $gw) {
        $p = $pm | Where-Object name -eq $n
        if ($p -and -not ($p.cwd -like "$FlowReleases\*")) { throw "PM2 name $n is used by a non-FLOW process. Not touching it." }
      }
      $wkp = $pm | Where-Object name -eq $wk
      if ($wkp -and $wkp.status -eq 'online') { throw "$wk is running; this step never runs with an active worker." }
      $listeners = Get-FlowListeners @($apiPort, $gwPort)
      $ours = @($pm | Where-Object { $_.name -in $api, $gw -and $_.status -eq 'online' } | ForEach-Object { $_.pid })
      $foreign = @($listeners | Where-Object { $ours -notcontains $_.pid })
      if ($foreign.Count) { throw "Port(s) $(($foreign.port | Sort-Object -Unique) -join ',') are used by another process ($(($foreign.process | Sort-Object -Unique) -join ',')). Not terminating it." }
      $running = @($pm | Where-Object { $_.name -in $api, $gw -and $_.status -eq 'online' -and $_.cwd -eq $Release })
      if ($running.Count -eq 2) { Write-Host '   already running from this release (no change)'; Write-FlowJournal 'start' 'PASS' $Target @{ releaseId = $manifest.releaseId; note = 'already running' }; break }
      foreach ($n in $api, $gw) { if ($pm | Where-Object name -eq $n) { Assert-FlowName $n; $null = Invoke-FlowPm2Mutation "delete $n" @('delete', $n) } }
      $env:FLOW_PM2_TARGET = $Target
      try {
        $r = Invoke-FlowPm2Mutation "start $api,$gw" @('start', (Join-Path $Release 'deploy\ecosystem.config.cjs'), '--only', "$api,$gw")
        if ($r.code -ne 0) { throw 'pm2 start failed' }
        Write-Host "   started under shared PM2 daemon pid $($r.daemonPid)"
      } finally { Remove-Item Env:FLOW_PM2_TARGET -ErrorAction SilentlyContinue }
      $deadline = (Get-Date).AddSeconds(40)
      do {
        Start-Sleep -Seconds 2
        $h = Invoke-FlowProbe "http://127.0.0.1:$gwPort/api/health" -TimeoutSec 3
      } while ($h.status -ne 200 -and (Get-Date) -lt $deadline)
      $pm = Get-FlowPm2
      $state = ($pm | Where-Object { $_.name -in $api, $gw } | ForEach-Object { "$($_.name)=$($_.status)/r$($_.restarts)" }) -join ' '
      $ok = $h.status -eq 200
      Add-Check 'passive start (api + gateway)' $ok $state 'online, health 200'
      Write-FlowJournal 'start' $(if ($ok) { 'PASS' } else { 'FAIL' }) $Target @{ releaseId = $manifest.releaseId; pm2 = $state }
      if (-not $ok) {
        $log = Join-Path $FlowLogs "$api-error.log"
        if (Test-Path $log) { Write-Host '   last API error lines:'; Get-Content $log -Tail 8 | ForEach-Object { Write-Host "     $_" } }
        throw 'Passive start failed (see FLOW logs above).'
      }
    }
    'verify' {
      Start-Sleep -Seconds 3
      $pm = Get-FlowPm2
      foreach ($n in $api, $gw) {
        $p = $pm | Where-Object name -eq $n
        Add-Check "$n online from release" ([bool]$p -and $p.status -eq 'online' -and $p.cwd -eq $Release -and $p.restarts -eq 0) $(if ($p) { "$($p.status) restarts=$($p.restarts) release=$($p.flowEnv.FLOW_RELEASE_ID)" } else { 'absent' }) 'online, 0 restarts, this release'
        Add-Check "$n env hygiene" ([bool]$p -and @($p.secretLikeEnvKeys).Count -eq 0 -and @($p.envKeysOutsideAllowList).Count -eq 0 -and $p.flowEnv.NODE_ENV -eq 'production') $(if ($p) { "secretKeys=$(@($p.secretLikeEnvKeys).Count) [$($p.secretLikeEnvKeys -join ',')] outsideAllowList=$(@($p.envKeysOutsideAllowList).Count) [$($p.envKeysOutsideAllowList -join ',')]" } else { 'absent' }) 'no secret-like and no non-allow-listed keys in the PM2 env'
      }
      $w = $pm | Where-Object name -eq $wk
      Add-Check 'worker not running' (-not $w -or $w.status -ne 'online') $(if ($w) { $w.status } else { 'not registered' }) 'not running'
      $ls = Get-FlowListeners @($apiPort, $gwPort)
      $loop = @($ls | Where-Object { $_.address -notin '127.0.0.1', '::1' })
      Add-Check 'loopback-only listeners' ($ls.Count -ge 2 -and $loop.Count -eq 0) (($ls | ForEach-Object { "$($_.address):$($_.port)" }) -join ' ') "127.0.0.1:$apiPort 127.0.0.1:$gwPort"
      $base = "http://127.0.0.1:$gwPort"
      $hz = Invoke-FlowProbe "$base/api/health"
      Add-Check 'gateway /api/health' ($hz.status -eq 200 -and $hz.body -match '"status":"ok"') "$($hz.status)" '200 ok'
      $hd = Invoke-FlowProbe "http://127.0.0.1:$apiPort/health"
      Add-Check 'api /health (direct loopback)' ($hd.status -eq 200) "$($hd.status)" '200'
      $idx = Invoke-FlowProbe "$base/"
      $served = if ($idx.body) { [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($idx.body))) -replace '-', '' } else { '' }
      $file = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $Release 'apps\web\dist\index.html')).Hash
      Add-Check 'served index.html = release artifact' ($idx.status -eq 200 -and $served -eq $file) "$($idx.status) $($served.Substring(0, [Math]::Min(12, $served.Length)))" $file.Substring(0, 12)
      foreach ($route in '/today', '/appointments/new', '/calendar', '/groups', '/history', '/settings', '/admin') {
        $r = Invoke-FlowProbe "$base$route"
        Add-Check "SPA route $route" ($r.status -eq 200 -and $r.headers['Content-Type'] -match 'text/html') "$($r.status)" '200 html'
      }
      $asset = if ($idx.body -match '(/assets/[A-Za-z0-9._-]+\.js)') { $Matches[1] } else { $null }
      $a = if ($asset) { Invoke-FlowProbe "$base$asset" } else { $null }
      Add-Check 'static asset' ($a -and $a.status -eq 200) $(if ($a) { "$asset $($a.status)" } else { 'no asset reference' }) '200'
      foreach ($probe in @(
          @{ p = '/api/v1/me'; m = 'GET'; ok = @(401) },
          @{ p = '/api/v1/admin/health'; m = 'GET'; ok = @(401) },
          @{ p = '/api/v1/appointments'; m = 'GET'; ok = @(401) },
          @{ p = '/api/line/webhook'; m = 'POST'; ok = @(401, 503); body = '{"events":[]}' },
          @{ p = '/.env'; m = 'GET'; ok = @(404) },
          @{ p = '/src/main.tsx'; m = 'GET'; ok = @(404) },
          @{ p = '/@vite/client'; m = 'GET'; ok = @(404) },
          @{ p = '/dev/login'; m = 'GET'; ok = @(404) },
          @{ p = '/api/dev/session'; m = 'GET'; ok = @(404) },
          @{ p = '/release-manifest.json'; m = 'GET'; ok = @(404) },
          @{ p = '/apps/api/dist/server.js'; m = 'GET'; ok = @(404) })) {
        $r = Invoke-FlowProbe "$base$($probe.p)" $probe.m -Body $probe.body
        Add-Check "boundary $($probe.m) $($probe.p)" ($probe.ok -contains $r.status) "$($r.status)" ($probe.ok -join '/')
      }
      $cfg2 = Invoke-FlowProbe "$base/api/auth/config"
      Add-Check 'auth config (public, no secrets)' ($cfg2.status -eq 200 -and $cfg2.body -notmatch '(?i)secret|token|password|mysql://') "$($cfg2.status)" '200 without secrets'
      $st = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'deployment-state')
      $json = ($st.out | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
      Add-Check 'database control state' ($json.control.state -eq 'EMERGENCY_STOP') "deployment=$($json.deployment) control=$($json.control.state) owners=$($json.owners) deliveries=$(($json.deliveries | ConvertTo-Json -Compress))" 'EMERGENCY_STOP'
      $outLog = Join-Path $FlowLogs "$api-out.log"
      $status = if (Test-Path $outLog) { Get-Content $outLog -Tail 200 | Where-Object { $_ -match 'FLOW API integration status' } | Select-Object -Last 1 } else { $null }
      Add-Check 'API start-up identity (log)' ($status -match "`"deployment`":`"$Target`"" -and $status -match [regex]::Escape($manifest.releaseId) -and $status -match [regex]::Escape($cfg.db)) $(if ($status) { 'deployment, database and release logged' } else { 'no status line' }) "$Target / $($cfg.db) / $($manifest.releaseId)"
      $fail = @($results | Where-Object status -eq 'FAIL').Count
      $ev = Save-FlowEvidence "verify-$Target" ([ordered]@{ target = $Target; releaseId = $manifest.releaseId; commit = $manifest.commit; at = (Get-Date).ToString('o'); checks = $results })
      Write-FlowJournal 'verify' $(if ($fail) { 'FAIL' } else { 'PASS' }) $Target @{ releaseId = $manifest.releaseId; failed = $fail; evidence = $ev }
      Write-Host ("   {0} checks, {1} failed. Evidence: {2}" -f $results.Count, $fail, $ev)
      if ($fail) { exit 1 }
    }
    'promote' {
      Require-Confirm
      if ($Target -ne 'production') { throw 'promote applies to production only.' }
      $last = Get-FlowJournalState
      $v = $last["production/verify"]
      if (-not $v -or $v.status -ne 'PASS' -or $v.detail.releaseId -ne $manifest.releaseId) { throw 'promote requires a passing verify of this exact release.' }
      $cur = Join-Path $FlowRoot 'CURRENT_RELEASE.txt'
      $prev = if (Test-Path $cur) { (Get-Content $cur -TotalCount 1).Trim() } else { '(none - first deployment)' }
      if ($prev -ne $Release) {
        Set-Content -LiteralPath $cur -Value $Release -Encoding ASCII
        Add-Content -LiteralPath (Join-Path $FlowRoot 'deploys.log') -Value ("{0}  PROMOTE  {1}  (commit {2}; from {3})" -f (Get-Date -Format o), $Release, $manifest.commit, $prev)
      }
      Write-FlowJournal 'promote' 'PASS' $Target @{ releaseId = $manifest.releaseId; from = $prev }
      Write-Host "   CURRENT_RELEASE = $($manifest.releaseId)"
    }
    'persist' {
      # pm2 save rewrites the SHARED dump.pm2. Allowed only if the sole difference between the
      # current process list and the existing dump is FLOW api/gateway (never an active worker).
      Require-Confirm
      $dump = Join-Path $FlowPm2Home 'dump.pm2' # the dump the SYSTEM boot task resurrects
      $saved = if (Test-Path $dump) { @((& node (Join-Path $FlowScriptDir 'flow-pm2-list.mjs') --dump $dump) | ConvertFrom-Json | ForEach-Object { $_ }) } else { @() }
      $now = Get-FlowPm2
      $diff = @()
      foreach ($p in $now) {
        $o = $saved | Where-Object name -eq $p.name
        if ($p.name -in $api, $gw) { continue }
        if ($p.name -eq $wk -and $p.status -eq 'online') { $diff += "$wk is online (never persisted without approval)"; continue }
        if (-not $o) { $diff += "new unrelated process $($p.name)" }
        elseif ($o.status -ne $p.status) { $diff += "$($p.name): dump=$($o.status) now=$($p.status)" }
      }
      # The FLOW worker may be in the dump after an approved worker-persist; this save drops it
      # (the worker is stopped during a deploy); worker-persist is re-run after worker-start.
      foreach ($o in $saved) { if ($o.name -ne $wk -and -not ($now | Where-Object name -eq $o.name)) { $diff += "$($o.name) is in the dump but not running in PM2" } }
      if ($diff.Count) {
        Write-FlowJournal 'persist' 'BLOCKED' $Target @{ differences = $diff }
        Write-Host '   pm2 save would change the persisted state of other applications:' -ForegroundColor Yellow
        $diff | ForEach-Object { Write-Host "     - $_" -ForegroundColor Yellow }
        throw 'Not saving. Resolve with the owner (see differences) or persist FLOW separately.'
      }
      Copy-Item -LiteralPath $dump -Destination "$dump.flow-ep05-$(Get-Date -Format 'yyyyMMdd-HHmmss').bak"
      $r = Invoke-FlowPm2Mutation 'save' @('save')
      if ($r.code -ne 0) { throw 'pm2 save failed' }
      $after = @((& node (Join-Path $FlowScriptDir 'flow-pm2-list.mjs') --dump $dump) | ConvertFrom-Json | ForEach-Object { $_.name })
      $ok = ($after -contains $api) -and ($after -contains $gw) -and -not ($after -contains $wk)
      Add-Check 'PM2 persistence' $ok "dump contains $($after.Count) apps incl. $api, $gw; worker persisted: $($after -contains $wk)" 'FLOW api + gateway persisted, worker not'
      Write-FlowJournal 'persist' $(if ($ok) { 'PASS' } else { 'FAIL' }) $Target @{ apps = $after.Count }
    }
    'stop' {
      Require-Confirm
      foreach ($n in $wk, $gw, $api) {
        Assert-FlowName $n
        $p = Get-FlowPm2 | Where-Object name -eq $n
        if ($p) {
          if (-not ($p.cwd -like "$FlowReleases\*")) { throw "$n is not a FLOW release process. Not touching it." }
          $null = Invoke-FlowPm2Mutation "stop $n" @('stop', $n)
          $null = Invoke-FlowPm2Mutation "delete $n" @('delete', $n)
          Write-Host "   stopped and removed $n"
        }
      }
      Write-FlowJournal 'stop' 'PASS' $Target @{ releaseId = $manifest.releaseId }
    }
    'worker-start' {
      # Separately owner-approved activation stage (M). DISABLED only: the worker records due
      # reminders as "not sent (outbound disabled)"; it has no LINE client in this mode.
      Require-Confirm
      $mode = (@(Get-Content -LiteralPath $envFile) | Where-Object { $_ -match '^\s*FLOW_OUTBOUND_MODE\s*=' } | Select-Object -Last 1) -replace '^\s*FLOW_OUTBOUND_MODE\s*=\s*', ''
      if ($mode -and $mode.Trim() -ne 'DISABLED') { throw "configuration FLOW_OUTBOUND_MODE is '$mode'; worker-start only runs DISABLED." }
      $json = Get-FlowDeploymentState
      if ($json.control.state -ne 'EMERGENCY_STOP') { throw "persistent control is $($json.control.state); worker-start requires EMERGENCY_STOP." }
      $maxOff = Assert-FlowClock
      Add-Check 'worker gates' $true "control EMERGENCY_STOP, mode DISABLED, max |offset| $([math]::Round($maxOff,3)) s" 'EMERGENCY_STOP, DISABLED, |offset| < 1 s'
      $p = Start-FlowWorker 'DISABLED'
      $ok = [bool]$p -and $p.status -eq 'online'
      Add-Check 'worker start (DISABLED)' $ok $(if ($p) { "$($p.name)=$($p.status)/r$($p.restarts)" } else { 'absent' }) 'online'
      Write-FlowJournal 'worker-start' $(if ($ok) { 'PASS' } else { 'FAIL' }) $Target @{ releaseId = $manifest.releaseId; mode = 'DISABLED' }
      if (-not $ok) { throw 'worker did not come online (see FLOW logs).' }
    }
    'worker-verify' {
      Start-Sleep -Seconds 3
      $pm = Get-FlowPm2
      $p = $pm | Where-Object name -eq $wk
      Add-Check "$wk online from release" ([bool]$p -and $p.status -eq 'online' -and $p.cwd -eq $Release -and $p.restarts -eq 0) $(if ($p) { "$($p.status) restarts=$($p.restarts) release=$($p.flowEnv.FLOW_RELEASE_ID)" } else { 'absent' }) 'online, 0 restarts, this release'
      # PRODUCTION is accepted only as the approved worker-production launch of this release.
      $wp = (Get-FlowJournalState)["$Target/worker-production"]
      $wMode = if ($p) { $p.flowEnv.FLOW_OUTBOUND_MODE } else { '' }
      $prodOk = $wMode -eq 'PRODUCTION' -and $wp -and $wp.status -eq 'PASS' -and $wp.detail.releaseId -eq $manifest.releaseId -and $wp.detail.label -eq $p.flowEnv.FLOW_PRODUCTION_LABEL -and $wp.detail.until -eq $p.flowEnv.FLOW_PRODUCTION_UNTIL
      Add-Check "$wk env hygiene + mode" ([bool]$p -and @($p.secretLikeEnvKeys).Count -eq 0 -and @($p.envKeysOutsideAllowList).Count -eq 0 -and ($wMode -eq 'DISABLED' -or $prodOk)) $(if ($p) { "mode=$wMode secretKeys=$(@($p.secretLikeEnvKeys).Count) outsideAllowList=$(@($p.envKeysOutsideAllowList).Count)" } else { 'absent' }) 'DISABLED (or the approved PRODUCTION launch), clean environment'
      $wlog = Join-Path $FlowLogs "$wk-out.log"
      $started = if (Test-Path $wlog) { Get-Content $wlog -Tail 200 | Where-Object { $_ -match 'FLOW worker started' } | Select-Object -Last 1 } else { $null }
      $logOk = if ($wMode -eq 'PRODUCTION') { $started -match '"mode":"PRODUCTION"' -and $started -match '"liveTest":null' -and $started -match ('"label":"' + $p.flowEnv.FLOW_PRODUCTION_LABEL + '"') } else { $started -match '"mode":"DISABLED"' -and $started -match '"liveTest":null' }
      Add-Check 'worker start-up log' $logOk $(if ($started) { "started, mode $wMode, no live test" } else { 'no start line' }) ('mode ' + $wMode + ', liveTest null')
      $werr = Join-Path $FlowLogs "$wk-error.log"
      # Only lines written since this worker process started (earlier runs append to the same log).
      $since = if ($p -and $p.uptimeMs) { (Get-Date).ToUniversalTime().AddMilliseconds(-$p.uptimeMs - 5000) } else { [datetime]::MinValue }
      $errLines = if (Test-Path $werr) { @(Get-Content $werr -Tail 200 | Where-Object { $_ -match '"level":"(error|warn)"' -and $_ -match '"time":"([^"]+)"' -and ([datetime]::Parse($Matches[1]).ToUniversalTime() -ge $since) }) } else { @() }
      Add-Check 'worker errors' ($errLines.Count -eq 0) "$($errLines.Count) warning/error line(s)" 'none'
      $st = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'deployment-state')
      $json = ($st.out | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
      # In PRODUCTION the owner may have resumed delivery; otherwise it must be EMERGENCY_STOP.
      Add-Check 'database control state' ($json.control.state -eq 'EMERGENCY_STOP' -or ($wMode -eq 'PRODUCTION' -and $json.control.state -in 'RUNNING', 'PAUSED')) "control=$($json.control.state) deliveries=$(($json.deliveries | ConvertTo-Json -Compress))" $(if ($wMode -eq 'PRODUCTION') { 'any owner-set state' } else { 'EMERGENCY_STOP' })
      foreach ($n in $api, $gw) { $q = $pm | Where-Object name -eq $n; if ($q) { Add-Check "$n unaffected" ($q.status -eq 'online') "$($q.status)/r$($q.restarts)" 'online' } }
      $fail = @($results | Where-Object status -eq 'FAIL').Count
      $ev = Save-FlowEvidence "worker-verify-$Target" ([ordered]@{ target = $Target; releaseId = $manifest.releaseId; at = (Get-Date).ToString('o'); checks = $results })
      Write-FlowJournal 'worker-verify' $(if ($fail) { 'FAIL' } else { 'PASS' }) $Target @{ releaseId = $manifest.releaseId; failed = $fail; evidence = $ev }
      Write-Host ("   {0} checks, {1} failed. Evidence: {2}" -f $results.Count, $fail, $ev)
      if ($fail) { exit 1 }
    }
    'worker-stop' {
      Require-Confirm
      Stop-FlowWorker
      Write-FlowJournal 'worker-stop' 'PASS' $Target @{ releaseId = $manifest.releaseId }
    }
    'worker-canary' {
      # EP05 stage 4: ONE owner-approved, bounded LIVE_TEST canary. Every gate fails closed.
      Require-Confirm
      $expected = "Approve stage 4: canary $Session cap $Cap window $WindowMinutes"
      $phrase = ($Approval -replace '\s+', ' ').Trim()
      $okArgs = $Session -cmatch '^[a-z0-9-]{3,40}$' -and $Cap -ge 1 -and $Cap -le 3 -and $WindowMinutes -ge 5 -and $WindowMinutes -le 120 -and $Destination -match '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      Add-Check 'canary parameters' $okArgs "session=$Session cap=$Cap window=$WindowMinutes min destination=$Destination" 'session [a-z0-9-]{3,40}, cap 1-3, window 5-120 min, one FLOW destination id'
      Add-Check 'owner approval phrase' ($phrase -ceq $expected) "'$phrase'" "'$expected'"
      # A launch (PASS, or FAIL after a launch attempt) spends the label; a BLOCKED refusal changed nothing.
      $earlier = @(Get-FlowJournalEntries 'worker-canary' | Where-Object { $_.detail.session -eq $Session -and $_.status -in 'PASS', 'FAIL' })
      Add-Check 'session single-use (journal)' ($earlier.Count -eq 0) "$($earlier.Count) earlier canary launch(es) with this session" 'none'
      if ($Target -eq 'production') {
        $cur = Join-Path $FlowRoot 'CURRENT_RELEASE.txt'
        $curRel = if (Test-Path $cur) { (Get-Content $cur -TotalCount 1).Trim() } else { '' }
        $v = (Get-FlowJournalState)['production/verify']
        Add-Check 'promoted + verified release' ($curRel -eq $Release -and $v -and $v.status -eq 'PASS' -and $v.detail.releaseId -eq $manifest.releaseId) "current=$(Split-Path $curRel -Leaf) verify=$($v.status)/$($v.detail.releaseId)" $manifest.releaseId
      }
      $mode = (@(Get-Content -LiteralPath $envFile) | Where-Object { $_ -match '^\s*FLOW_OUTBOUND_MODE\s*=' } | Select-Object -Last 1) -replace '^\s*FLOW_OUTBOUND_MODE\s*=\s*', ''
      Add-Check 'configuration file mode' (-not $mode -or $mode.Trim() -eq 'DISABLED') "FLOW_OUTBOUND_MODE=$mode" 'DISABLED (the canary values come only from this step)'
      $pm = Get-FlowPm2
      $p = $pm | Where-Object name -eq $wk
      Add-Check 'current worker' (-not $p -or ($p.cwd -like "$FlowReleases\*" -and $p.flowEnv.FLOW_OUTBOUND_MODE -eq 'DISABLED')) $(if ($p) { "$($p.status) mode=$($p.flowEnv.FLOW_OUTBOUND_MODE)" } else { 'not registered' }) 'absent or DISABLED'
      foreach ($n in $api, $gw) { $q = $pm | Where-Object name -eq $n; Add-Check "$n online" ([bool]$q -and $q.status -eq 'online' -and $q.cwd -eq $Release) $(if ($q) { "$($q.status) release=$($q.flowEnv.FLOW_RELEASE_ID)" } else { 'absent' }) 'online from this release' }
      $clockOk = $true; $off = $null
      try { $off = Assert-FlowClock } catch { $clockOk = $false }
      Add-Check 'clock' $clockOk "max |offset| $(if ($null -ne $off) { [math]::Round($off, 3) } else { 'n/a' }) s" '< 1 s, W32Time running'
      if (@($results | Where-Object status -eq 'FAIL').Count) {
        Write-FlowJournal 'worker-canary' 'BLOCKED' $Target @{ releaseId = $manifest.releaseId; session = $Session; failed = @($results | Where-Object status -eq 'FAIL' | ForEach-Object { $_.check }) }
        throw 'Canary refused before any change (see FAIL lines).'
      }
      # The window counts from here; the preflight sees the same end instant the worker gets.
      $until = (Get-Date).ToUniversalTime().AddMinutes($WindowMinutes).ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
      $pf = Invoke-FlowAdminJson @('canary-preflight', '--destination', $Destination.ToLower(), '--session', $Session, '--cap', "$Cap", '--until', $until)
      $j = $pf.json
      Add-Check 'canary preflight (database + LINE)' ($pf.code -eq 0 -and $j -and $j.ok) $(if ($j) { "control=$($j.control) dest=$($j.destination.kind)/$($j.destination.status) ownersOwnChat=$($j.destination.ownersOwnChat) registry=$($j.destination.friendRegistry) friend=$($j.line.friend) remaining=$($j.line.remaining) dueInWindow=$($j.activeDueInWindow) sessionAttempts=$($j.sessionAttempts)$(if ($j.problems.Count) { ' :: ' + ($j.problems -join '; ') })" } else { "exit $($pf.code)" }) 'all gates pass'
      if (-not ($pf.code -eq 0 -and $j -and $j.ok)) {
        Write-FlowJournal 'worker-canary' 'BLOCKED' $Target @{ releaseId = $manifest.releaseId; session = $Session; problems = $(if ($j) { $j.problems } else { @("exit $($pf.code)") }) }
        throw 'Canary refused by the preflight (nothing changed).'
      }
      Stop-FlowWorker
      $canaryEnv = @{
        FLOW_LIVE_TEST_APPROVED     = "owner-approved:$($Target):$Session"
        FLOW_LIVE_TEST_SESSION      = $Session
        FLOW_LIVE_TEST_DESTINATIONS = $Destination.ToLower()
        FLOW_LIVE_TEST_CAP          = "$Cap"
        FLOW_LIVE_TEST_UNTIL        = $until
      }
      $p = $null
      try { $p = Start-FlowWorker 'LIVE_TEST' $canaryEnv } catch { Write-Host "   $($_.Exception.Message)" -ForegroundColor Yellow }
      $wlog = Join-Path $FlowLogs "$wk-out.log"
      $started = if (Test-Path $wlog) { Get-Content $wlog -Tail 100 | Where-Object { $_ -match 'FLOW worker started' } | Select-Object -Last 1 } else { $null }
      $liveOk = [bool]$p -and $p.status -eq 'online' -and $p.restarts -eq 0 -and -not $p.autorestart -and $p.flowEnv.FLOW_OUTBOUND_MODE -eq 'LIVE_TEST' -and $p.flowEnv.FLOW_LIVE_TEST_SESSION -eq $Session -and @($p.secretLikeEnvKeys).Count -eq 0 -and @($p.envKeysOutsideAllowList).Count -eq 0 -and $started -match '"mode":"LIVE_TEST"' -and $started -match "`"session`":`"$Session`"" -and $started -match "`"cap`":$Cap," -and $started -match '"destinations":1'
      Add-Check 'canary worker online' $liveOk $(if ($p) { "$($p.status)/r$($p.restarts) autorestart=$($p.autorestart) mode=$($p.flowEnv.FLOW_OUTBOUND_MODE) session=$($p.flowEnv.FLOW_LIVE_TEST_SESSION) until=$($p.flowEnv.FLOW_LIVE_TEST_UNTIL) log=$([bool]$started)" } else { 'not online (worker refused to start or exited)' }) "online LIVE_TEST, no auto-restart, session $Session, cap $Cap, 1 destination"
      $after = Get-FlowDeploymentState
      Add-Check 'delivery control unchanged' ($after.control.state -eq 'EMERGENCY_STOP') "control=$($after.control.state)" 'EMERGENCY_STOP (only the owner resumes it)'
      if (-not $liveOk -or $after.control.state -ne 'EMERGENCY_STOP') {
        Write-FlowJournal 'worker-canary' 'FAIL' $Target @{ releaseId = $manifest.releaseId; session = $Session; until = $until }
        $werr = Join-Path $FlowLogs "$wk-error.log"
        if (Test-Path $werr) { Write-Host '   last worker error lines:'; Get-Content $werr -Tail 5 | ForEach-Object { Write-Host "     $_" } }
        Stop-FlowCanary 'canary start failed'
        throw 'Canary worker did not start as approved; contained (EMERGENCY_STOP, worker DISABLED).'
      }
      $ev = Save-FlowEvidence "worker-canary-$Target" ([ordered]@{ target = $Target; releaseId = $manifest.releaseId; session = $Session; cap = $Cap; until = $until; destination = $Destination.ToLower(); approval = $phrase; preflight = $j; checks = $results })
      Write-FlowJournal 'worker-canary' 'PASS' $Target @{ releaseId = $manifest.releaseId; session = $Session; cap = $Cap; until = $until; destination = $Destination.ToLower(); startedAt = (Get-Date).ToUniversalTime().ToString('o'); evidence = $ev }
      Write-Host "   canary worker ready; window ends $until. Delivery is still EMERGENCY_STOP." -ForegroundColor Green
    }
    'worker-canary-watch' {
      # Follows the last approved canary of this target and contains it as soon as it is done.
      Require-Confirm
      $c = Get-FlowJournalEntries 'worker-canary' | Where-Object status -eq 'PASS' | Select-Object -Last 1
      if (-not $c) { throw 'No approved canary launch in the journal.' }
      $cs = $c.detail.session; $cd = $c.detail.destination; $ccap = [int]$c.detail.cap
      $cUntil = [datetime]::Parse($c.detail.until).ToUniversalTime()
      $since = ([datetime]::Parse($c.detail.startedAt).ToUniversalTime()).AddHours(-2).ToString('o')
      $why = $null; $last = ''; $nextPm2 = Get-Date
      while (-not $why) {
        $r = Invoke-FlowAdminJson @('canary-status', '--destination', $cd, '--session', $cs, '--since', $since)
        $sj = $r.json
        if ($sj) {
          $line = "control=$($sj.control) attempts=$($sj.session.attempts) inFlight=$($sj.session.inFlight) accepted=$($sj.session.accepted) byStatus=$(($sj.session.byStatus | ConvertTo-Json -Compress)) recent=$((@($sj.sinceDeliveries | ForEach-Object { "$($_.status)$(if ($_.toCanaryDestination) { '*' })" }) -join ','))"
          if ($line -ne $last) { Write-Host ("   {0:HH:mm:ss} {1}" -f (Get-Date), $line); $last = $line }
          if ($sj.session.attempts -ge $ccap -and $sj.session.inFlight -eq 0) { $why = "cap used ($($sj.session.attempts) attempt(s): $(($sj.session.byStatus | ConvertTo-Json -Compress)))" }
        }
        if (-not $why -and (Get-Date).ToUniversalTime() -ge $cUntil) { $why = 'approved window ended' }
        if (-not $why -and (Get-Date) -ge $nextPm2) {
          $wp = Get-FlowPm2 | Where-Object name -eq $wk
          if (-not $wp -or $wp.status -ne 'online' -or $wp.flowEnv.FLOW_LIVE_TEST_SESSION -ne $cs) { $why = "canary worker is no longer running ($(if ($wp) { "$($wp.status) mode=$($wp.flowEnv.FLOW_OUTBOUND_MODE)" } else { 'absent' }))" }
          $nextPm2 = (Get-Date).AddSeconds(30)
        }
        if (-not $why) { Start-Sleep -Seconds 3 }
      }
      Write-Host "   ending canary: $why" -ForegroundColor Cyan
      Stop-FlowCanary $why
    }
    'worker-canary-end' {
      Require-Confirm
      Stop-FlowCanary 'manual end'
    }
    'worker-production' {
      # EP05 internal beta: owner-approved PRODUCTION worker (production target only).
      Require-Confirm
      if ($Target -ne 'production') { throw 'worker-production exists only for the production target.' }
      $expected = "Approve production sending $Label budget $MonthlyBudget until $Until"
      $phrase = ($Approval -replace '\s+', ' ').Trim()
      $untilUtc = $null
      try { $untilUtc = [datetimeoffset]::ParseExact("$Until 23:59:59 +07:00", 'yyyy-MM-dd HH:mm:ss zzz', [Globalization.CultureInfo]::InvariantCulture).UtcDateTime } catch { $untilUtc = $null }
      $days = if ($untilUtc) { ($untilUtc - (Get-Date).ToUniversalTime()).TotalDays } else { -1 }
      $okArgs = $Label -cmatch '^[a-z0-9-]{3,24}$' -and $MonthlyBudget -ge 1 -and $MonthlyBudget -le 300 -and $SafetyReserve -ge 0 -and $SafetyReserve -le 150 -and ($MonthlyBudget + $SafetyReserve) -le 300 -and $HourlyLimit -ge 1 -and $HourlyLimit -le $DailyLimit -and $DailyLimit -le $MonthlyBudget -and $days -gt 0 -and $days -le 120
      Add-Check 'production parameters' $okArgs "label=$Label until=$Until ($([math]::Round($days,1)) days) budget=$MonthlyBudget reserve=$SafetyReserve hourly=$HourlyLimit daily=$DailyLimit" 'label [a-z0-9-]{3,24}; until within 120 days; 1 <= hourly <= daily <= budget; budget + reserve <= 300'
      Add-Check 'owner approval phrase' ($phrase -ceq $expected) "'$phrase'" "'$expected'"
      $cur = Join-Path $FlowRoot 'CURRENT_RELEASE.txt'
      $curRel = if (Test-Path $cur) { (Get-Content $cur -TotalCount 1).Trim() } else { '' }
      $v = (Get-FlowJournalState)['production/verify']
      Add-Check 'promoted + verified release' ($curRel -eq $Release -and $v -and $v.status -eq 'PASS' -and $v.detail.releaseId -eq $manifest.releaseId) "current=$(Split-Path $curRel -Leaf) verify=$($v.status)/$($v.detail.releaseId)" $manifest.releaseId
      $mode = (@(Get-Content -LiteralPath $envFile) | Where-Object { $_ -match '^\s*FLOW_OUTBOUND_MODE\s*=' } | Select-Object -Last 1) -replace '^\s*FLOW_OUTBOUND_MODE\s*=\s*', ''
      Add-Check 'configuration file mode' (-not $mode -or $mode.Trim() -eq 'DISABLED') "FLOW_OUTBOUND_MODE=$mode" 'DISABLED (the production values come only from this step)'
      $pm = Get-FlowPm2
      foreach ($n in $api, $gw) { $q = $pm | Where-Object name -eq $n; Add-Check "$n online" ([bool]$q -and $q.status -eq 'online' -and $q.cwd -eq $Release) $(if ($q) { "$($q.status) release=$($q.flowEnv.FLOW_RELEASE_ID)" } else { 'absent' }) 'online from this release' }
      $p = $pm | Where-Object name -eq $wk
      Add-Check 'current worker' (-not $p -or ($p.cwd -like "$FlowReleases\*" -and $p.flowEnv.FLOW_OUTBOUND_MODE -in 'DISABLED', 'PRODUCTION')) $(if ($p) { "$($p.status) mode=$($p.flowEnv.FLOW_OUTBOUND_MODE)" } else { 'not registered' }) 'absent, DISABLED or an earlier PRODUCTION launch (never a canary)'
      $clockOk = $true; $off = $null
      try { $off = Assert-FlowClock } catch { $clockOk = $false }
      Add-Check 'clock' $clockOk "max |offset| $(if ($null -ne $off) { [math]::Round($off, 3) } else { 'n/a' }) s" '< 1 s, W32Time running'
      if (@($results | Where-Object status -eq 'FAIL').Count) {
        Write-FlowJournal 'worker-production' 'BLOCKED' $Target @{ releaseId = $manifest.releaseId; label = $Label; failed = @($results | Where-Object status -eq 'FAIL' | ForEach-Object { $_.check }) }
        throw 'PRODUCTION refused before any change (see FAIL lines).'
      }
      $pf = Invoke-FlowAdminJson @('production-preflight', '--budget', "$MonthlyBudget", '--reserve', "$SafetyReserve", '--label', $Label)
      $j = $pf.json
      $pfText = if ($j) { "control=$($j.control) privateActive=$($j.destinations.privateActive) groupActive=$($j.destinations.groupActive) inFlight=$($j.deliveries.inFlight) LINE=$($j.line.used)/$($j.line.limit) monthUsed=$($j.monthUsed) cohort=$($j.cohort) forecast7d=$($j.forecast.privateMessages) busiestDay=$($j.forecast.busiestDay) problems=[$($j.problems -join '; ')] warnings=[$($j.warnings -join '; ')]" } else { "exit $($pf.code)" }
      Add-Check 'production preflight (database + LINE)' ($pf.code -eq 0 -and $j -and $j.ok) $pfText 'all gates pass'
      if (-not ($pf.code -eq 0 -and $j -and $j.ok)) {
        Write-FlowJournal 'worker-production' 'BLOCKED' $Target @{ releaseId = $manifest.releaseId; label = $Label; problems = $(if ($j) { $j.problems } else { @("exit $($pf.code)") }) }
        throw 'PRODUCTION refused by the preflight (nothing changed).'
      }
      Stop-FlowWorker
      $untilIso = $untilUtc.ToString('yyyy-MM-ddTHH:mm:ss.fffZ')
      $prodEnv = @{
        FLOW_PRODUCTION_APPROVED       = "owner-approved:production:$Label"
        FLOW_PRODUCTION_LABEL          = $Label
        FLOW_PRODUCTION_UNTIL          = $untilIso
        FLOW_PRODUCTION_MONTHLY_BUDGET = "$MonthlyBudget"
        FLOW_PRODUCTION_SAFETY_RESERVE = "$SafetyReserve"
        FLOW_PRODUCTION_HOURLY_LIMIT   = "$HourlyLimit"
        FLOW_PRODUCTION_DAILY_LIMIT    = "$DailyLimit"
      }
      $p = $null
      try { $p = Start-FlowWorker 'PRODUCTION' $prodEnv } catch { Write-Host "   $($_.Exception.Message)" -ForegroundColor Yellow }
      $wlog = Join-Path $FlowLogs "$wk-out.log"
      $started = if (Test-Path $wlog) { Get-Content $wlog -Tail 100 | Where-Object { $_ -match 'FLOW worker started' } | Select-Object -Last 1 } else { $null }
      $liveOk = [bool]$p -and $p.status -eq 'online' -and $p.restarts -eq 0 -and $p.autorestart -and $p.flowEnv.FLOW_OUTBOUND_MODE -eq 'PRODUCTION' -and $p.flowEnv.FLOW_PRODUCTION_LABEL -eq $Label -and @($p.secretLikeEnvKeys).Count -eq 0 -and @($p.envKeysOutsideAllowList).Count -eq 0 -and $started -match '"mode":"PRODUCTION"' -and $started -match ('"label":"' + $Label + '"') -and $started -match ('"monthlyBudget":' + $MonthlyBudget + ',')
      Add-Check 'production worker online' $liveOk $(if ($p) { "$($p.status)/r$($p.restarts) autorestart=$($p.autorestart) mode=$($p.flowEnv.FLOW_OUTBOUND_MODE) label=$($p.flowEnv.FLOW_PRODUCTION_LABEL) until=$($p.flowEnv.FLOW_PRODUCTION_UNTIL) log=$([bool]$started)" } else { 'not online (worker refused to start or exited)' }) "online PRODUCTION, auto-restart, label $Label"
      $after = Get-FlowDeploymentState
      Add-Check 'delivery control unchanged' ($after.control.state -eq 'EMERGENCY_STOP') "control=$($after.control.state)" 'EMERGENCY_STOP (only the owner resumes it)'
      if (-not $liveOk -or $after.control.state -ne 'EMERGENCY_STOP') {
        Write-FlowJournal 'worker-production' 'FAIL' $Target @{ releaseId = $manifest.releaseId; label = $Label; until = $untilIso }
        $werr = Join-Path $FlowLogs "$wk-error.log"
        if (Test-Path $werr) { Write-Host '   last worker error lines:'; Get-Content $werr -Tail 5 | ForEach-Object { Write-Host "     $_" } }
        Stop-FlowCanary 'production start failed' 'worker-production-end'
        throw 'PRODUCTION worker did not start as approved; contained (EMERGENCY_STOP, worker DISABLED).'
      }
      $ev = Save-FlowEvidence "worker-production-$Target" ([ordered]@{ target = $Target; releaseId = $manifest.releaseId; label = $Label; until = $untilIso; monthlyBudget = $MonthlyBudget; safetyReserve = $SafetyReserve; hourlyLimit = $HourlyLimit; dailyLimit = $DailyLimit; approval = $phrase; preflight = $j; checks = $results })
      Write-FlowJournal 'worker-production' 'PASS' $Target @{ releaseId = $manifest.releaseId; label = $Label; until = $untilIso; monthlyBudget = $MonthlyBudget; safetyReserve = $SafetyReserve; hourlyLimit = $HourlyLimit; dailyLimit = $DailyLimit; evidence = $ev }
      Write-Host "   PRODUCTION worker ready (approval until $untilIso). Delivery is still EMERGENCY_STOP: the owner resumes it from the Owner Console." -ForegroundColor Green
    }
    'worker-production-end' {
      Require-Confirm
      Stop-FlowCanary 'production end' 'worker-production-end'
    }
    'worker-persist' {
      # Startup persistence of the worker (reboot recovery). Owner-approved; never a canary.
      Require-Confirm
      if ($Target -ne 'production') { throw 'worker-persist exists only for the production target.' }
      $phrase = ($Approval -replace '\s+', ' ').Trim()
      Add-Check 'owner approval phrase' ($phrase -ceq 'Approve worker persistence') "'$phrase'" "'Approve worker persistence'"
      $now = Get-FlowPm2
      $p = $now | Where-Object name -eq $wk
      $js = Get-FlowJournalState
      $wp = $js['production/worker-production']
      $wv = $js['production/worker-verify']
      $wMode = if ($p) { $p.flowEnv.FLOW_OUTBOUND_MODE } else { '' }
      $modeOk = ($wMode -eq 'DISABLED' -and $wv -and $wv.status -eq 'PASS' -and $wv.detail.releaseId -eq $p.flowEnv.FLOW_RELEASE_ID) -or ($wMode -eq 'PRODUCTION' -and $wp -and $wp.status -eq 'PASS' -and $wp.detail.label -eq $p.flowEnv.FLOW_PRODUCTION_LABEL -and $wp.detail.until -eq $p.flowEnv.FLOW_PRODUCTION_UNTIL -and $wp.detail.releaseId -eq $p.flowEnv.FLOW_RELEASE_ID)
      Add-Check 'worker to persist' ([bool]$p -and $p.status -eq 'online' -and $p.cwd -eq $Release -and $p.autorestart -and $modeOk -and @($p.secretLikeEnvKeys).Count -eq 0 -and @($p.envKeysOutsideAllowList).Count -eq 0) $(if ($p) { "$($p.status) mode=$wMode release=$($p.flowEnv.FLOW_RELEASE_ID) autorestart=$($p.autorestart)" } else { 'absent' }) 'online from this release, verified DISABLED or approved PRODUCTION (never LIVE_TEST), clean env'
      $dump = Join-Path $FlowPm2Home 'dump.pm2'
      $saved = if (Test-Path $dump) { @((& node (Join-Path $FlowScriptDir 'flow-pm2-list.mjs') --dump $dump) | ConvertFrom-Json | ForEach-Object { $_ }) } else { @() }
      $diff = @()
      foreach ($q in $now) {
        if ($q.name -in $api, $gw, $wk) { continue }
        $o = $saved | Where-Object name -eq $q.name
        if (-not $o) { $diff += "new unrelated process $($q.name)" } elseif ($o.status -ne $q.status) { $diff += "$($q.name): dump=$($o.status) now=$($q.status)" }
      }
      foreach ($o in $saved) { if ($o.name -notin $api, $gw, $wk -and -not ($now | Where-Object name -eq $o.name)) { $diff += "$($o.name) is in the dump but not running in PM2" } }
      Add-Check 'unrelated applications unchanged' ($diff.Count -eq 0) $(if ($diff.Count) { $diff -join '; ' } else { 'no difference' }) 'pm2 save changes only FLOW entries'
      if (@($results | Where-Object status -eq 'FAIL').Count) {
        Write-FlowJournal 'worker-persist' 'BLOCKED' $Target @{ failed = @($results | Where-Object status -eq 'FAIL' | ForEach-Object { $_.check }) }
        throw 'Worker persistence refused (nothing changed).'
      }
      Copy-Item -LiteralPath $dump -Destination "$dump.flow-ep05-$(Get-Date -Format 'yyyyMMdd-HHmmss').bak"
      $r = Invoke-FlowPm2Mutation 'save (with worker)' @('save')
      if ($r.code -ne 0) { throw 'pm2 save failed' }
      $after = @((& node (Join-Path $FlowScriptDir 'flow-pm2-list.mjs') --dump $dump) | ConvertFrom-Json | ForEach-Object { $_ })
      $w = $after | Where-Object name -eq $wk
      $flowSecret = @($after | Where-Object { $_.name -like 'flow-*' } | ForEach-Object { @($_.secretLikeEnvKeys) }).Count
      $ok = (@($after.name) -contains $api) -and (@($after.name) -contains $gw) -and [bool]$w -and $w.mode -eq $wMode -and $flowSecret -eq 0
      Add-Check 'PM2 persistence (worker)' $ok "dump contains $($after.Count) apps incl. $api, $gw, $wk mode=$($w.mode) label=$($w.label) secretKeys=$flowSecret" "api, gateway and the $wMode worker persisted, no secrets"
      Write-FlowJournal 'worker-persist' $(if ($ok) { 'PASS' } else { 'FAIL' }) $Target @{ releaseId = $manifest.releaseId; mode = $wMode; label = $p.flowEnv.FLOW_PRODUCTION_LABEL; apps = $after.Count }
      if (-not $ok) { exit 1 }
    }
    default { throw "Unknown step: $s" }
  }
}
