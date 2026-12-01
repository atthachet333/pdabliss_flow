<#
  PDA BLISS FLOW - EP05 containment and rollback (Windows PowerShell 5.1). FLOW-only.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-rollback.ps1 -Mode contain   -Confirm production
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-rollback.ps1 -Mode release   -Confirm production [-To <release dir>]
      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-rollback.ps1 -Mode unexpose  -Confirm production

  contain  : persistent EMERGENCY_STOP (verified from the database), then stop flow-worker only.
             API/gateway keep serving so the owner can inspect. Already transmitted LINE requests
             cannot be recalled.
  release  : contain, then run API + gateway from the previous identified release (or -To), only
             after its migration inventory is verified to be a prefix of the database ledger;
             CURRENT_RELEASE.txt and deploys.log are updated. The worker stays stopped.
  unexpose : first-deployment rollback: contain, then stop and remove flow-api + flow-gateway
             (the public route then answers 502; remove the hostname in Cloudflare if required).
             Database, backups and evidence are preserved.
  Never: pm2 restart all / delete all / kill / save of other apps, database restore or repoint,
  shared tunnel changes. Database recovery is a separate, owner-approved procedure.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('contain', 'release', 'unexpose')][string]$Mode,
  [Parameter(Mandatory)][string]$Confirm,
  [string]$To = ''
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'flow-lib.ps1')
if ($Confirm -ne 'production') { throw 'Requires -Confirm production.' }
$current = (Get-Content -LiteralPath (Join-Path $FlowRoot 'CURRENT_RELEASE.txt') -TotalCount 1).Trim()
$envFile = Join-Path $FlowSecretBase 'production\production.env'

function Invoke-Admin([string[]]$a, [string]$Release) {
  $ErrorActionPreference = 'Continue' # PS 5.1: native stderr must not abort; exit codes decide
  $env:NODE_ENV = 'production'; $env:FLOW_ENV_FILE = $envFile
  Push-Location -LiteralPath $Release
  try { $o = & node apps/api/dist/cli/flow-admin.js @a 2>&1 | ForEach-Object { "$_" }; return [pscustomobject]@{ code = $LASTEXITCODE; out = $o } }
  finally { Pop-Location; Remove-Item Env:NODE_ENV, Env:FLOW_ENV_FILE -ErrorAction SilentlyContinue }
}

# 1. containment (every mode)
$r = Invoke-Admin @('emergency-stop', '--confirm') $current
$r.out | ForEach-Object { Write-Host "   $_" }
$s = Invoke-Admin @('control-status') $current
if (($s.out -join ' ') -notmatch 'control EMERGENCY_STOP') { Write-Host 'WARNING: EMERGENCY_STOP could not be verified from the database.' -ForegroundColor Red }
# The database EMERGENCY_STOP above is the primary containment layer and never depends on PM2.
# PM2 is only touched when the shared daemon is positively addressable (elevated shell, one daemon).
try { $w = Get-FlowPm2 | Where-Object name -eq 'flow-worker' }
catch {
  Write-Host "PM2 NOT TOUCHED: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host 'Re-run this script from an elevated PowerShell (Run as administrator). The database stop above stands.' -ForegroundColor Red
  Write-FlowJournal 'rollback-contain' 'BLOCKED' 'production' @{ control = ($s.out -join ' '); pm2 = $_.Exception.Message }
  exit 1
}
if ($w -and $w.status -eq 'online') { $null = Invoke-FlowPm2Mutation 'stop flow-worker' @('stop', 'flow-worker'); Write-Host '   flow-worker stopped (graceful IPC shutdown)' }
Write-FlowJournal 'rollback-contain' 'PASS' 'production' @{ control = ($s.out -join ' ') }
if ($Mode -eq 'contain') { exit 0 }

if ($Mode -eq 'unexpose') {
  foreach ($n in 'flow-gateway', 'flow-api') {
    $p = Get-FlowPm2 | Where-Object name -eq $n
    if ($p) {
      if (-not ($p.cwd -like "$FlowReleases\*")) { throw "$n is not a FLOW release process. Not touching it." }
      $null = Invoke-FlowPm2Mutation "stop $n" @('stop', $n); $null = Invoke-FlowPm2Mutation "delete $n" @('delete', $n)
      Write-Host "   $n stopped and removed"
    }
  }
  Write-FlowJournal 'rollback-unexpose' 'PASS' 'production' @{ release = $current }
  Write-Host 'FLOW API and gateway are stopped. Public route answers 502. Database and evidence preserved.' -ForegroundColor Yellow
  exit 0
}

# release rollback
$prev = if ($To) { (Resolve-Path -LiteralPath $To).Path } else {
  $line = Get-Content -LiteralPath (Join-Path $FlowRoot 'deploys.log') | Where-Object { $_ -match 'PROMOTE' } | Select-Object -Last 2 | Select-Object -First 1
  if ($line -match 'from (\S+)') { $Matches[1] } else { $null }
}
if (-not $prev -or $prev -eq $current -or -not (Get-FlowManifest $prev)) { throw 'No previous identified release to roll back to (first deployment: use -Mode unexpose).' }
$m = Get-FlowManifest $prev
$env:FLOW_ENV_FILE = $envFile
Push-Location -LiteralPath $prev
$raw = (node scripts/flow-migrate.mjs status --target production 2>$null) -join "`n"
Pop-Location; Remove-Item Env:FLOW_ENV_FILE -ErrorAction SilentlyContinue
$st = $raw.Substring($raw.IndexOf('{')) | ConvertFrom-Json
if (@($st.before.unknown).Count -gt 0) { throw "The database has migrations the previous release does not know ($($st.before.unknown -join ', ')). Schema rollback needs a reviewed, owner-approved plan; not switching." }
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'flow-deploy.ps1') -Target production -Release $prev -Step identity, start, verify -Confirm production
if ($LASTEXITCODE -ne 0) { throw 'Previous release did not verify. FLOW remains contained.' }
Set-Content -LiteralPath (Join-Path $FlowRoot 'CURRENT_RELEASE.txt') -Value $prev -Encoding ASCII
Add-Content -LiteralPath (Join-Path $FlowRoot 'deploys.log') -Value ("{0}  ROLLBACK  {1} (commit {2}; from {3})" -f (Get-Date -Format o), $prev, $m.commit, $current)
Write-FlowJournal 'rollback-release' 'PASS' 'production' @{ to = $m.releaseId; from = (Split-Path -Leaf $current) }
