<#
  PDA BLISS FLOW - EP05 immutable release staging (Windows PowerShell 5.1). Idempotent.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-release.ps1 [-Commit <sha>] [-AllowUnpushed]

  - Builds ONLY from a Git commit (git archive), never from the working tree. The commit must be
    on origin/main unless -AllowUnpushed (rehearsal candidates).
  - Target: D:\S2A_PROJECT\PDA_BLISS_FLOW\releases\<yyyyMMdd-HHmmss>-flow-<sha7>. If a verified
    release of the same commit exists it is reused (no rebuild).
  - Reproducible install with the repository's pinned npm (npm@11.21.3) and the committed lockfile;
    no node_modules are copied from anywhere.
  - Builds (shared, api incl. Prisma client, worker, web) and runs the artifact safety checks:
    showcase excluded, no .env/.qa/dumps/source maps in served output, file-pattern secret scan,
    configured-value scan against every protected FLOW file.
  - Writes release-manifest.json: commit, lockfile SHA-256, artifact tree digests, migration
    checksums, runtime versions, build time. Prints the release directory as the last line.
#>
[CmdletBinding()]
param([string]$Commit = 'HEAD', [switch]$AllowUnpushed, [switch]$Rebuild)

$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'flow-lib.ps1')
$Repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
Initialize-FlowDirs

function Invoke-Native([string]$What, [scriptblock]$Block) {
  # PS 5.1: native stderr (npm warnings) under 'Stop' + 2>&1 would abort; the exit code decides.
  $ErrorActionPreference = 'Continue'
  $global:LASTEXITCODE = 0
  & $Block
  if ($LASTEXITCODE -ne 0) { Write-FlowJournal 'release' 'FAIL' '' @{ step = $What }; throw "$What failed (exit $LASTEXITCODE)" }
}

$sha = (git -C $Repo rev-parse --verify "$Commit^{commit}").Trim()
if ($sha -notmatch '^[0-9a-f]{40}$') { throw 'Commit could not be resolved.' }
if (-not $AllowUnpushed) {
  git -C $Repo fetch origin --quiet
  git -C $Repo merge-base --is-ancestor $sha origin/main
  if ($LASTEXITCODE -ne 0) { throw "Commit $sha is not on origin/main (use -AllowUnpushed only for rehearsal candidates)." }
}
$sha7 = $sha.Substring(0, 7)

# Reuse an existing verified release of this commit (idempotent).
if (-not $Rebuild) {
  $existing = Get-ChildItem -LiteralPath $FlowReleases -Directory -ErrorAction SilentlyContinue | Where-Object Name -like "*-flow-$sha7" | Sort-Object Name -Descending
  foreach ($d in $existing) {
    $m = Get-FlowManifest $d.FullName
    if ($m -and $m.commit -eq $sha) {
      $now = Get-FlowArtifactDigests $d.FullName
      $same = $true
      foreach ($k in $FlowArtifactDirs) { if ($now.$k.sha256 -ne $m.artifacts.$k.sha256) { $same = $false } }
      if ($same) { Write-Host "Reusing verified release $($d.Name)"; Write-Output $d.FullName; exit 0 }
      Write-Host "Existing release $($d.Name) no longer matches its manifest - building a new one." -ForegroundColor Yellow
    }
  }
}

$releaseId = '{0}-flow-{1}' -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $sha7
$dir = Join-Path $FlowReleases $releaseId
Write-FlowJournal 'release' 'IN_PROGRESS' '' @{ releaseId = $releaseId; commit = $sha }
New-Item -ItemType Directory -Path $dir | Out-Null
$tar = Join-Path $env:TEMP "flow-$sha7-$([guid]::NewGuid().ToString('N')).tar"
try {
  Invoke-Native 'git archive' { git -C $Repo archive --format=tar -o $tar $sha }
  Invoke-Native 'extract' { tar.exe -xf $tar -C $dir }
} finally {
  # .NET, not Remove-Item: %TEMP% is an 8.3 short path on this host (C:\Users\THISPC~1\...), which
  # Windows PowerShell 5.1's Remove-Item cannot normalize when the current location is on C:.
  try { [IO.File]::Delete($tar) } catch { Write-Host "warning: could not remove $tar" -ForegroundColor Yellow }
}

Push-Location -LiteralPath $dir
try {
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Invoke-Native 'npm ci (pinned)' { npm.cmd exec --yes --package=$FlowPinnedNpm -- npm ci --no-fund --no-audit 2>&1 | Out-Host }
  $npmVersion = (npm.cmd exec --yes --package=$FlowPinnedNpm -- npm --version).Trim()
  Invoke-Native 'npm ls (dependency tree)' { npm.cmd exec --yes --package=$FlowPinnedNpm -- npm ls --all 2>&1 | Out-Null }
  Invoke-Native 'build' { npm.cmd run build 2>&1 | Out-Host }
  # Prisma's schema engine is fetched lazily when install scripts are not run; make it present now.
  Invoke-Native 'prisma engine' { node node_modules/prisma/build/index.js --version 2>&1 | Out-Null }
  $buildSeconds = [int]$sw.Elapsed.TotalSeconds

  # ---- artifact safety
  $served = Join-Path $dir 'apps\web\dist'
  $bad = @(Get-ChildItem -LiteralPath $served -Recurse -File | Where-Object { $_.Name -match '\.map$|^\.env|\.sql$|\.dump$|\.bak$' })
  if ($bad.Count) { throw "Served web output contains forbidden files: $(($bad | Select-Object -First 5 -ExpandProperty Name) -join ', ')" }
  $stray = @(Get-ChildItem -LiteralPath $dir -Recurse -Force -File -ErrorAction SilentlyContinue | Where-Object { $_.FullName -notmatch '\\node_modules\\' -and ($_.Name -match '^\.env(?!\.example$)|\.sql\.gz|\.dump$' -or $_.FullName -match '\\\.qa\\') })
  if ($stray.Count) { throw "Release contains forbidden files: $(($stray | Select-Object -First 5 -ExpandProperty Name) -join ', ')" }
  Invoke-Native 'secret file-pattern scan' { node scripts/check-secrets.mjs 2>&1 | Out-Host }
  $secretFiles = @('production\production.env', 'production\backup.env', 'rehearsal\rehearsal.env', 'rehearsal\backup.env', 'restore.env', 'test.env') | ForEach-Object { Join-Path $FlowSecretBase $_ }
  $env:FLOW_ENV_FILE = ($secretFiles -join ';')
  try { Invoke-Native 'configured-value scan' { node scripts/check-secret-values.mjs 2>&1 | Out-Host } } finally { Remove-Item Env:FLOW_ENV_FILE -ErrorAction SilentlyContinue }

  # ---- identity
  $artifacts = Get-FlowArtifactDigests $dir
  foreach ($k in $FlowArtifactDirs) { if (-not $artifacts.$k.sha256) { throw "Build output missing: $k" } }
  $migrations = @(Get-ChildItem -LiteralPath (Join-Path $dir 'apps\api\prisma\migrations') -Directory | Sort-Object Name | ForEach-Object {
      [ordered]@{ name = $_.Name; sha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $_.FullName 'migration.sql')).Hash.ToLowerInvariant() } })
  $workerVersion = if ((Get-Content -Raw apps\api\src\worker-runtime.ts) -match "WORKER_VERSION = '([^']+)'") { $Matches[1] } else { $null }
  $manifest = [ordered]@{
    format = 'flow-release/1'
    releaseId = $releaseId
    commit = $sha
    commitSubject = (git -C $Repo log -1 --format=%s $sha)
    builtAt = (Get-Date).ToUniversalTime().ToString('o')
    builtOn = $env:COMPUTERNAME
    buildSeconds = $buildSeconds
    appVersion = "ep05-$sha7"
    workerVersion = $workerVersion
    runtime = [ordered]@{ node = (node -v).Trim(); npm = $npmVersion; prisma = '7.10.1' }
    lockfileSha256 = (Get-FileHash -Algorithm SHA256 -LiteralPath package-lock.json).Hash.ToLowerInvariant()
    artifacts = $artifacts
    migrations = $migrations
    configurationVersion = 'deploy/ecosystem.config.cjs + %USERPROFILE%\.pdabliss\flow\<target>\<target>.env (values not recorded)'
  }
  [IO.File]::WriteAllText((Join-Path $dir 'release-manifest.json'), ($manifest | ConvertTo-Json -Depth 6), (New-Object Text.UTF8Encoding($false)))
  (Get-Item (Join-Path $dir 'release-manifest.json')).IsReadOnly = $true
} catch {
  Write-FlowJournal 'release' 'FAIL' '' @{ releaseId = $releaseId; error = $_.Exception.Message }
  throw
} finally { Pop-Location }

Write-FlowJournal 'release' 'PASS' '' @{ releaseId = $releaseId; commit = $sha; webDist = $artifacts.'apps/web/dist'.sha256 }
Save-FlowEvidence "release-$sha7" (Get-Content -Raw -LiteralPath (Join-Path $dir 'release-manifest.json')) | Out-Null
Write-Host "Release staged: $releaseId" -ForegroundColor Green
Write-Output $dir
