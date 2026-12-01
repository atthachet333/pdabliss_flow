<#
  PDA BLISS FLOW - EP05 database provisioning on the company server. Idempotent and RESUMABLE.

      powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-db-provision.ps1

  Run as the Windows user that owns the deployment configuration (This PC), in a normal window.
  It asks ONLY for a MariaDB administrator login (masked; never stored in Git, logs or chat; handed
  to the client through an option file readable only by you, overwritten and deleted at the end -
  also when the script fails).

  Order of operations (every step checks the current state first; re-running is always safe):
    1. Identity and paths: the profile directory is taken from Windows (registry ProfileList for
       your SID = [Environment]::GetFolderPath('UserProfile') = %USERPROFILE%, all long names), never
       from %TEMP% and never from 8.3 short names. Secret files and temporary option files live
       only under <profile>\.pdabliss\flow, created with protected ACLs (no inheritance).
    2. Existing protected files are read and every stored FLOW credential is TESTED by logging in as
       that account. Working credentials are kept (never rotated silently, unless -RotatePasswords).
    3. The protected files are written BEFORE any account change, so a filesystem problem stops the
       run before anything in MariaDB changes.
    4. Administrator login. Uses the EXISTING MariaDB service; never installs, restarts or
       reconfigures it, never reads another schema's data. Server must be this computer.
    5. Databases are created only if missing (utf8mb4 / utf8mb4_unicode_ci). A pdabliss_flow that
       contains tables without a FLOW migration ledger stops the run (ownership).
    6. For each FLOW account whose credential is missing or does not authenticate: a new random
       password is written to the protected file FIRST, then applied to the account (localhost and
       127.0.0.1 only, schema-level grants only), then verified by logging in as the account and
       comparing SHOW GRANTS with the intended grants. Accounts of other systems are never touched.
    7. Final checks: no flow_% account has global privileges; every FLOW credential authenticates;
       every protected file and directory has exactly the intended ACL.

  Accounts:  flow_prod_app (runtime)  flow_prod_migrate (migrations)  flow_prod_backup (backup)
             flow_reh_app / flow_reh_migrate / flow_reh_backup on pdabliss_flow_rehearsal
             flow_restore (restore drill)  flow_test (tests)  flow_shadow (migration replay)
  Files (<profile>\.pdabliss\flow):
             production\production.env   runtime + migration (+ non-secret settings)   you + SYSTEM
             production\backup.env       backup account                                 you + SYSTEM
             rehearsal\rehearsal.env     rehearsal runtime + migration                  you + SYSTEM
             rehearsal\backup.env        rehearsal backup account                       you + SYSTEM
             restore.env                 restore-drill scratch account                  you + SYSTEM
             test.env                    test + shadow accounts                         you only
  SYSTEM is required because the shared PM2 daemon (FLOW runtime) and the backup task run as SYSTEM.

  Modes:
    (default)      full provisioning / recovery (administrator login required)
    -VerifyOnly    no administrator login, no change in MariaDB: tests the stored credentials and
                   grants and the file ACLs. Exit 0 = all good, 3 = recovery needed.
    -SelfTest <dir> filesystem/ACL/temp-file logic only, in a scratch directory (no MariaDB change).
  Exit: 0 done, 1 failed (see log), 2 stopped safely without change, 3 (VerifyOnly) recovery needed.
  Progress log (no secrets): D:\S2A_PROJECT\PDA_BLISS_FLOW\logs\provision-*.log
#>
[CmdletBinding()]
param(
  [switch]$RotatePasswords,
  [switch]$VerifyOnly,
  [string]$SelfTest = '',
  [switch]$NoPause,
  [string]$AdminUser = 'root',
  [int]$Port = 3306
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Computer = $env:COMPUTERNAME
$UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$UserName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$SystemSid = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')

# ---------------------------------------------------------------- log (D:, never a secret)
$LogDir = 'D:\S2A_PROJECT\PDA_BLISS_FLOW\logs'
if (-not [IO.Directory]::Exists($LogDir)) { [void][IO.Directory]::CreateDirectory($LogDir) }
$Log = Join-Path $LogDir ("provision-{0}{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $(if ($SelfTest) { '-selftest' } elseif ($VerifyOnly) { '-verify' } else { '' }))
function Hide([string]$s) { return (($s -replace '(?i)(password\s*[=:]?\s*)\S+', '$1***') -replace '[0-9a-f]{32,}', '***' -replace '(?i)mysql://[^\s@]+@', 'mysql://***@') }
function Log([string]$m) { [IO.File]::AppendAllText($Log, ("{0} {1}`r`n" -f (Get-Date -Format 'HH:mm:ss'), (Hide $m)), (New-Object Text.UTF8Encoding($false))) }
function Pause-End { if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null } }
function Step([string]$m) { Write-Host ">> $m" -ForegroundColor Cyan; Log "STEP $m" }

# ---------------------------------------------------------------- secrets in temporary files
$script:TempFiles = [Collections.Generic.List[string]]::new()
$script:Secrets = @{}  # in-memory only, never written anywhere except the protected env files
function Remove-SecretFile([string]$path) {
  # .NET only (no PowerShell provider path handling); overwrite, then delete; never throws.
  try {
    if ([IO.File]::Exists($path)) {
      $len = (New-Object IO.FileInfo($path)).Length
      $fs = [IO.File]::Open($path, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::None)
      try { $fs.Write((New-Object byte[] ([Math]::Max(1, $len))), 0, $len); $fs.Flush($true) } finally { $fs.Close() }
      [IO.File]::Delete($path)
    }
    return -not [IO.File]::Exists($path)
  } catch { return $false }
}
function Clear-TempSecrets {
  foreach ($p in @($script:TempFiles)) { if (Remove-SecretFile $p) { [void]$script:TempFiles.Remove($p) } else { Log "WARNING could not remove temporary file $p" } }
}
trap {
  Clear-TempSecrets
  $msg = Hide $_.Exception.Message
  Write-Host "FAILED: $msg" -ForegroundColor Red
  Log "FAILED $msg (line $($_.InvocationInfo.ScriptLineNumber))"
  Write-Host "Nothing is lost: run the same command again; it resumes. Log: $Log" -ForegroundColor Yellow
  Pause-End
  exit 1
}
function Stop-Safe([string]$m) { Clear-TempSecrets; Write-Host "STOPPED (no change): $m" -ForegroundColor Yellow; Log "STOPPED $m"; Pause-End; exit 2 }

# ---------------------------------------------------------------- paths (long names only)
if (-not ('FlowLongPath' -as [type])) {
  Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class FlowLongPath {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetLongPathNameW(string s, StringBuilder l, uint n);
  public static string Get(string p) { var b = new StringBuilder(32768); uint r = GetLongPathNameW(p, b, (uint)b.Capacity); return r == 0 ? null : b.ToString(); }
}
'@
}
function Get-LongPath([string]$p) { if (-not $p) { return $null }; $l = [FlowLongPath]::Get([Environment]::ExpandEnvironmentVariables($p)); if ($l) { return $l.TrimEnd('\') } else { return $null } }

function Resolve-FlowProfile {
  $api = Get-LongPath ([Environment]::GetFolderPath('UserProfile'))
  $reg = Get-LongPath ((Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$($UserSid.Value)" -ErrorAction SilentlyContinue).ProfileImagePath)
  $env_ = Get-LongPath $env:USERPROFILE
  Log "identity user=$UserName sid=$($UserSid.Value) profile(api)=$api profile(registry)=$reg USERPROFILE=$env_ TEMP=$env:TEMP"
  if (-not $api -or $api -ne $reg -or $api -ne $env_) { Stop-Safe "the profile directory is not consistent (api=$api registry=$reg USERPROFILE=$env_)." }
  return $api
}

# ---------------------------------------------------------------- protected filesystem objects
function New-FlowSecurity([bool]$Dir, [bool]$WithSystem) {
  $sec = if ($Dir) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity }
  $sec.SetAccessRuleProtection($true, $false)
  $inh = if ($Dir) { [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' } else { [Security.AccessControl.InheritanceFlags]::None }
  $ids = @($UserSid) + $(if ($WithSystem) { @($SystemSid) } else { @() })
  foreach ($id in $ids) { $sec.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($id, [Security.AccessControl.FileSystemRights]::FullControl, $inh, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow))) }
  return $sec
}
# Returns $null when the ACL is exactly: not inherited, FullControl for the intended SIDs, nothing else.
function Test-FlowAcl([string]$Path, [bool]$Dir, [bool]$WithSystem) {
  $acl = if ($Dir) { [IO.Directory]::GetAccessControl($Path) } else { [IO.File]::GetAccessControl($Path) }
  $want = @($UserSid.Value) + $(if ($WithSystem) { @($SystemSid.Value) } else { @() })
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  $problems = @()
  if (-not $acl.AreAccessRulesProtected) { $problems += 'inherits permissions' }
  foreach ($r in $rules) {
    if ($r.AccessControlType -ne 'Allow') { continue }
    if ($want -notcontains $r.IdentityReference.Value) { $problems += "extra access for $($r.IdentityReference.Value)" }
  }
  foreach ($w in $want) { if (-not ($rules | Where-Object { $_.IdentityReference.Value -eq $w -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::FullControl) -eq [Security.AccessControl.FileSystemRights]::FullControl })) { $problems += "missing access for $w" } }
  if ($problems) { return ($problems -join '; ') } else { return $null }
}
function Set-FlowAcl([string]$Path, [bool]$Dir, [bool]$WithSystem) {
  $sec = New-FlowSecurity $Dir $WithSystem
  if ($Dir) { [IO.Directory]::SetAccessControl($Path, $sec) } else { [IO.File]::SetAccessControl($Path, $sec) }
  $p = Test-FlowAcl $Path $Dir $WithSystem
  if ($p) { throw "Could not protect ${Path}: $p" }
}
function Initialize-FlowDir([string]$Path, [bool]$WithSystem) {
  if (-not [IO.Directory]::Exists($Path)) { [void][IO.Directory]::CreateDirectory($Path, (New-FlowSecurity $true $WithSystem)); Log "CREATED dir $Path" }
  $p = Test-FlowAcl $Path $true $WithSystem
  if ($p) { Log "ACL of $Path was not as intended ($p): restricting"; Set-FlowAcl $Path $true $WithSystem }
}
# Creates a file whose ACL is restrictive from the first byte (no inherited window), atomically.
function Write-ProtectedFile([string]$Path, [string]$Content, [bool]$WithSystem) {
  $tmp = "$Path.tmp-$([guid]::NewGuid().ToString('N'))"
  $script:TempFiles.Add($tmp)
  $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($Content)
  $fs = New-Object IO.FileStream($tmp, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]'Write, ReadPermissions, ChangePermissions', [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough, (New-FlowSecurity $false $WithSystem))
  try { $fs.Write($bytes, 0, $bytes.Length); $fs.Flush($true) } finally { $fs.Close() }
  # [NullString]::Value: PowerShell would pass $null to a .NET string parameter as "" (invalid path).
  if ([IO.File]::Exists($Path)) { [IO.File]::Replace($tmp, $Path, [NullString]::Value) } else { [IO.File]::Move($tmp, $Path) }
  [void]$script:TempFiles.Remove($tmp)
  Set-FlowAcl $Path $false $WithSystem # Replace keeps the old file's ACL; enforce the intended one
}
function Read-EnvFile([string]$File) {
  $h = [ordered]@{}
  if ([IO.File]::Exists($File)) {
    foreach ($line in [IO.File]::ReadAllLines($File)) { if ($line -match '^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } }
  }
  return $h
}
function New-Secret([int]$bytes = 24) {
  $b = New-Object byte[] $bytes
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return ([BitConverter]::ToString($b) -replace '-', '').ToLowerInvariant() # hex: nothing to escape
}
function New-OptionFile([string]$User, [string]$Password) {
  $p = Join-Path $script:Scratch ("opt-{0}.cnf" -f [guid]::NewGuid().ToString('N'))
  $esc = ($Password -replace '\\', '\\') -replace '"', '\"'
  Write-ProtectedFile $p ("[client]`r`nuser=$User`r`npassword=`"$esc`"`r`nhost=127.0.0.1`r`nport=$Port`r`ndefault-character-set=utf8mb4`r`n") $false
  $script:TempFiles.Add($p)
  return $p
}

# ---------------------------------------------------------------- self-test (no MariaDB change)
if ($SelfTest) {
  $results = [Collections.Generic.List[string]]::new()
  function T([string]$n, [bool]$ok, [string]$d = '') { $results.Add(("{0} {1} {2}" -f $(if ($ok) { 'PASS' } else { 'FAIL' }), $n, $d)); Log "SELFTEST $n ok=$ok $d" }
  $prof = Resolve-FlowProfile
  T 'profile.long-and-consistent' ($prof -and $prof -notmatch '~\d') $prof
  T 'temp.is-short-on-this-host' ($env:TEMP -match '~\d') "$env:TEMP (not used for secrets)"
  $root = Join-Path (Get-LongPath (Split-Path -Parent $SelfTest)) (Split-Path -Leaf $SelfTest)
  $script:Base = Join-Path $root '.pdabliss\flow'; $script:Scratch = Join-Path $script:Base '.provision'
  Push-Location -LiteralPath $prof # the owner's window starts here (drive C:) - the original failure condition
  try {
    Initialize-FlowDir (Split-Path -Parent $script:Base) $true; Initialize-FlowDir $script:Base $true
    foreach ($d in 'production', 'rehearsal') { Initialize-FlowDir (Join-Path $script:Base $d) $true }
    Initialize-FlowDir $script:Scratch $false
    T 'dir.base.acl' (-not (Test-FlowAcl $script:Base $true $true)) "$(Test-FlowAcl $script:Base $true $true)"
    T 'dir.scratch.acl(user-only)' (-not (Test-FlowAcl $script:Scratch $true $false)) "$(Test-FlowAcl $script:Scratch $true $false)"
    $f = Join-Path $script:Base 'production\production.env'
    Write-ProtectedFile $f "# selftest`r`nNODE_ENV=production`r`nDATABASE_URL=mysql://dummy:$('0'*48)@127.0.0.1:3306/x`r`n" $true
    T 'file.write+acl(user+SYSTEM)' (-not (Test-FlowAcl $f $false $true)) "$(Test-FlowAcl $f $false $true)"
    Write-ProtectedFile $f "# selftest v2`r`nNODE_ENV=production`r`n" $true
    $back = Read-EnvFile $f
    T 'file.atomic-replace+readback' ($back['NODE_ENV'] -eq 'production' -and -not $back.Contains('DATABASE_URL') -and -not (Test-FlowAcl $f $false $true)) ''
    $t = Join-Path $script:Base 'test.env'
    Write-ProtectedFile $t "# selftest`r`n" $false
    T 'file.user-only' (-not (Test-FlowAcl $t $false $false)) "$(Test-FlowAcl $t $false $false)"
    $o = New-OptionFile 'flow_selftest_nobody' (New-Secret 24)
    T 'optionfile.user-only' (-not (Test-FlowAcl $o $false $false)) $o
    Clear-TempSecrets
    T 'optionfile.removed(cwd on C:)' (-not [IO.File]::Exists($o)) ''
    T 'no-temp-leftovers' (@([IO.Directory]::GetFiles($script:Scratch)).Count -eq 0 -and @([IO.Directory]::GetFiles($script:Base, '*.tmp-*', 'AllDirectories')).Count -eq 0) ''
    $mysql = Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mariadb.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
    if ($mysql) {
      # Login with a non-existent account and a random password: proves option-file quoting with a
      # path containing a space and that an authentication failure is classified, not thrown.
      $o2 = New-OptionFile 'flow_selftest_nobody' (New-Secret 24)
      $ErrorActionPreference = 'Continue'
      $out = 'SELECT 1;' | & $mysql.FullName "--defaults-extra-file=$o2" --batch --skip-column-names 2>&1 | ForEach-Object { "$_" }
      $code = $LASTEXITCODE; $ErrorActionPreference = 'Stop'
      Clear-TempSecrets
      T 'mariadb.auth-failure-classified' ($code -ne 0 -and ($out -join ' ') -match 'ERROR 1045') (Hide (($out | Select-Object -First 1) -as [string]))
    }
  } finally { Pop-Location; Clear-TempSecrets }
  $results | ForEach-Object { Write-Host $_ }
  $fail = @($results | Where-Object { $_ -like 'FAIL*' }).Count
  Log "SELFTEST done failed=$fail"
  exit $(if ($fail) { 1 } else { 0 })
}

# ---------------------------------------------------------------- 1. identity, paths, stale temp files
Log "start user=$UserName computer=$Computer ps=$($PSVersionTable.PSVersion) mode=$(if ($VerifyOnly) {'verify'} else {'provision'}) cwd=$((Get-Location).Path)"
Step 'Resolving your Windows profile (long path) and the protected configuration folder'
$Profile_ = Resolve-FlowProfile
$Base = Join-Path $Profile_ '.pdabliss\flow'
if ($Base -match '(?i)onedrive') { Stop-Safe 'the secret folder would be inside OneDrive.' }
$script:Base = $Base; $script:Scratch = Join-Path $Base '.provision'
Write-Host "   configuration folder: $Base"
# Leftovers of earlier runs: old-style option files in %TEMP% and any in the scratch folder.
foreach ($dir in @((Get-LongPath $env:TEMP), $script:Scratch)) {
  if ($dir -and [IO.Directory]::Exists($dir)) {
    foreach ($old in [IO.Directory]::GetFiles($dir, $(if ($dir -eq $script:Scratch) { '*' } else { 'flow-prov-*.cnf' }))) {
      Log "removing leftover temporary file $old : $(Remove-SecretFile $old)"
    }
  }
}

$svc = Get-Service -Name MariaDB -ErrorAction SilentlyContinue
if (-not $svc -or $svc.Status -ne 'Running') { Stop-Safe 'the MariaDB service is not running.' }
$client = Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mariadb.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $client) { Stop-Safe 'mariadb.exe was not found.' }
$client = $client.FullName

function Invoke-Sql([string]$OptionFile, [string]$Sql, [switch]$AllowFail) {
  $ErrorActionPreference = 'Continue' # PS 5.1: native stderr must not abort; the exit code decides
  $out = @($Sql | & $client "--defaults-extra-file=$OptionFile" --batch --skip-column-names 2>&1 | ForEach-Object { "$_" })
  $code = $LASTEXITCODE
  if ($code -ne 0 -and -not $AllowFail) { throw "MariaDB command failed: $(Hide (($out | Select-Object -First 1) -as [string]))" }
  return [pscustomobject]@{ code = $code; out = $out }
}

# ---------------------------------------------------------------- accounts and files
$files = [ordered]@{
  production = @{ path = Join-Path $Base 'production\production.env'; system = $true; header = "PDA BLISS FLOW production deployment configuration ($Computer)" }
  prodBackup = @{ path = Join-Path $Base 'production\backup.env'; system = $true; header = 'FLOW production backup account (read-only)' }
  rehearsal  = @{ path = Join-Path $Base 'rehearsal\rehearsal.env'; system = $true; header = "PDA BLISS FLOW rehearsal deployment configuration ($Computer)" }
  rehBackup  = @{ path = Join-Path $Base 'rehearsal\backup.env'; system = $true; header = 'FLOW rehearsal backup account (read-only)' }
  restore    = @{ path = Join-Path $Base 'restore.env'; system = $true; header = 'FLOW isolated restore-drill scratch account' }
  test       = @{ path = Join-Path $Base 'test.env'; system = $false; header = 'FLOW guarded automated-test and shadow accounts' }
}
$accounts = @(
  @{ n = 'flow_prod_app'; db = 'pdabliss_flow'; g = 'SELECT, INSERT, UPDATE, DELETE'; f = 'production'; k = 'DATABASE_URL' },
  @{ n = 'flow_prod_migrate'; db = 'pdabliss_flow'; g = 'ALL PRIVILEGES'; f = 'production'; k = 'DATABASE_MIGRATE_URL' },
  @{ n = 'flow_prod_backup'; db = 'pdabliss_flow'; g = 'SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES'; f = 'prodBackup'; k = 'BACKUP_DATABASE_URL' },
  @{ n = 'flow_reh_app'; db = 'pdabliss_flow_rehearsal'; g = 'SELECT, INSERT, UPDATE, DELETE'; f = 'rehearsal'; k = 'DATABASE_URL' },
  @{ n = 'flow_reh_migrate'; db = 'pdabliss_flow_rehearsal'; g = 'ALL PRIVILEGES'; f = 'rehearsal'; k = 'DATABASE_MIGRATE_URL' },
  @{ n = 'flow_reh_backup'; db = 'pdabliss_flow_rehearsal'; g = 'SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES'; f = 'rehBackup'; k = 'BACKUP_DATABASE_URL' },
  @{ n = 'flow_restore'; db = 'pdabliss_flow_restore'; g = 'ALL PRIVILEGES'; f = 'restore'; k = 'RESTORE_DATABASE_URL' },
  @{ n = 'flow_test'; db = 'pdabliss_flow_test'; g = 'ALL PRIVILEGES'; f = 'test'; k = 'TEST_DATABASE_URL' },
  @{ n = 'flow_shadow'; db = 'pdabliss_flow_shadow'; g = 'ALL PRIVILEGES'; f = 'test'; k = 'SHADOW_DATABASE_URL' }
)
$common = [ordered]@{
  NODE_ENV = 'production'; FLOW_DEPLOYMENT_HOST = $Computer; FLOW_DB_EXPECTED_HOST = '127.0.0.1'; FLOW_DB_EXPECTED_PORT = "$Port"
  API_HOST = '127.0.0.1'; PUBLIC_BASE_URL = 'https://flow.pdabliss.com'; CORS_ORIGINS = 'https://flow.pdabliss.com'
  FLOW_OUTBOUND_MODE = 'DISABLED'; FLOW_WORKER_POLL_MS = '15000'; FLOW_WORKER_BATCH = '20'
  LINE_LOGIN_CHANNEL_ID = '2012804685'; LINE_LIFF_ID = '2012804685-QPWPdFGL'
}
$cur = @{}; foreach ($k in $files.Keys) { $cur[$k] = Read-EnvFile $files[$k].path }

function Save-EnvFile([string]$Key) {
  $v = $cur[$Key]
  $out = [ordered]@{}
  if ($Key -in 'production', 'rehearsal') {
    $out['FLOW_DEPLOYMENT'] = $Key
    foreach ($k in $common.Keys) { $out[$k] = if ($v.Contains($k)) { $v[$k] } else { $common[$k] } }
    $out['FLOW_DEPLOYMENT_HOST'] = $Computer
    $out['API_PORT'] = if ($v.Contains('API_PORT')) { $v['API_PORT'] } elseif ($Key -eq 'production') { '6768' } else { '36768' }
    $out['GATEWAY_PORT'] = if ($v.Contains('GATEWAY_PORT')) { $v['GATEWAY_PORT'] } elseif ($Key -eq 'production') { '6769' } else { '36769' }
    if (-not $v.Contains('SESSION_SECRET')) { $v['SESSION_SECRET'] = New-Secret 48 }
  }
  foreach ($k in $v.Keys) { if (-not $out.Contains($k)) { $out[$k] = $v[$k] } }
  $lines = @("# $($files[$Key].header)", '# Managed by scripts/flow-db-provision.ps1 and scripts/flow-set-secret.ps1. Never commit or paste into chat.')
  foreach ($k in $out.Keys) { $lines += "$k=$($out[$k])" }
  Write-ProtectedFile $files[$Key].path (($lines -join "`r`n") + "`r`n") $files[$Key].system
  Log "WROTE $($files[$Key].path) keys=$((@($out.Keys)) -join ',')"
}
function Get-UrlPassword([string]$Url) { if ($Url -match '^mysql://([^:]+):([^@]+)@') { return @($Matches[1], [Uri]::UnescapeDataString($Matches[2])) } return $null }
# SHOW GRANTS lists privileges in MariaDB's canonical order, so compare privilege SETS per scope
# (same reading as apps/api/src/deployment/policy.ts checkGrants).
function ConvertTo-GrantMap([string[]]$Lines) {
  $map = @{}
  foreach ($l in $Lines) {
    if ($l -match '^GRANT\s+(.+?)\s+ON\s+(\S+)\s+TO\s+') {
      $scope = $Matches[2] -replace '`', ''
      $privs = @($Matches[1] -split ',' | ForEach-Object { $_.Trim().ToUpperInvariant() } | Sort-Object -Unique) -join ','
      if ($l -match '\bWITH\b.*\bGRANT\s+OPTION\b') { $privs += ',GRANT OPTION' }
      $map[$scope] = $privs
    } elseif ($l -match '^GRANT\s') { $map["(other) $(Hide $l)"] = '?' }
  }
  return $map
}
# Logs in AS the account; returns 'OK', 'DENIED', 'MISSING' or 'GRANTS: <difference>'.
function Test-Account($a) {
  $url = $cur[$a.f][$a.k]
  $cred = if ($url) { Get-UrlPassword $url } else { $null }
  if (-not $cred -or $cred[0] -ne $a.n) { return 'MISSING' }
  $o = New-OptionFile $a.n $cred[1]
  try {
    $r = Invoke-Sql $o "SELECT CURRENT_USER(); SHOW GRANTS FOR CURRENT_USER();" -AllowFail
  } finally { Clear-TempSecrets }
  if ($r.code -ne 0) { if (($r.out -join ' ') -match 'ERROR 1045') { return 'DENIED' } return "ERROR $(Hide (($r.out | Select-Object -First 1) -as [string]))" }
  $got = ConvertTo-GrantMap @($r.out | Select-Object -Skip 1)
  $want = @{ '*.*' = 'USAGE'; "$($a.db).*" = (@($a.g -split ',' | ForEach-Object { $_.Trim().ToUpperInvariant() } | Sort-Object -Unique) -join ',') }
  $diff = @()
  foreach ($s in $want.Keys) { if ($got[$s] -ne $want[$s]) { $diff += "$s has [$($got[$s])] expected [$($want[$s])]" } }
  foreach ($s in $got.Keys) { if (-not $want.ContainsKey($s)) { $diff += "unexpected $s [$($got[$s])]" } }
  if ($diff.Count) { return "GRANTS: $($diff -join '; ')" }
  return 'OK'
}

# ---------------------------------------------------------------- 2. protected folders, stored credentials
Step 'Preparing protected folders (you + SYSTEM; temporary files: you only)'
Initialize-FlowDir (Split-Path -Parent $Base) $true
Initialize-FlowDir $Base $true
foreach ($d in 'production', 'rehearsal') { Initialize-FlowDir (Join-Path $Base $d) $true }
Initialize-FlowDir $script:Scratch $false

Step 'Testing stored FLOW credentials by logging in as each account (no administrator)'
$state = [ordered]@{}
foreach ($a in $accounts) { $state[$a.n] = Test-Account $a; Write-Host ("   {0,-18} {1}" -f $a.n, $state[$a.n]); Log "ACCOUNT $($a.n) $($state[$a.n])" }
$aclProblems = @()
foreach ($k in $files.Keys) { if ([IO.File]::Exists($files[$k].path)) { $p = Test-FlowAcl $files[$k].path $false $files[$k].system; if ($p) { $aclProblems += "$($files[$k].path): $p" } } else { $aclProblems += "$($files[$k].path): missing" } }

if ($VerifyOnly) {
  $need = @($state.Keys | Where-Object { $state[$_] -ne 'OK' })
  $aclProblems | ForEach-Object { Write-Host "   file: $_" -ForegroundColor Yellow; Log "FILE $_" }
  if ($need.Count -or $aclProblems.Count) { Log "VERIFY recovery needed: accounts=$($need -join ',') files=$($aclProblems.Count)"; Write-Host "RECOVERY NEEDED for: $($need -join ', ')" -ForegroundColor Yellow; exit 3 }
  Log 'VERIFY all FLOW credentials, grants and file ACLs OK'; Write-Host 'OK: every FLOW credential authenticates with exactly its intended grants; ACLs as intended.' -ForegroundColor Green; exit 0
}

# ---------------------------------------------------------------- 3. write files before any account change
Step 'Writing protected configuration files (before any database change)'
foreach ($k in $files.Keys) { Save-EnvFile $k }

$needs = @($accounts | Where-Object { $RotatePasswords -or $state[$_.n] -ne 'OK' })
if (-not $needs.Count) { Write-Host '   every FLOW credential already works; grants are re-asserted below.' }
else { Write-Host "   credential recovery needed for: $(($needs | ForEach-Object { "$($_.n) ($($state[$_.n]))" }) -join ', ')" }

# ---------------------------------------------------------------- 4. administrator
Step "MariaDB administrator login for 127.0.0.1:$Port (input hidden, never stored)"
Write-Host '   Needed to create/verify the FLOW databases, set FLOW account passwords and re-assert grants.'
$u = Read-Host "Admin user [$AdminUser]"
if ($u) { $AdminUser = $u }
$sec = Read-Host -AsSecureString 'Admin password'
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try { $adminOpt = New-OptionFile $AdminUser ([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)) }
finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr); $sec.Dispose() }

try {
  $info = ((Invoke-Sql $adminOpt 'SELECT CONCAT(VERSION(),''|'',@@hostname);').out) -join ''
  $version, $dbHost = $info -split '\|', 2
  Write-Host "   server: $version on $dbHost"
  if ($version -notmatch '(?i)mariadb') { Stop-Safe 'the server does not report itself as MariaDB.' }
  if ($dbHost -ine $Computer) { Stop-Safe "the database server host ($dbHost) is not this computer ($Computer)." }

  # ---------------------------------------------------------------- 5. databases
  Step 'Checking FLOW databases (metadata only) and creating missing ones (never dropped, never reset)'
  foreach ($db in 'pdabliss_flow', 'pdabliss_flow_rehearsal', 'pdabliss_flow_restore', 'pdabliss_flow_test', 'pdabliss_flow_shadow') {
    $r = (Invoke-Sql $adminOpt "SELECT COUNT(*), (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db'), (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db' AND TABLE_NAME='_prisma_migrations') FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$db';").out -join ''
    $exists, $tables, $ledger = @($r -split '\s+' | ForEach-Object { [int]$_ })
    if ($exists) {
      Write-Host "   $db exists: $tables table(s), FLOW migration ledger: $(if ($ledger) {'yes'} else {'no'})"
      if ($db -eq 'pdabliss_flow' -and $tables -gt 0 -and -not $ledger) { Stop-Safe 'pdabliss_flow contains tables without a FLOW migration ledger. Ownership must be established first.' }
    } else {
      Invoke-Sql $adminOpt "CREATE DATABASE IF NOT EXISTS ``$db`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" | Out-Null
      Write-Host "   $db created"
    }
    Log "DB $db existed=$exists tables=$tables ledger=$ledger"
  }

  # ---------------------------------------------------------------- 6. accounts
  Step 'FLOW accounts (localhost + 127.0.0.1 only, schema-level grants only)'
  foreach ($a in $accounts) {
    $grant = ''
    foreach ($h in 'localhost', '127.0.0.1') { $grant += "REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$($a.n)'@'$h'; GRANT $($a.g) ON ``$($a.db)``.* TO '$($a.n)'@'$h'; " }
    if ($needs -contains $a) {
      $pw = New-Secret 24
      # Persist FIRST: if anything below fails, the next run finds this credential, sees that it
      # does not authenticate and sets it again. Nothing can be lost between the two steps.
      $cur[$a.f][$a.k] = "mysql://$($a.n):$pw@127.0.0.1:$Port/$($a.db)"
      Save-EnvFile $a.f
      $sql = ''
      foreach ($h in 'localhost', '127.0.0.1') { $sql += "CREATE USER IF NOT EXISTS '$($a.n)'@'$h' IDENTIFIED BY '$pw'; ALTER USER '$($a.n)'@'$h' IDENTIFIED BY '$pw'; " }
      $pw = $null
      Invoke-Sql $adminOpt ($sql + $grant) | Out-Null
      $sql = $null
      $how = 'password set'
    } else {
      Invoke-Sql $adminOpt $grant | Out-Null
      $how = 'kept (working credential), grants re-asserted'
    }
    $check = Test-Account $a
    Write-Host ("   {0,-18} {1}; login as account: {2}" -f $a.n, $how, $check)
    Log "ACCOUNT $($a.n) $how verify=$check"
    if ($check -ne 'OK') { throw "Verification of $($a.n) failed: $check" }
  }
  Invoke-Sql $adminOpt 'FLUSH PRIVILEGES;' | Out-Null
  $global = (Invoke-Sql $adminOpt "SELECT CONCAT(User,'@',Host) FROM mysql.user WHERE User LIKE 'flow\_%' AND (Select_priv='Y' OR Insert_priv='Y' OR Create_priv='Y' OR Drop_priv='Y' OR Super_priv='Y' OR Grant_priv='Y' OR File_priv='Y' OR Create_user_priv='Y' OR Process_priv='Y' OR Reload_priv='Y');").out
  if ($global) { throw "A FLOW account has global privileges ($($global -join ', ')). Not continuing." }
  $hosts = (Invoke-Sql $adminOpt "SELECT CONCAT(User,'@',Host) FROM mysql.user WHERE User LIKE 'flow\_%' ORDER BY 1;").out
  $wild = @($hosts | Where-Object { $_ -notmatch '@(localhost|127\.0\.0\.1)$' })
  if ($wild) { Write-Host "   WARNING: FLOW-named accounts for other hosts exist and were not changed: $($wild -join ', ')" -ForegroundColor Yellow }
  Log "ACCOUNTS present: $($hosts -join ',')"
  Write-Host "   OK: $(@($hosts).Count) FLOW account entries, schema-level privileges only, each verified by logging in."
} finally { Clear-TempSecrets }

# ---------------------------------------------------------------- 7. final file checks
Step 'Verifying protected files'
foreach ($k in $files.Keys) {
  $p = Test-FlowAcl $files[$k].path $false $files[$k].system
  if ($p) { throw "ACL of $($files[$k].path): $p" }
  Write-Host "   $($files[$k].path): $(if ($files[$k].system) { 'you + SYSTEM' } else { 'you only' })"
}
if (@([IO.Directory]::GetFiles($script:Scratch)).Count) { throw "temporary files remain in $($script:Scratch)" }

Write-Host ''
Write-Host 'FLOW database provisioning finished and verified. No migration was applied and no process was started.' -ForegroundColor Green
Write-Host 'Tell Claude Code "provisioning done" - it verifies independently and continues.' -ForegroundColor Green
Log 'DONE'
Pause-End
exit 0
