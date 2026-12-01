<#
  PDA BLISS FLOW - EP05 database provisioning on the company server. Idempotent and RESUMABLE.

      powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-db-provision.ps1

  Run as the Windows user that owns the deployment configuration (This PC), in a normal window,
  from any starting folder. The logic lives in scripts\flow-provision-lib.ps1 and is exercised by
  scripts\flow-db-provision-test.ps1 (real MariaDB client tests + simulated failure injection).

  1. Profile and folder from Windows (long names, never %TEMP%); protected folders by SID
     (you + SYSTEM; temporary files you only); one run at a time (lock).
  2. Every stored FLOW credential is TESTED by logging in as that account (no administrator).
     Working credentials with exactly the intended grants are kept - never rotated silently.
  3. Protected files are written before any database change.
  4. ONLY if an account needs recovery: the MariaDB administrator login is requested (masked),
     held in a user-only defaults file owned by the administrator session and validated before
     every use; databases are created only if missing; for each account that needs it: the new
     password is written to the protected file FIRST, then applied, then verified by logging in.
  5. Final verification: all 9 accounts by login + grants, file ACLs, no temporary secret files.
  Any failure: temporary secret files are overwritten and deleted; re-running resumes safely.

  Accounts: flow_prod_app / flow_prod_migrate / flow_prod_backup on pdabliss_flow,
            flow_reh_app / flow_reh_migrate / flow_reh_backup on pdabliss_flow_rehearsal,
            flow_restore, flow_test, flow_shadow on their own databases. localhost + 127.0.0.1 only.
  Files (<profile>\.pdabliss\flow): production\production.env, production\backup.env,
            rehearsal\rehearsal.env, rehearsal\backup.env, restore.env (you + SYSTEM: the PM2
            daemon and the backup task run as SYSTEM), test.env (you only).
  -VerifyOnly : no administrator, no database change; exit 0 all good, 3 recovery needed.
  Exit: 0 done, 1 failed (see log), 2 stopped safely, 3 (VerifyOnly) recovery needed.
  Log (no secrets): D:\S2A_PROJECT\PDA_BLISS_FLOW\logs\provision-*.log
#>
[CmdletBinding()]
param([switch]$RotatePasswords, [switch]$VerifyOnly, [switch]$NoPause, [switch]$CredentialFromStdin, [string]$AdminUser = 'root', [int]$Port = 3306)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'flow-provision-lib.ps1')

$LogDir = 'D:\S2A_PROJECT\PDA_BLISS_FLOW\logs'
if (-not [IO.Directory]::Exists($LogDir)) { [void][IO.Directory]::CreateDirectory($LogDir) }
$script:ProvLog = Join-Path $LogDir ("provision-{0}{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $(if ($VerifyOnly) { '-verify' } else { '' }))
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

Log "start user=$($script:UserName) computer=$env:COMPUTERNAME ps=$($PSVersionTable.PSVersion) mode=$(if ($VerifyOnly) {'verify'} else {'provision'}) cwd=$((Get-Location).Path)"
Step 'Resolving your Windows profile (long path) and the protected configuration folder'
$profileDir = Resolve-FlowProfile
$base = Join-Path $profileDir '.pdabliss\flow'
if ($base -match '(?i)onedrive') { Stop-Safe 'the secret folder would be inside OneDrive.' }
Write-Host "   configuration folder: $base"
Initialize-FlowProvisionModel $base $env:COMPUTERNAME $Port
Initialize-FlowDir (Split-Path -Parent $base) $true
Initialize-FlowDir $base $true
$script:Lock = Lock-FlowProvision $base

$svc = Get-Service -Name MariaDB -ErrorAction SilentlyContinue
if (-not $svc -or $svc.Status -ne 'Running') { Stop-Safe 'the MariaDB service is not running.' }
$client = Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mariadb.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $client) { Stop-Safe 'mariadb.exe was not found.' }
$provider = New-RealProvider $client.FullName

$openAdmin = {
  if ($CredentialFromStdin) {
    # Automated tests only: two lines (user, password) from REDIRECTED standard input - never from
    # arguments or the environment. Refused when stdin is an interactive console.
    if (-not [Console]::IsInputRedirected) { Stop-Safe '-CredentialFromStdin requires redirected standard input.' }
    $user = [Console]::In.ReadLine(); $pwd_ = [Console]::In.ReadLine()
    try { ProviderReal_OpenAdmin $provider @{ user = $user; password = $pwd_ } } finally { $pwd_ = $null }
    return
  }
  Write-Host '   Only an administrator can set the password of an existing MariaDB account. Input is hidden and never stored.'
  $u = Read-Host "Admin user [$AdminUser]"
  $user = if ($u) { $u } else { $AdminUser }
  $sec = Read-Host -AsSecureString 'Admin password'
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try { ProviderReal_OpenAdmin $provider @{ user = $user; password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr); $sec.Dispose() }
}

$r = Invoke-FlowProvisionCore $provider $openAdmin -VerifyOnly:$VerifyOnly -RotatePasswords:$RotatePasswords
if ($VerifyOnly) {
  $r.fileProblems | ForEach-Object { Write-Host "   file: $_" -ForegroundColor Yellow; Log "FILE $_" }
  if ($r.needs.Count -or $r.fileProblems.Count) { Log "VERIFY recovery needed: $($r.needs -join ',')"; Write-Host "RECOVERY NEEDED for: $($r.needs -join ', ')" -ForegroundColor Yellow; Exit-Flow 3 }
  Log 'VERIFY all FLOW credentials, grants and file ACLs OK'
  Write-Host 'OK: every FLOW credential authenticates with exactly its intended grants; ACLs as intended.' -ForegroundColor Green
  Exit-Flow 0
}
Write-Host ''
Write-Host 'FLOW database provisioning finished and verified. No migration was applied and no process was started.' -ForegroundColor Green
Write-Host 'Tell Claude Code "provisioning done" - it verifies independently and continues.' -ForegroundColor Green
Log "DONE adminUsed=$($r.adminUsed) recovered=$($r.needs -join ',')"
Exit-Flow 0
