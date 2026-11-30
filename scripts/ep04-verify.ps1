#Requires -Version 7.0
[CmdletBinding()]
param(
  [string]$PlaywrightModule = $env:FLOW_QA_PLAYWRIGHT,
  [switch]$Growth,
  [switch]$Maximum,
  [ValidatePattern('^ep04(?:-[a-z]+)*$')][string]$EvidenceName = 'ep04'
)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath (Join-Path $PSScriptRoot '..')
$evidence = Join-Path (Get-Location) ".qa\$EvidenceName"
$env:FLOW_QA_EVIDENCE_DIR = $evidence
New-Item -ItemType Directory -Path $evidence -Force | Out-Null
$report = Join-Path $evidence 'quality-gates.txt'
$hostStart = (Get-Date).ToUniversalTime().ToString('o')
Set-Content -LiteralPath $report -Value "EP04 verification UTC $hostStart"
$script:failures = 0
$script:blocked = 0

function Result([string]$Name, [string]$Status, [string]$Detail) {
  $line = "$Status $Name | $Detail"
  Add-Content -LiteralPath $report -Value $line
  Write-Output $line
  if ($Status -eq 'FAIL') { $script:failures++ }
  if ($Status -eq 'BLOCKED') { $script:blocked++ }
}

function Check([string]$Name, [scriptblock]$Action) {
  $log = Join-Path $evidence "$Name.log"
  try {
    $global:LASTEXITCODE = 0
    & $Action *> $log
    if ($LASTEXITCODE -ne 0) { throw 'Gate command returned nonzero.' }
    Result $Name 'PASS' "Logs in .qa/$EvidenceName/$Name.log"
  } catch {
    Add-Content -LiteralPath $log -Value "Gate error type: $($_.Exception.GetType().Name)"
    Result $Name 'FAIL' "See .qa/$EvidenceName/$Name.log"
  }
}

$testGuard = $false
try {
  $null = & node scripts/db.mjs whoami test
  $testGuard = $LASTEXITCODE -eq 0
  if (-not $testGuard) { throw 'The test database allow-list did not pass.' }
  Check 'isolated-install' {
    $install = Join-Path $evidence 'lockfile-install'
    New-Item -ItemType Directory -Path $install -Force | Out-Null
    Copy-Item -LiteralPath package.json,package-lock.json -Destination $install
    foreach ($workspace in (Get-Content -Raw package.json | ConvertFrom-Json).workspaces) {
      $dest = Join-Path $install $workspace
      New-Item -ItemType Directory -Path $dest -Force | Out-Null
      Copy-Item -LiteralPath (Join-Path $workspace 'package.json') -Destination $dest
    }
    Push-Location -LiteralPath $install
    try {
      npm.cmd exec --yes --package=npm@11.21.3 -- npm ci --no-fund
      if ($LASTEXITCODE -ne 0) { throw 'Isolated install failed.' }
      npm.cmd exec --yes --package=npm@11.21.3 -- npm ls --all
    } finally { Pop-Location }
  }
  Check 'base-regression' { powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/ep03-verify.ps1 -SkipInstall -CheckOnly -EvidenceName "$EvidenceName-regression" }
  Check 'rich-menu-artwork-offline' { node apps/api/dist/cli/rich-menu.js validate --image .qa/ep03/rich-menu-candidate.png }
  Check 'worker-recovery-and-shutdown' { node_modules/.bin/tsx.cmd scripts/ep04-worker-stop.ts }
  Check 'browser-fixture-cleanup' { node_modules/.bin/tsx.cmd scripts/ep04-stress.ts cleanup }
  if ($PlaywrightModule) {
    $env:FLOW_QA_PLAYWRIGHT = (Resolve-Path -LiteralPath $PlaywrightModule).Path
    Check 'browser-and-accessibility' { node_modules/.bin/tsx.cmd scripts/ep04-browser.ts }
  } else { Result 'browser-and-accessibility' 'BLOCKED' 'Playwright entry point is required.' }
  Check 'stress-smoke' { node_modules/.bin/tsx.cmd scripts/ep04-stress.ts smoke }
  $beforeSmall = $script:failures
  Check 'stress-small' { node_modules/.bin/tsx.cmd scripts/ep04-stress.ts small }
  if ($Growth -and $script:failures -eq $beforeSmall) { Check 'stress-growth' { node_modules/.bin/tsx.cmd scripts/ep04-stress.ts growth } }
  if ($Maximum -and $script:failures -eq $beforeSmall) { Check 'stress-maximum' { node_modules/.bin/tsx.cmd scripts/ep04-stress.ts maximum } }
  if ($script:failures -eq $beforeSmall) {
    Check 'backup-and-isolated-restore' { & scripts/ep04-backup.ps1 -Target test -RestoreDrill }
  } else { Result 'backup-and-isolated-restore' 'BLOCKED' 'A successful synthetic workload is required for the combined gate.' }
  Check 'development-outbound-state' {
    $json = node scripts/ep03-cleanup.mjs --verify
    if ($LASTEXITCODE -ne 0) { throw 'Read-only development inspection failed.' }
    $state = $json | Where-Object { $_ -notmatch '^ep03-cleanup: target ' } | Out-String | ConvertFrom-Json
    if ($state.syntheticEligibleRules -ne 0 -or $state.syntheticActiveSeries -ne 0) { throw 'The development quarantine did not pass.' }
    node_modules/.bin/tsx.cmd scripts/ep04-dev-state.ts
  }
} finally {
  if ($testGuard) { Check 'final-fixture-cleanup' { node_modules/.bin/tsx.cmd scripts/ep04-stress.ts cleanup } }
  Check 'temporary-listeners' {
    $listeners = @(Get-NetTCPConnection -State Listen -LocalPort 6767,6768,6769,36704 -ErrorAction SilentlyContinue)
    if ($listeners.Count) { throw 'A FLOW or scratch port is still in use.' }
    'FLOW and scratch ports released.'
  }
}
if ($script:failures) { exit 1 }
if ($script:blocked) { exit 2 }
