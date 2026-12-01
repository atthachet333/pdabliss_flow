<#
  PDA BLISS FLOW - EP05: remove MariaDB's installer-default PUBLIC grants on `test` / `test\_%`.
  SHARED SERVER CHANGE - owner-approved (Option A, 2026-12-01). Idempotent and resumable.

      powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-db-harden-public.ps1
      ... -Rollback    restore exactly the recorded original PUBLIC grants

  Why: MariaDB 12 grants all table privileges on `test`.* and `test\_%`.* to the PUBLIC role, which
  applies to EVERY account; the FLOW production guard therefore refuses every FLOW connection.

  Logic: scripts\flow-provision-lib.ps1 (Invoke-FlowPublicHardeningCore), tested by
  scripts\flow-db-provision-test.ps1 (real non-admin MariaDB + simulated server with failure injection).
    1. As the FLOW runtime account (no administrator): read PUBLIC grants. On the first run the exact
       originals are recorded (write-once) in D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\evidence\
       mariadb-public-grants-original.json; only the two known installer defaults are accepted.
       The test databases must hold no tables, routines or events.
    2. Administrator login (masked; same audited code as flow-db-provision.ps1), only if a grant
       is present. All privilege rows of the server are captured, each PRESENT default grant is
       revoked separately, the rows are captured again: only PUBLIC rows on the two default
       databases may disappear; anything else stops with the evidence.
    3. Without administrator: PUBLIC holds no grants; all 9 FLOW accounts' effective SHOW GRANTS
       (PUBLIC included) are exactly USAGE + own schema.
  No database is dropped, no account is changed, MariaDB is not restarted.
  Exit: 0 done / nothing to do, 1 failed (re-run resumes), 2 stopped safely without change.
#>
[CmdletBinding()]
param([switch]$Rollback, [switch]$NoPause, [switch]$CredentialFromStdin, [string]$AdminUser = 'root', [int]$Port = 3306,
  [string]$EvidencePath = 'D:\S2A_PROJECT\PDA_BLISS_FLOW\shared\evidence\mariadb-public-grants-original.json')

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'flow-provision-lib.ps1')
$LogDir = 'D:\S2A_PROJECT\PDA_BLISS_FLOW\logs'
if (-not [IO.Directory]::Exists($LogDir)) { [void][IO.Directory]::CreateDirectory($LogDir) }
$script:ProvLog = Join-Path $LogDir ("harden-public-{0}{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $(if ($Rollback) { '-rollback' } else { '' }))
$script:Lock = $null
function Pause-End { if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null } }
function Exit-Flow([int]$Code) { Clear-AllSecretFiles; if ($script:Lock) { $script:Lock.Dispose(); $script:Lock = $null }; Pause-End; exit $Code }
function Stop-Safe([string]$m) { Write-Host "STOPPED (no change): $m" -ForegroundColor Yellow; Log "STOPPED $m"; Exit-Flow 2 }
trap {
  $msg = Hide $_.Exception.Message
  Write-Host "FAILED: $msg" -ForegroundColor Red
  Log "FAILED $msg (line $($_.InvocationInfo.ScriptLineNumber))"
  Write-Host "Temporary secret files removed. Re-running resumes safely. Log: $($script:ProvLog)" -ForegroundColor Yellow
  Exit-Flow 1
}

Log "start user=$($script:UserName) mode=$(if ($Rollback) {'rollback'} else {'revoke'}) ps=$($PSVersionTable.PSVersion) cwd=$((Get-Location).Path)"
$base = Join-Path (Resolve-FlowProfile) '.pdabliss\flow'
Initialize-FlowProvisionModel $base $env:COMPUTERNAME $Port
Initialize-FlowDir $script:Scratch $false
$script:Lock = Lock-FlowProvision $base
Clear-StaleSecretFiles
$svc = Get-Service -Name MariaDB -ErrorAction SilentlyContinue
if (-not $svc -or $svc.Status -ne 'Running') { Stop-Safe 'the MariaDB service is not running.' }
$client = Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mariadb.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $client) { Stop-Safe 'mariadb.exe was not found.' }
$provider = New-RealProvider $client.FullName
$openAdmin = { Open-FlowAdminSession $provider $AdminUser -FromStdin:$CredentialFromStdin }

$r = Invoke-FlowPublicHardeningCore $provider $openAdmin $EvidencePath -Rollback:$Rollback
Log "DONE action=$($r.action) adminUsed=$($r.adminUsed)"
Write-Host ''
if ($Rollback) { Write-Host 'Rollback finished.' -ForegroundColor Green }
else { Write-Host 'Done. Tell Claude Code "public grants removed" - it verifies independently and continues.' -ForegroundColor Green }
Exit-Flow 0
