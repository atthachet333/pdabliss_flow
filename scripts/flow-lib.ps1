# PDA BLISS FLOW - EP05 shared helpers for flow-*.ps1 (Windows PowerShell 5.1). Dot-source only.
# Every helper is read-only unless its name says otherwise. Nothing here prints secret values.

$FlowRoot = 'D:\S2A_PROJECT\PDA_BLISS_FLOW'
$FlowReleases = Join-Path $FlowRoot 'releases'
$FlowShared = Join-Path $FlowRoot 'shared'
$FlowLogs = Join-Path $FlowRoot 'logs'
$FlowEvidence = Join-Path $FlowShared 'evidence'
$FlowJournal = Join-Path $FlowShared 'deploy-journal.jsonl'
$FlowSecretBase = Join-Path $env:USERPROFILE '.pdabliss\flow'
$FlowBackupRoot = 'D:\S2A_BACKUP\PDA_BLISS_FLOW'
$FlowPinnedNpm = 'npm@11.21.3'
$FlowTargets = @{
  production = @{ prefix = 'flow'; api = 6768; gateway = 6769; db = 'pdabliss_flow' }
  rehearsal  = @{ prefix = 'flow-reh'; api = 36768; gateway = 36769; db = 'pdabliss_flow_rehearsal' }
}
$FlowScriptDir = $PSScriptRoot

function Initialize-FlowDirs {
  foreach ($d in $FlowRoot, $FlowReleases, $FlowShared, $FlowLogs, $FlowEvidence) {
    if (-not (Test-Path -LiteralPath $d)) { New-Item -ItemType Directory -Path $d -Force | Out-Null }
  }
}

# Append-only journal (JSON Lines). Resume = last status per phase/target.
function Write-FlowJournal([string]$Phase, [string]$Status, [string]$Target = '', $Detail = $null) {
  Initialize-FlowDirs
  $o = [ordered]@{ at = (Get-Date).ToString('o'); phase = $Phase; target = $Target; status = $Status; detail = $Detail }
  Add-Content -LiteralPath $FlowJournal -Value ($o | ConvertTo-Json -Compress -Depth 6) -Encoding UTF8
}
function Get-FlowJournalState {
  $state = @{}
  if (Test-Path -LiteralPath $FlowJournal) {
    foreach ($line in Get-Content -LiteralPath $FlowJournal -Encoding UTF8) {
      if (-not $line.Trim()) { continue }
      $e = $line | ConvertFrom-Json
      $state["$($e.target)/$($e.phase)"] = $e
    }
  }
  return $state
}

function Save-FlowEvidence([string]$Name, $Object) {
  Initialize-FlowDirs
  $p = Join-Path $FlowEvidence ("{0}-{1}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $Name)
  $json = if ($Object -is [string]) { $Object } else { $Object | ConvertTo-Json -Depth 8 }
  [IO.File]::WriteAllText($p, $json, (New-Object Text.UTF8Encoding($false)))
  return $p
}

# ------------------------------------------------------------------ shared PM2 daemon (EP05)
# Verified on S2A-SERVER (2026-12-01, docs/EP05-PM2-DAEMON.md):
#  - The shared daemon is started at boot by the SYSTEM task 'PM2 Auto Resurrect Boot' with the
#    PM2_HOME below, so it and every app it supervises run as NT AUTHORITY\SYSTEM.
#  - On Windows PM2 ignores PM2_HOME for its sockets: \\.\pipe\rpc.sock and \\.\pipe\pub.sock are
#    machine-global. Their DACL gives write access only to SYSTEM and Administrators.
#  - A NON-ELEVATED pm2 call therefore cannot reach the daemon, concludes "no daemon", spawns a new
#    one as the caller, which cannot bind the pipes and stays behind as an inert orphan that has
#    overwritten pm2.pid. That is exactly how the second daemon of 2026-11-22 appeared.
# So every FLOW PM2 call (read or write): pins PM2_HOME and the exact pm2.cmd, requires an elevated
# caller, requires both pipes to be served by ONE positively identified Daemon.js, never relies on
# pm2.pid, and after the call re-checks that the serving daemon is the same and no daemon was added.
$FlowPm2Home = 'C:\Users\This PC\.pm2'
$FlowPm2Cmd = 'C:\Users\This PC\AppData\Roaming\npm\pm2.cmd'
$FlowPm2Pipes = @('\\.\pipe\rpc.sock', '\\.\pipe\pub.sock')

function Initialize-FlowPipeProbe {
  if ('FlowPipeProbe' -as [type]) { return }
  Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class FlowPipeProbe {
  [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr CreateFileW(string n, uint a, uint s, IntPtr sa, uint c, uint f, IntPtr t);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetNamedPipeServerProcessId(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool i, int pid);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetTokenInformation(IntPtr t, int c, out int v, int l, out int r);
  // Server process of a named pipe. Opens a READ-ONLY client handle (Everyone may read) and closes it
  // at once, like a PM2 CLI connect. Returns the pid, or -(Win32 error) when the pipe cannot be opened.
  public static long ServerPid(string name) {
    IntPtr h = CreateFileW(name, 0x80000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (h == new IntPtr(-1)) return -Marshal.GetLastWin32Error();
    try { uint pid; return GetNamedPipeServerProcessId(h, out pid) ? (long)pid : -Marshal.GetLastWin32Error(); }
    finally { CloseHandle(h); }
  }
  // Token elevation type of a process: 1 default (no split token, e.g. SYSTEM), 2 full, 3 limited; -1 unknown.
  public static int ElevationType(int pid) {
    IntPtr p = OpenProcess(0x1000, false, pid); if (p == IntPtr.Zero) return -1;
    try { IntPtr t; if (!OpenProcessToken(p, 0x0008, out t)) return -1;
      try { int v, r; return GetTokenInformation(t, 18, out v, 4, out r) ? v : -1; } finally { CloseHandle(t); } }
    finally { CloseHandle(p); }
  }
}
'@
}

# READ-ONLY. Never runs the pm2 CLI. Verdict ROUTABLE only when a pm2 call from this shell provably
# reaches exactly one daemon; otherwise BLOCKED with reasons.
function Get-FlowPm2DaemonState([int]$Probes = 3) {
  Initialize-FlowPipeProbe
  $reasons = [Collections.Generic.List[string]]::new()
  $me = [Security.Principal.WindowsIdentity]::GetCurrent()
  $elevated = ([Security.Principal.WindowsPrincipal]$me).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $elevated) { $reasons.Add('caller is not elevated: the shared pipes grant write only to SYSTEM/Administrators, so a pm2 call from here would spawn an orphan daemon instead of reaching the shared one') }
  if (-not (Test-Path -LiteralPath $FlowPm2Cmd)) { $reasons.Add("pm2 executable missing: $FlowPm2Cmd") }
  if (-not (Test-Path -LiteralPath (Join-Path $FlowPm2Home 'dump.pm2'))) { $reasons.Add("PM2_HOME has no dump.pm2: $FlowPm2Home") }

  $all = @(Get-CimInstance Win32_Process)
  $daemons = @($all | Where-Object { $_.Name -eq 'node.exe' -and $_.CommandLine -match 'pm2[\\/]lib[\\/]Daemon\.js' } | ForEach-Object {
      $d = $_
      $o = Invoke-CimMethod -InputObject $d -MethodName GetOwner -ErrorAction SilentlyContinue
      [pscustomobject][ordered]@{
        pid         = [int]$d.ProcessId
        owner       = $(if ($o -and $o.User) { "$($o.Domain)\$($o.User)" } else { 'unknown' })
        session     = [int]$d.SessionId
        elevation   = [FlowPipeProbe]::ElevationType([int]$d.ProcessId)
        created     = $(if ($d.CreationDate) { $d.CreationDate.ToString('o') } else { $null })
        appChildren = @($all | Where-Object { $_.ParentProcessId -eq $d.ProcessId -and $_.Name -ne 'conhost.exe' }).Count
        executable  = $d.ExecutablePath
      }
    })

  $pipes = @(foreach ($p in $FlowPm2Pipes) {
      $seen = @(1..$Probes | ForEach-Object { [FlowPipeProbe]::ServerPid($p) } | Sort-Object -Unique)
      [pscustomobject][ordered]@{ pipe = $p; serverPids = $seen }
    })
  $serverPids = @($pipes | ForEach-Object { $_.serverPids } | Sort-Object -Unique)
  $serverPid = $null
  if (@($serverPids | Where-Object { $_ -le 0 }).Count) { $reasons.Add("pipe not served: $(($pipes | ForEach-Object { "$($_.pipe)=$($_.serverPids -join '/')" }) -join ' ')") }
  elseif ($serverPids.Count -ne 1) { $reasons.Add("pipes are served by more than one process: $($serverPids -join ', ')") }
  else {
    $serverPid = [int]$serverPids[0]
    if (-not ($daemons | Where-Object pid -eq $serverPid)) { $reasons.Add("pipe server pid $serverPid is not a PM2 Daemon.js process") }
  }
  $orphans = @($daemons | Where-Object { $_.pid -ne $serverPid })
  foreach ($o in $orphans) {
    if ($o.appChildren -gt 0) { $reasons.Add("daemon $($o.pid) does not serve the pipes but supervises $($o.appChildren) process(es): application ownership is ambiguous") }
  }

  $pidFile = Join-Path $FlowPm2Home 'pm2.pid'
  $pidValue = if (Test-Path -LiteralPath $pidFile) { (Get-Content -LiteralPath $pidFile -Raw).Trim() } else { $null }
  return [pscustomobject][ordered]@{
    at             = (Get-Date).ToString('o')
    verdict        = $(if ($reasons.Count) { 'BLOCKED' } else { 'ROUTABLE' })
    reasons        = @($reasons)
    callerElevated = $elevated
    pm2Home        = $FlowPm2Home
    pm2Cmd         = $FlowPm2Cmd
    serverPid      = $serverPid
    pipes          = $pipes
    daemons        = $daemons
    orphanDaemons  = @($orphans | ForEach-Object { $_.pid })
    pidFile        = [ordered]@{ value = $pidValue; alive = [bool]($pidValue -and ($daemons | Where-Object { "$($_.pid)" -eq $pidValue })); isPipeServer = ("$serverPid" -eq $pidValue) }
  }
}

function Assert-FlowPm2Routable {
  $s = Get-FlowPm2DaemonState
  if ($s.verdict -ne 'ROUTABLE') { throw "PM2 is not safely addressable from this shell; no pm2 command was run. $($s.reasons -join ' | ')" }
  return $s
}

# The ONLY environment the pm2 CLI ever sees. PM2 7.0.4 ignores `filter_env: true` (Common.js:182
# tests `filter_env.length`, undefined for a boolean) and copies the CLI's whole environment into
# every started app and, on `pm2 save`, into the shared dump.pm2. The caller's shell may carry
# session tokens, so the CLI is started with a cleared environment: this allow-list + PM2_HOME.
$FlowPm2EnvAllow = @('SystemRoot', 'SystemDrive', 'windir', 'Path', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA',
  'LOCALAPPDATA', 'HOMEDRIVE', 'HOMEPATH', 'COMPUTERNAME', 'USERNAME', 'USERDOMAIN', 'ProgramFiles', 'ProgramData',
  'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS', 'ComSpec', 'FLOW_PM2_TARGET', 'FLOW_PM2_START_WORKER',
  # Non-secret bounded-canary values; set only inside flow-deploy.ps1 -Step worker-canary.
  'FLOW_LIVE_TEST_APPROVED', 'FLOW_LIVE_TEST_SESSION', 'FLOW_LIVE_TEST_DESTINATIONS', 'FLOW_LIVE_TEST_CAP', 'FLOW_LIVE_TEST_UNTIL',
  # Non-secret production-approval values (EP05 internal beta); set only inside -Step worker-production.
  'FLOW_PRODUCTION_APPROVED', 'FLOW_PRODUCTION_LABEL', 'FLOW_PRODUCTION_UNTIL', 'FLOW_PRODUCTION_MONTHLY_BUDGET',
  'FLOW_PRODUCTION_SAFETY_RESERVE', 'FLOW_PRODUCTION_HOURLY_LIMIT', 'FLOW_PRODUCTION_DAILY_LIMIT')

# Runs the exact pm2.cmd with the pinned PM2_HOME and the allow-listed environment. Returns stdout
# and stderr lines; leaves the exit code in $LASTEXITCODE. Callers use Get-FlowPm2 / Invoke-FlowPm2Mutation.
function Invoke-FlowPm2Cli([string[]]$Pm2Args) {
  $quoted = @($Pm2Args | ForEach-Object { if ($_ -match '[\s"]') { '"' + ($_ -replace '"', '\"') + '"' } else { $_ } }) -join ' '
  $psi = New-Object Diagnostics.ProcessStartInfo ([Environment]::GetEnvironmentVariable('ComSpec'))
  $psi.Arguments = "/d /s /c `"`"$FlowPm2Cmd`" $quoted`""
  $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
  $psi.EnvironmentVariables.Clear()
  foreach ($k in $FlowPm2EnvAllow) { $v = [Environment]::GetEnvironmentVariable($k); if ($v) { $psi.EnvironmentVariables[$k] = $v } }
  $psi.EnvironmentVariables['PM2_HOME'] = $FlowPm2Home
  $proc = [Diagnostics.Process]::Start($psi)
  $so = $proc.StandardOutput.ReadToEndAsync(); $se = $proc.StandardError.ReadToEndAsync()
  $proc.WaitForExit()
  $global:LASTEXITCODE = $proc.ExitCode
  return @(($so.Result -split "`r?`n") + ($se.Result -split "`r?`n") | Where-Object { $_ -ne '' })
}

function Assert-FlowPm2Unchanged($Before, [string]$Operation) {
  $after = Get-FlowPm2DaemonState
  $added = @($after.daemons | Where-Object { @($Before.daemons | ForEach-Object { $_.pid }) -notcontains $_.pid } | ForEach-Object { $_.pid })
  if ($after.serverPid -ne $Before.serverPid -or $added.Count) {
    Write-FlowJournal 'pm2-daemon' 'FAIL' '' @{ operation = $Operation; serverBefore = $Before.serverPid; serverAfter = $after.serverPid; addedDaemons = $added }
    throw "PM2 daemon changed during '$Operation' (serving pid $($Before.serverPid) -> $($after.serverPid); new daemon pids: $($added -join ',')). Stop and investigate; do not retry."
  }
}

# Sanitized inventory from the shared daemon (no environment values). Read-only.
function Get-FlowPm2 {
  $ErrorActionPreference = 'Continue'
  $before = Assert-FlowPm2Routable
  $raw = @(Invoke-FlowPm2Cli @('jlist'))
  $json = (($raw | Where-Object { $_ -match '^\s*\[' } | Select-Object -Last 1) | & node (Join-Path $FlowScriptDir 'flow-pm2-list.mjs')) -join ''
  Assert-FlowPm2Unchanged $before 'jlist'
  if (-not $json) { return @() }
  # PowerShell 5.1 emits a JSON array as ONE pipeline object; ForEach-Object unrolls it.
  return @($json | ConvertFrom-Json | ForEach-Object { $_ })
}

# The ONLY way FLOW scripts change PM2 state. Output is captured (never echoed: it can be long);
# the exit code is returned and also left in $LASTEXITCODE.
function Invoke-FlowPm2Mutation([string]$Operation, [string[]]$Pm2Args) {
  $before = Assert-FlowPm2Routable
  $out = @(Invoke-FlowPm2Cli $Pm2Args)
  $code = $LASTEXITCODE
  Assert-FlowPm2Unchanged $before $Operation
  $global:LASTEXITCODE = $code
  return [pscustomobject]@{ code = $code; out = $out; daemonPid = $before.serverPid }
}

function Get-FlowListeners([int[]]$Ports) {
  $procs = @{}; Get-Process | ForEach-Object { $procs[$_.Id] = $_.ProcessName }
  @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $Ports -contains $_.LocalPort } |
    Select-Object LocalAddress, LocalPort, OwningProcess -Unique |
    ForEach-Object { [pscustomobject]@{ address = $_.LocalAddress; port = $_.LocalPort; pid = $_.OwningProcess; process = $procs[[int]$_.OwningProcess] } })
}

# HTTP probe that never throws; returns status code (0 = no response) and a few safe headers.
function Invoke-FlowProbe([string]$Url, [string]$Method = 'GET', [int]$TimeoutSec = 10, [string]$Body = $null) {
  try {
    $req = [Net.HttpWebRequest]::Create($Url)
    $req.Method = $Method; $req.Timeout = $TimeoutSec * 1000; $req.AllowAutoRedirect = $false
    if ($Body) {
      $bytes = [Text.Encoding]::UTF8.GetBytes($Body); $req.ContentType = 'application/json'; $req.ContentLength = $bytes.Length
      $s = $req.GetRequestStream(); $s.Write($bytes, 0, $bytes.Length); $s.Close()
    }
    $resp = $req.GetResponse()
  } catch [Net.WebException] {
    $resp = $_.Exception.Response
    if (-not $resp) { return [pscustomobject]@{ url = $Url; status = 0; error = $_.Exception.Status.ToString() } }
  }
  try {
    $reader = New-Object IO.StreamReader($resp.GetResponseStream())
    $text = $reader.ReadToEnd(); $reader.Close()
    $h = @{}; foreach ($k in 'Content-Type', 'Strict-Transport-Security', 'Content-Security-Policy', 'X-Content-Type-Options', 'X-Frame-Options', 'Referrer-Policy', 'Cache-Control', 'Server', 'Set-Cookie') { if ($resp.Headers[$k]) { $h[$k] = $resp.Headers[$k] } }
    return [pscustomobject]@{ url = $Url; status = [int]$resp.StatusCode; headers = $h; length = $text.Length; body = $(if ($text.Length -le 262144) { $text } else { $text.Substring(0, 262144) }) }
  } finally { $resp.Close() }
}

function Get-FlowTunnelIngress {
  $r = @()
  foreach ($port in 20241, 20242) {
    try {
      $c = Invoke-RestMethod "http://127.0.0.1:$port/config" -TimeoutSec 5
      $r += [pscustomobject]@{ metricsPort = $port; version = $c.version; ingress = @($c.config.ingress | ForEach-Object { [pscustomobject]@{ hostname = $_.hostname; service = $_.service } }) }
    } catch { $r += [pscustomobject]@{ metricsPort = $port; version = $null; ingress = @(); error = 'unreachable' } }
  }
  return $r
}

function Get-FlowManifest([string]$ReleaseDir) {
  $p = Join-Path $ReleaseDir 'release-manifest.json'
  if (-not (Test-Path -LiteralPath $p)) { return $null }
  return Get-Content -LiteralPath $p -Raw -Encoding UTF8 | ConvertFrom-Json
}

# Digests of build trees in a release (relative dirs), via scripts/flow-tree-digest.mjs.
$FlowArtifactDirs = @('apps/web/dist', 'apps/api/dist', 'apps/worker/dist', 'packages/shared/dist')
function Get-FlowArtifactDigests([string]$ReleaseDir) {
  $ErrorActionPreference = 'Continue'
  Push-Location -LiteralPath $ReleaseDir
  try { return (& node (Join-Path $ReleaseDir 'scripts\flow-tree-digest.mjs') @FlowArtifactDirs) | ConvertFrom-Json }
  finally { Pop-Location }
}

function Assert-FlowName([string]$Name) {
  if ($Name -notmatch '^flow-(reh-)?(api|gateway|worker)$') { throw "Refusing to act on a non-FLOW PM2 process name: $Name" }
}
