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

function Get-FlowPm2 {
  $ErrorActionPreference = 'Continue'
  $json = (& pm2 jlist 2>$null | & node (Join-Path $FlowScriptDir 'flow-pm2-list.mjs')) -join ''
  if (-not $json) { return @() }
  # PowerShell 5.1 emits a JSON array as ONE pipeline object; ForEach-Object unrolls it.
  return @($json | ConvertFrom-Json | ForEach-Object { $_ })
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

# PM2 CLI wrapper for scripts running with ErrorActionPreference=Stop: PM2 prints notices on
# stderr, which Windows PowerShell 5.1 would turn into terminating errors. Exit code is kept.
$FlowPm2 = { $ErrorActionPreference = 'Continue'; & pm2.cmd @args }
