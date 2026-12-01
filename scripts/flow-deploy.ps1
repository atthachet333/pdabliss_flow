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
    stop          stop + delete <prefix>-api / <prefix>-gateway by exact name (rehearsal cleanup /
                  production containment). Never touches other PM2 processes. Never runs pm2 save.
  Production additionally requires -Confirm production for migrate/start/stop.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('production', 'rehearsal')][string]$Target,
  [Parameter(Mandatory)][string]$Release,
  [Parameter(Mandatory)][string[]]$Step,
  [string]$Confirm = ''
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
      foreach ($o in $saved) { if (-not ($now | Where-Object name -eq $o.name)) { $diff += "$($o.name) is in the dump but not running in PM2" } }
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
      $st = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'deployment-state')
      $json = ($st.out | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
      if ($json.control.state -ne 'EMERGENCY_STOP') { throw "persistent control is $($json.control.state); worker-start requires EMERGENCY_STOP." }
      $samples = @(w32tm /stripchart /computer:time.windows.com /samples:3 /dataonly 2>$null | Where-Object { $_ -match ',\s*([+-]\d+\.\d+)s' } | ForEach-Object { [double]($_ -replace '^.*,\s*([+-]\d+\.\d+)s.*$', '$1') })
      $maxOff = if ($samples.Count) { ($samples | ForEach-Object { [math]::Abs($_) } | Measure-Object -Maximum).Maximum } else { $null }
      $w32 = Get-CimInstance Win32_Service -Filter "Name='W32Time'"
      if ($null -eq $maxOff -or $maxOff -ge 1 -or $w32.State -ne 'Running') { throw "time gate failed (max |offset| $maxOff s, W32Time $($w32.State)); worker not started." }
      Add-Check 'worker gates' $true "control EMERGENCY_STOP, mode DISABLED, max |offset| $([math]::Round($maxOff,3)) s" 'EMERGENCY_STOP, DISABLED, |offset| < 1 s'
      $pm = Get-FlowPm2
      $p = $pm | Where-Object name -eq $wk
      if ($p -and -not ($p.cwd -like "$FlowReleases\*")) { throw "PM2 name $wk is used by a non-FLOW process. Not touching it." }
      if ($p -and $p.status -eq 'online') { throw "$wk is already online; stop it first (worker-stop)." }
      if ($p) { Assert-FlowName $wk; $null = Invoke-FlowPm2Mutation "delete $wk" @('delete', $wk) }
      $env:FLOW_PM2_TARGET = $Target
      try {
        $r = Invoke-FlowPm2Mutation "register $wk" @('start', (Join-Path $Release 'deploy\ecosystem.config.cjs'), '--only', $wk)
        if ($r.code -ne 0) { throw 'pm2 start (register worker) failed' }
        $p = Get-FlowPm2 | Where-Object name -eq $wk
        if ($p -and $p.status -ne 'online') { $r = Invoke-FlowPm2Mutation "start $wk" @('restart', $wk); if ($r.code -ne 0) { throw 'pm2 restart (start worker) failed' } }
      } finally { Remove-Item Env:FLOW_PM2_TARGET -ErrorAction SilentlyContinue }
      Start-Sleep -Seconds 8
      $p = Get-FlowPm2 | Where-Object name -eq $wk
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
      Add-Check "$wk env hygiene + mode" ([bool]$p -and @($p.secretLikeEnvKeys).Count -eq 0 -and @($p.envKeysOutsideAllowList).Count -eq 0 -and $p.flowEnv.FLOW_OUTBOUND_MODE -eq 'DISABLED') $(if ($p) { "mode=$($p.flowEnv.FLOW_OUTBOUND_MODE) secretKeys=$(@($p.secretLikeEnvKeys).Count) outsideAllowList=$(@($p.envKeysOutsideAllowList).Count)" } else { 'absent' }) 'DISABLED, clean environment'
      $wlog = Join-Path $FlowLogs "$wk-out.log"
      $started = if (Test-Path $wlog) { Get-Content $wlog -Tail 200 | Where-Object { $_ -match 'FLOW worker started' } | Select-Object -Last 1 } else { $null }
      Add-Check 'worker start-up log' ($started -match '"mode":"DISABLED"' -and $started -match '"liveTest":null') $(if ($started) { 'started, mode DISABLED, no live test' } else { 'no start line' }) 'mode DISABLED, liveTest null'
      $werr = Join-Path $FlowLogs "$wk-error.log"
      $errLines = if (Test-Path $werr) { @(Get-Content $werr -Tail 50 | Where-Object { $_ -match '"level":"(error|warn)"' }) } else { @() }
      Add-Check 'worker errors' ($errLines.Count -eq 0) "$($errLines.Count) warning/error line(s)" 'none'
      $st = Invoke-FlowNode @('apps/api/dist/cli/flow-admin.js', 'deployment-state')
      $json = ($st.out | Where-Object { $_ -match '^\{' } | Select-Object -Last 1) | ConvertFrom-Json
      Add-Check 'database control state' ($json.control.state -eq 'EMERGENCY_STOP') "control=$($json.control.state) deliveries=$(($json.deliveries | ConvertTo-Json -Compress))" 'EMERGENCY_STOP'
      foreach ($n in $api, $gw) { $q = $pm | Where-Object name -eq $n; if ($q) { Add-Check "$n unaffected" ($q.status -eq 'online') "$($q.status)/r$($q.restarts)" 'online' } }
      $fail = @($results | Where-Object status -eq 'FAIL').Count
      $ev = Save-FlowEvidence "worker-verify-$Target" ([ordered]@{ target = $Target; releaseId = $manifest.releaseId; at = (Get-Date).ToString('o'); checks = $results })
      Write-FlowJournal 'worker-verify' $(if ($fail) { 'FAIL' } else { 'PASS' }) $Target @{ releaseId = $manifest.releaseId; failed = $fail; evidence = $ev }
      Write-Host ("   {0} checks, {1} failed. Evidence: {2}" -f $results.Count, $fail, $ev)
      if ($fail) { exit 1 }
    }
    'worker-stop' {
      Require-Confirm
      Assert-FlowName $wk
      $p = Get-FlowPm2 | Where-Object name -eq $wk
      if ($p) {
        if (-not ($p.cwd -like "$FlowReleases\*")) { throw "$wk is not a FLOW release process. Not touching it." }
        $null = Invoke-FlowPm2Mutation "stop $wk" @('stop', $wk)
        $null = Invoke-FlowPm2Mutation "delete $wk" @('delete', $wk)
        Write-Host "   stopped and removed $wk (graceful IPC shutdown)"
      } else { Write-Host "   $wk not registered (no change)" }
      Write-FlowJournal 'worker-stop' 'PASS' $Target @{ releaseId = $manifest.releaseId }
    }
    default { throw "Unknown step: $s" }
  }
}
