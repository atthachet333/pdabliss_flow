# PDA BLISS FLOW - EP05 provisioning library (Windows PowerShell 5.1). Dot-source only.
# Used by scripts/flow-db-provision.ps1 (real MariaDB) and scripts/flow-db-provision-test.ps1
# (real non-admin MariaDB tests + simulated server). Nothing here prints a secret.
#
# Secret-file rule (root cause of the 2026-12-01 19:43 failure): every temporary secret file has
# exactly ONE owner and is removed only by that owner (Remove-SecretFile <path>). The bulk wipe
# Clear-AllSecretFiles is for the final exit / trap only. The administrator defaults file belongs to
# the administrator session and is validated (Assert-OptionFile) before every use.

# ---------------------------------------------------------------- context
$script:SecretFiles = [ordered]@{}   # path -> owner tag
$script:ProvLog = $null
$script:UserSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$script:UserName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$script:SystemSid = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')

# Defaults; the entry script redefines Stop-Safe (exit 2). Tests keep the throwing version.
function Step([string]$m) { Write-Host ">> $m" -ForegroundColor Cyan; Log "STEP $m" }
function Stop-Safe([string]$m) { Log "STOPPED $m"; throw "STOP-SAFE: $m" }
function Hide([string]$s) { return (($s -replace '(?i)(password\s*[=:]?\s*)\S+', '$1***') -replace '[0-9a-f]{32,}', '***' -replace '(?i)mysql://[^\s@]+@', 'mysql://***@') }
function Log([string]$m) {
  if ($script:ProvLog) { [IO.File]::AppendAllText($script:ProvLog, ("{0} {1}`r`n" -f (Get-Date -Format 'HH:mm:ss'), (Hide $m)), (New-Object Text.UTF8Encoding($false))) }
}

# ---------------------------------------------------------------- long paths
if (-not ('FlowLongPath' -as [type])) {
  Add-Type -TypeDefinition @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class FlowLongPath {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern uint GetLongPathNameW(string s, StringBuilder l, uint n);
  public static string Get(string p) { var b = new StringBuilder(32768); uint r = GetLongPathNameW(p, b, (uint)b.Capacity); return r == 0 ? null : b.ToString(); }
}
'@
}
function Get-LongPath([string]$Raw) { if (-not $Raw) { return $null }; $long = [FlowLongPath]::Get([Environment]::ExpandEnvironmentVariables($Raw)); if ($long) { return $long.TrimEnd('\') } else { return $null } }

# Profile from Windows (registry ProfileList for the SID = UserProfile folder = USERPROFILE).
function Resolve-FlowProfile {
  $api = Get-LongPath ([Environment]::GetFolderPath('UserProfile'))
  $reg = Get-LongPath ((Get-ItemProperty "HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\ProfileList\$($script:UserSid.Value)" -ErrorAction SilentlyContinue).ProfileImagePath)
  $env_ = Get-LongPath $env:USERPROFILE
  Log "identity user=$($script:UserName) sid=$($script:UserSid.Value) profile(api)=$api profile(registry)=$reg USERPROFILE=$env_ TEMP=$env:TEMP"
  if (-not $api -or $api -ne $reg -or $api -ne $env_) { Stop-Safe "the profile directory is not consistent (api=$api registry=$reg USERPROFILE=$env_)." }
  return $api
}

# ---------------------------------------------------------------- protected filesystem objects
function New-FlowSecurity([bool]$Dir, [bool]$WithSystem) {
  $sec = if ($Dir) { New-Object Security.AccessControl.DirectorySecurity } else { New-Object Security.AccessControl.FileSecurity }
  $sec.SetAccessRuleProtection($true, $false)
  $inh = if ($Dir) { [Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit' } else { [Security.AccessControl.InheritanceFlags]::None }
  $ids = @($script:UserSid) + $(if ($WithSystem) { @($script:SystemSid) } else { @() })
  foreach ($id in $ids) { $sec.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule($id, [Security.AccessControl.FileSystemRights]::FullControl, $inh, [Security.AccessControl.PropagationFlags]::None, [Security.AccessControl.AccessControlType]::Allow))) }
  return $sec
}
# $null when the ACL is exactly: not inherited, FullControl for the intended SIDs, nothing else allowed.
function Test-FlowAcl([string]$Path, [bool]$Dir, [bool]$WithSystem) {
  $acl = if ($Dir) { [IO.Directory]::GetAccessControl($Path) } else { [IO.File]::GetAccessControl($Path) }
  $want = @($script:UserSid.Value) + $(if ($WithSystem) { @($script:SystemSid.Value) } else { @() })
  $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
  $problems = @()
  if (-not $acl.AreAccessRulesProtected) { $problems += 'inherits permissions' }
  foreach ($r in $rules) { if ($r.AccessControlType -eq 'Allow' -and $want -notcontains $r.IdentityReference.Value) { $problems += "extra access for $($r.IdentityReference.Value)" } }
  $full = [Security.AccessControl.FileSystemRights]::FullControl
  foreach ($w in $want) { if (-not ($rules | Where-Object { $_.IdentityReference.Value -eq $w -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band $full) -eq $full })) { $problems += "missing access for $w" } }
  if ($problems) { return ($problems -join '; ') } else { return $null }
}
function Set-FlowAcl([string]$Path, [bool]$Dir, [bool]$WithSystem) {
  $sec = New-FlowSecurity $Dir $WithSystem
  if ($Dir) { [IO.Directory]::SetAccessControl($Path, $sec) } else { [IO.File]::SetAccessControl($Path, $sec) }
  $aclIssue = Test-FlowAcl $Path $Dir $WithSystem
  if ($aclIssue) { throw "Could not protect ${Path}: $aclIssue" }
}
function Initialize-FlowDir([string]$Path, [bool]$WithSystem) {
  if (-not [IO.Directory]::Exists($Path)) { [void][IO.Directory]::CreateDirectory($Path, (New-FlowSecurity $true $WithSystem)); Log "CREATED dir $Path" }
  $aclIssue = Test-FlowAcl $Path $true $WithSystem
  if ($aclIssue) { Log "ACL of $Path was not as intended ($aclIssue): restricting"; Set-FlowAcl $Path $true $WithSystem }
}

# ---------------------------------------------------------------- secret files (single owner each)
function Register-SecretFile([string]$Path, [string]$Owner) { $script:SecretFiles[$Path] = $Owner }
# Overwrite, then delete, then unregister. .NET only (no PowerShell provider path handling). Never throws.
# Deletion is not forensic erasure; the overwrite only reduces what remains in the file's clusters.
function Remove-SecretFile([string]$Path) {
  $ok = $false
  try {
    if ([IO.File]::Exists($Path)) {
      $len = (New-Object IO.FileInfo($Path)).Length
      $fs = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Write, [IO.FileShare]::None)
      try { $fs.Write((New-Object byte[] ([Math]::Max(1, $len))), 0, $len); $fs.Flush($true) } finally { $fs.Close() }
      [IO.File]::Delete($Path)
    }
    $ok = -not [IO.File]::Exists($Path)
  } catch { $ok = $false }
  if ($ok -and $script:SecretFiles.Contains($Path)) { $script:SecretFiles.Remove($Path) }
  if (-not $ok) { Log "WARNING could not remove secret file $Path" }
  return $ok
}
function Clear-AllSecretFiles { foreach ($secretPath in @($script:SecretFiles.Keys)) { [void](Remove-SecretFile $secretPath) } }

# Protected file written atomically; restrictive ACL from the first byte.
function Write-ProtectedFile([string]$Path, [string]$Content, [bool]$WithSystem) {
  $tmp = "$Path.tmp-$([guid]::NewGuid().ToString('N'))"
  Register-SecretFile $tmp 'write-temp'
  $bytes = (New-Object Text.UTF8Encoding($false)).GetBytes($Content)
  $fs = New-Object IO.FileStream($tmp, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]'Write, ReadPermissions, ChangePermissions', [IO.FileShare]::None, 4096, [IO.FileOptions]::WriteThrough, (New-FlowSecurity $false $WithSystem))
  try { $fs.Write($bytes, 0, $bytes.Length); $fs.Flush($true) } finally { $fs.Close() }
  # [NullString]::Value: PowerShell would pass $null to a .NET string parameter as "" (invalid path).
  if ([IO.File]::Exists($Path)) { [IO.File]::Replace($tmp, $Path, [NullString]::Value) } else { [IO.File]::Move($tmp, $Path) }
  $script:SecretFiles.Remove($tmp)
  Set-FlowAcl $Path $false $WithSystem # Replace keeps the old file's ACL; enforce the intended one
}

# MariaDB defaults file in the user-only scratch folder. Returns a handle object; the caller owns it.
function New-OptionFile([string]$User, [string]$Password, [string]$Owner) {
  $optPath = Join-Path $script:Scratch ("opt-{0}.cnf" -f [guid]::NewGuid().ToString('N'))
  $esc = ($Password -replace '\\', '\\') -replace '"', '\"'
  Write-ProtectedFile $optPath ("[client]`r`nuser=$User`r`npassword=`"$esc`"`r`nhost=127.0.0.1`r`nport=$($script:Port)`r`ndefault-character-set=utf8mb4`r`n") $false
  Register-SecretFile $optPath $Owner
  return [pscustomobject]@{ Path = $optPath; Owner = $Owner; Created = (New-Object IO.FileInfo($optPath)).CreationTimeUtc.Ticks }
}
# The file must be the same file we created, still user-only and readable - checked before EVERY use.
function Assert-OptionFile($Opt) {
  if (-not $Opt -or -not [IO.File]::Exists($Opt.Path)) { throw "defaults file of '$($Opt.Owner)' no longer exists (internal error: removed by another operation)" }
  if ((New-Object IO.FileInfo($Opt.Path)).CreationTimeUtc.Ticks -ne $Opt.Created) { throw "defaults file of '$($Opt.Owner)' was replaced" }
  $aclIssue = Test-FlowAcl $Opt.Path $false $false
  if ($aclIssue) { throw "defaults file of '$($Opt.Owner)' has an unexpected ACL: $aclIssue" }
  $fs = [IO.File]::Open($Opt.Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read); $fs.Close()
}

# ---------------------------------------------------------------- run lock (released by Windows even if the window is killed)
function Lock-FlowProvision([string]$Base) {
  try { return New-Object IO.FileStream((Join-Path $Base '.provision.lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None, 1, [IO.FileOptions]::DeleteOnClose) }
  catch { Stop-Safe 'another provisioning run is active (lock held).' }
}
# Leftovers of runs that were killed (no trap): everything in the scratch folder; old-style %TEMP% files.
function Clear-StaleSecretFiles {
  foreach ($dir in @((Get-LongPath $env:TEMP), $script:Scratch)) {
    if ($dir -and [IO.Directory]::Exists($dir)) {
      foreach ($old in [IO.Directory]::GetFiles($dir, $(if ($dir -eq $script:Scratch) { '*' } else { 'flow-prov-*.cnf' }))) { Log "removing leftover temporary secret file $old : $(Remove-SecretFile $old)" }
    }
  }
}

# ---------------------------------------------------------------- configuration model
function Read-EnvFile([string]$File) {
  $h = [ordered]@{}
  if ([IO.File]::Exists($File)) { foreach ($line in [IO.File]::ReadAllLines($File)) { if ($line -match '^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() } } }
  return $h
}
function New-Secret([int]$Bytes = 24) {
  $b = New-Object byte[] $Bytes
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  return ([BitConverter]::ToString($b) -replace '-', '').ToLowerInvariant()
}
function Get-UrlPassword([string]$Url) { if ($Url -match '^mysql://([^:]+):([^@]+)@') { return @($Matches[1], [Uri]::UnescapeDataString($Matches[2])) }; return $null }

function Initialize-FlowProvisionModel([string]$Base, [string]$Computer, [int]$Port) {
  $script:Base = $Base; $script:Scratch = Join-Path $Base '.provision'; $script:Computer = $Computer; $script:Port = $Port
  # Windows PowerShell 5.1 / .NET Framework: 259-character path limit. Longest path created here:
  # <scratch>\opt-<32>.cnf.tmp-<32> (78 characters below the scratch folder).
  if (($script:Scratch.Length + 78) -gt 259) { Stop-Safe "the configuration folder path is too long for Windows PowerShell 5.1 ($($script:Scratch.Length + 78) > 259 characters): $Base" }
  $script:Files = [ordered]@{
    production = @{ path = Join-Path $Base 'production\production.env'; system = $true; header = "PDA BLISS FLOW production deployment configuration ($Computer)" }
    prodBackup = @{ path = Join-Path $Base 'production\backup.env'; system = $true; header = 'FLOW production backup account (read-only)' }
    rehearsal  = @{ path = Join-Path $Base 'rehearsal\rehearsal.env'; system = $true; header = "PDA BLISS FLOW rehearsal deployment configuration ($Computer)" }
    rehBackup  = @{ path = Join-Path $Base 'rehearsal\backup.env'; system = $true; header = 'FLOW rehearsal backup account (read-only)' }
    restore    = @{ path = Join-Path $Base 'restore.env'; system = $true; header = 'FLOW isolated restore-drill scratch account' }
    test       = @{ path = Join-Path $Base 'test.env'; system = $false; header = 'FLOW guarded automated-test and shadow accounts' }
  }
  $script:Accounts = @(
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
  $script:Databases = @('pdabliss_flow', 'pdabliss_flow_rehearsal', 'pdabliss_flow_restore', 'pdabliss_flow_test', 'pdabliss_flow_shadow')
  $script:Common = [ordered]@{
    NODE_ENV = 'production'; FLOW_DEPLOYMENT_HOST = $Computer; FLOW_DB_EXPECTED_HOST = '127.0.0.1'; FLOW_DB_EXPECTED_PORT = "$Port"
    API_HOST = '127.0.0.1'; PUBLIC_BASE_URL = 'https://flow.pdabliss.com'; CORS_ORIGINS = 'https://flow.pdabliss.com'
    FLOW_OUTBOUND_MODE = 'DISABLED'; FLOW_WORKER_POLL_MS = '15000'; FLOW_WORKER_BATCH = '20'
    LINE_LOGIN_CHANNEL_ID = '2012804685'; LINE_LIFF_ID = '2012804685-QPWPdFGL'
  }
  $script:Cur = @{}; foreach ($k in $script:Files.Keys) { $script:Cur[$k] = Read-EnvFile $script:Files[$k].path }
}
function Save-EnvFile([string]$Key) {
  $v = $script:Cur[$Key]; $out = [ordered]@{}
  if ($Key -in 'production', 'rehearsal') {
    $out['FLOW_DEPLOYMENT'] = $Key
    foreach ($k in $script:Common.Keys) { $out[$k] = if ($v.Contains($k)) { $v[$k] } else { $script:Common[$k] } }
    $out['FLOW_DEPLOYMENT_HOST'] = $script:Computer
    $out['API_PORT'] = if ($v.Contains('API_PORT')) { $v['API_PORT'] } elseif ($Key -eq 'production') { '6768' } else { '36768' }
    $out['GATEWAY_PORT'] = if ($v.Contains('GATEWAY_PORT')) { $v['GATEWAY_PORT'] } elseif ($Key -eq 'production') { '6769' } else { '36769' }
    if (-not $v.Contains('SESSION_SECRET')) { $v['SESSION_SECRET'] = New-Secret 48 }
  }
  foreach ($k in $v.Keys) { if (-not $out.Contains($k)) { $out[$k] = $v[$k] } }
  $lines = @("# $($script:Files[$Key].header)", '# Managed by scripts/flow-db-provision.ps1 and scripts/flow-set-secret.ps1. Never commit or paste into chat.')
  foreach ($k in $out.Keys) { $lines += "$k=$($out[$k])" }
  Write-ProtectedFile $script:Files[$Key].path (($lines -join "`r`n") + "`r`n") $script:Files[$Key].system
  Log "WROTE $($script:Files[$Key].path) keys=$((@($out.Keys)) -join ',')"
}
# SHOW GRANTS lists privileges in MariaDB's canonical order: compare privilege SETS per scope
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

# ---------------------------------------------------------------- provider dispatch
# A provider is a [pscustomobject] with .kind ('Real' or a test double). Operations are functions
# named Provider<kind>_<op>, resolved at call time (no closures: PS 5.1 closures lose script scope).
function Invoke-Provider($P, [string]$Op, $A = @{}) { return & "Provider$($P.kind)_$Op" $P $A }

# Logs in AS the account; 'OK' | 'DENIED' | 'MISSING' | 'WRONG-USER ...' | 'GRANTS: ...' | 'ERROR ...'
function Test-FlowAccount($P, $Acct) {
  $url = $script:Cur[$Acct.f][$Acct.k]
  $cred = if ($url) { Get-UrlPassword $url } else { $null }
  if (-not $cred -or $cred[0] -ne $Acct.n) { return 'MISSING' }
  $r = Invoke-Provider $P 'LoginAs' @{ user = $cred[0]; password = $cred[1] }
  $cred = $null
  if ($r.code -ne 0) { if (($r.out -join ' ') -match 'ERROR 1045') { return 'DENIED' }; return "ERROR $(Get-SqlError $r.out $r.code)" }
  if (($r.out | Select-Object -First 1) -notmatch "^$([regex]::Escape($Acct.n))@") { return "WRONG-USER $(($r.out | Select-Object -First 1))" }
  $got = ConvertTo-GrantMap @($r.out | Select-Object -Skip 1)
  $want = @{ '*.*' = 'USAGE'; "$($Acct.db).*" = (@($Acct.g -split ',' | ForEach-Object { $_.Trim().ToUpperInvariant() } | Sort-Object -Unique) -join ',') }
  $diff = @()
  foreach ($s in $want.Keys) { if ($got[$s] -ne $want[$s]) { $diff += "$s has [$($got[$s])] expected [$($want[$s])]" } }
  foreach ($s in $got.Keys) { if (-not $want.ContainsKey($s)) { $diff += "unexpected $s [$($got[$s])]" } }
  if ($diff.Count) { return "GRANTS: $($diff -join '; ')" }
  return 'OK'
}

# ---------------------------------------------------------------- real provider (mariadb.exe)
function New-RealProvider([string]$Client) { return [pscustomobject]@{ kind = 'Real'; client = $Client; admin = $null } }
# Only the server's "ERROR nnnn (state): message" line is ever surfaced. On a failed batch statement
# mariadb.exe also echoes the statement text, which can contain a password: never surface that.
function Get-SqlError([string[]]$Lines, [int]$Code) {
  $e = @($Lines | Where-Object { $_ -match '^ERROR \d+' } | Select-Object -First 1)
  if ($e.Count) { return (Hide $e[0]) } else { return "mariadb.exe exit code $Code (no ERROR line)" }
}
function Invoke-FlowSql([string]$Client, $Opt, [string]$Sql, [switch]$AllowFail) {
  Assert-OptionFile $Opt
  $ErrorActionPreference = 'Continue' # PS 5.1: native stderr must not abort; the exit code decides
  $out = @($Sql | & $Client "--defaults-extra-file=$($Opt.Path)" --batch --skip-column-names 2>&1 | ForEach-Object { "$_" })
  $code = $LASTEXITCODE
  if ($code -ne 0 -and -not $AllowFail) { throw "MariaDB command failed: $(Get-SqlError $out $code)" }
  return [pscustomobject]@{ code = $code; out = $out }
}
function ProviderReal_LoginAs($P, $A) {
  $o = New-OptionFile $A.user $A.password 'account-login'
  try { return Invoke-FlowSql $P.client $o 'SELECT CURRENT_USER(); SHOW GRANTS FOR CURRENT_USER();' -AllowFail }
  finally { [void](Remove-SecretFile $o.Path) } # only ITS OWN file
}
function ProviderReal_OpenAdmin($P, $A) { $P.admin = New-OptionFile $A.user $A.password 'admin-session'; Log 'ADMIN session opened' }
function ProviderReal_CloseAdmin($P, $A) { if ($P.admin) { [void](Remove-SecretFile $P.admin.Path); $P.admin = $null; Log 'ADMIN session closed' } }
function ProviderReal_Admin($P, $A) { if (-not $P.admin) { throw 'administrator session is not open' }; return (Invoke-FlowSql $P.client $P.admin $A.sql).out }
function ProviderReal_ServerInfo($P, $A) { $v, $h = ((ProviderReal_Admin $P @{ sql = "SELECT CONCAT(VERSION(),'|',@@hostname);" }) -join '') -split '\|', 2; return @{ version = $v; host = $h } }
function ProviderReal_DbState($P, $A) {
  $db = $A.db
  $r = (ProviderReal_Admin $P @{ sql = "SELECT COUNT(*), (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db'), (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db' AND TABLE_NAME='_prisma_migrations') FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$db';" }) -join ''
  $e, $t, $l = @($r -split '\s+' | ForEach-Object { [int]$_ }); return @{ exists = $e; tables = $t; ledger = $l }
}
function ProviderReal_CreateDb($P, $A) { [void](ProviderReal_Admin $P @{ sql = "CREATE DATABASE IF NOT EXISTS ``$($A.db)`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" }) }
# Pure SQL builder (tested; also used by the test double). Password: 48 hex chars, nothing to escape.
function Get-SetAccountSql($Acct, [string]$Password) {
  if ($Password -notmatch '^[0-9a-f]{48}$') { throw 'refusing to build account SQL: password is not a generated 48-hex secret' }
  $sql = ''
  foreach ($h in 'localhost', '127.0.0.1') { $sql += "CREATE USER IF NOT EXISTS '$($Acct.n)'@'$h' IDENTIFIED BY '$Password'; ALTER USER '$($Acct.n)'@'$h' IDENTIFIED BY '$Password'; REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$($Acct.n)'@'$h'; GRANT $($Acct.g) ON ``$($Acct.db)``.* TO '$($Acct.n)'@'$h'; " }
  return $sql
}
function ProviderReal_SetAccount($P, $A) { [void](ProviderReal_Admin $P @{ sql = (Get-SetAccountSql $A.acct $A.password) }) }
function ProviderReal_FinalChecks($P, $A) {
  [void](ProviderReal_Admin $P @{ sql = 'FLUSH PRIVILEGES;' })
  $global = @(ProviderReal_Admin $P @{ sql = "SELECT CONCAT(User,'@',Host) FROM mysql.user WHERE User LIKE 'flow\_%' AND (Select_priv='Y' OR Insert_priv='Y' OR Create_priv='Y' OR Drop_priv='Y' OR Super_priv='Y' OR Grant_priv='Y' OR File_priv='Y' OR Create_user_priv='Y' OR Process_priv='Y' OR Reload_priv='Y');" })
  $hosts = @(ProviderReal_Admin $P @{ sql = "SELECT CONCAT(User,'@',Host) FROM mysql.user WHERE User LIKE 'flow\_%' ORDER BY 1;" })
  return @{ global = $global; hosts = $hosts }
}

# ---------------------------------------------------------------- orchestration (shared by real and simulated runs)
# $OpenAdmin: scriptblock that opens the administrator session on $P (prompts in the real script).
# Returns a summary. Throws on any failure; the caller's trap/finally removes all secret files.
function Invoke-FlowProvisionCore($P, [scriptblock]$OpenAdmin, [switch]$VerifyOnly, [switch]$RotatePasswords) {
  Step 'Preparing protected folders (you + SYSTEM; temporary files: you only)'
  Initialize-FlowDir (Split-Path -Parent $script:Base) $true
  Initialize-FlowDir $script:Base $true
  foreach ($d in 'production', 'rehearsal') { Initialize-FlowDir (Join-Path $script:Base $d) $true }
  Initialize-FlowDir $script:Scratch $false
  Clear-StaleSecretFiles

  Step 'Testing stored FLOW credentials by logging in as each account (no administrator)'
  $state = [ordered]@{}
  foreach ($a in $script:Accounts) { $state[$a.n] = Test-FlowAccount $P $a; Write-Host ("   {0,-18} {1}" -f $a.n, $state[$a.n]); Log "ACCOUNT $($a.n) $($state[$a.n])" }
  $aclProblems = @(foreach ($k in $script:Files.Keys) { $f = $script:Files[$k]; if ([IO.File]::Exists($f.path)) { $aclIssue = Test-FlowAcl $f.path $false $f.system; if ($aclIssue) { "$($f.path): $aclIssue" } } else { "$($f.path): missing" } })
  $needs = @($script:Accounts | Where-Object { $RotatePasswords -or $state[$_.n] -ne 'OK' })
  if ($VerifyOnly) { return [pscustomobject]@{ mode = 'verify'; state = $state; needs = @($needs | ForEach-Object { $_.n }); fileProblems = $aclProblems; adminUsed = $false } }

  Step 'Writing protected configuration files (before any database change)'
  foreach ($k in $script:Files.Keys) { Save-EnvFile $k }
  if (-not $needs.Count) {
    Write-Host '   every FLOW credential authenticates with exactly its intended grants: no administrator login needed.'
    Log 'NO-ADMIN all accounts OK'
    return [pscustomobject]@{ mode = 'provision'; state = $state; needs = @(); fileProblems = @(); adminUsed = $false }
  }
  Write-Host "   recovery needed for: $(($needs | ForEach-Object { "$($_.n) ($($state[$_.n]))" }) -join ', ')"

  Step "MariaDB administrator login (accounts to recover: $(($needs | ForEach-Object n) -join ', '))"
  & $OpenAdmin
  try {
    $si = Invoke-Provider $P 'ServerInfo'
    Write-Host "   server: $($si.version) on $($si.host)"
    if ($si.version -notmatch '(?i)mariadb') { Stop-Safe 'the server does not report itself as MariaDB.' }
    if ($si.host -ine $script:Computer) { Stop-Safe "the database server host ($($si.host)) is not this computer ($($script:Computer))." }

    Step 'FLOW databases (metadata only; created only if missing, never dropped or reset)'
    foreach ($db in $script:Databases) {
      $s = Invoke-Provider $P 'DbState' @{ db = $db }
      if ($s.exists) {
        if ($db -eq 'pdabliss_flow' -and $s.tables -gt 0 -and -not $s.ledger) { Stop-Safe 'pdabliss_flow contains tables without a FLOW migration ledger. Ownership must be established first.' }
        Write-Host "   $db exists: $($s.tables) table(s), ledger: $(if ($s.ledger) {'yes'} else {'no'})"
      } else { Invoke-Provider $P 'CreateDb' @{ db = $db } | Out-Null; Write-Host "   $db created" }
      Log "DB $db existed=$($s.exists) tables=$($s.tables) ledger=$($s.ledger)"
    }

    Step 'Recovering FLOW account credentials (persist first, apply, verify by login)'
    foreach ($a in $script:Accounts) {
      if ($needs -notcontains $a) { Write-Host ("   {0,-18} kept (working credential, grants verified)" -f $a.n); continue }
      $pw = New-Secret 24
      # 1) persist: a failure after this point leaves a stored credential that does not (yet)
      #    authenticate - the next run detects DENIED and recovers this account only.
      $script:Cur[$a.f][$a.k] = "mysql://$($a.n):$pw@127.0.0.1:$($script:Port)/$($a.db)"
      Save-EnvFile $a.f
      # 2) apply (administrator session)
      Invoke-Provider $P 'SetAccount' @{ acct = $a; password = $pw } | Out-Null
      $pw = $null
      # 3) verify by logging in as the account (own temporary file; the admin file is untouched)
      $check = Test-FlowAccount $P $a
      Write-Host ("   {0,-18} password set; login as account: {1}" -f $a.n, $check)
      Log "ACCOUNT $($a.n) set verify=$check"
      if ($check -ne 'OK') { throw "Verification of $($a.n) failed: $check" }
      $state[$a.n] = 'OK'
    }
    $fc = Invoke-Provider $P 'FinalChecks'
    if (@($fc.global).Count) { throw "A FLOW account has global privileges ($($fc.global -join ', ')). Not continuing." }
    $wild = @($fc.hosts | Where-Object { $_ -notmatch '@(localhost|127\.0\.0\.1)$' })
    if ($wild.Count) { Write-Host "   WARNING: FLOW-named accounts for other hosts exist and were not changed: $($wild -join ', ')" -ForegroundColor Yellow }
    Log "ACCOUNTS present: $($fc.hosts -join ',')"
  } finally { Invoke-Provider $P 'CloseAdmin' | Out-Null }

  Step 'Final verification (every account by login, every file ACL, no temporary files)'
  foreach ($a in $script:Accounts) { $c = Test-FlowAccount $P $a; if ($c -ne 'OK') { throw "Final verification of $($a.n): $c" } }
  foreach ($k in $script:Files.Keys) { $f = $script:Files[$k]; $aclIssue = Test-FlowAcl $f.path $false $f.system; if ($aclIssue) { throw "ACL of $($f.path): $aclIssue" } }
  if (@([IO.Directory]::GetFiles($script:Scratch)).Count -or $script:SecretFiles.Count) { throw 'temporary secret files remain' }
  Write-Host "   all $($script:Accounts.Count) FLOW accounts authenticate with exactly their intended grants; files protected."
  return [pscustomobject]@{ mode = 'provision'; state = $state; needs = @($needs | ForEach-Object { $_.n }); fileProblems = @(); adminUsed = $true }
}

# ---------------------------------------------------------------- administrator prompt (shared by every owner-run script)
# Masked console prompt; -FromStdin (automated tests only) reads two lines from REDIRECTED stdin.
function Open-FlowAdminSession($P, [string]$DefaultUser = 'root', [switch]$FromStdin) {
  if ($FromStdin) {
    if (-not [Console]::IsInputRedirected) { Stop-Safe '-CredentialFromStdin requires redirected standard input.' }
    $user = [Console]::In.ReadLine(); $secret = [Console]::In.ReadLine()
    try { Invoke-Provider $P 'OpenAdmin' @{ user = $user; password = $secret } | Out-Null } finally { $secret = $null }
    return
  }
  Write-Host '   MariaDB administrator login. Input is hidden and never stored.'
  $typed = Read-Host "Admin user [$DefaultUser]"
  $user = if ($typed) { $typed } else { $DefaultUser }
  $sec = Read-Host -AsSecureString 'Admin password'
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try { Invoke-Provider $P 'OpenAdmin' @{ user = $user; password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } | Out-Null }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr); $sec.Dispose() }
}

# ---------------------------------------------------------------- PUBLIC role hardening (EP05)
# MariaDB 12 installer defaults: all table privileges on `test`.* and `test\_%`.* granted to PUBLIC.
$script:PublicDefaultPrivs = 'SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, REFERENCES, INDEX, ALTER, CREATE TEMPORARY TABLES, LOCK TABLES, CREATE VIEW, SHOW VIEW, CREATE ROUTINE, EVENT, TRIGGER, DELETE HISTORY, SHOW CREATE ROUTINE'
$script:PublicDefaultDbs = @('test', 'test\_%')
# A PUBLIC grant line (canonical, single backslashes) -> @{ db; privs; statement }; $null if not a PUBLIC schema grant.
function ConvertFrom-PublicGrantLine([string]$Line) {
  if ($Line -notmatch '^GRANT\s+([A-Z ,]+?)\s+ON\s+`([^`]+)`\.\*\s+TO\s+PUBLIC\s*;?$') { return $null }
  return @{ db = $Matches[2]; privs = $Matches[1]; statement = "GRANT $($Matches[1]) ON ``$($Matches[2])``.* TO PUBLIC" }
}
# Only statements of exactly this shape may ever be executed by a rollback.
function Assert-PublicGrantStatement([string]$Statement) {
  if ($Statement -cnotmatch '^GRANT [A-Z ,]+ ON `(test|test\\_%)`\.\* TO PUBLIC$') { throw "refusing to execute an unexpected PUBLIC statement: $(Hide $Statement)" }
}
function Assert-PublicDb([string]$Db) { if ($script:PublicDefaultDbs -cnotcontains $Db) { throw "refusing to revoke PUBLIC on an unexpected database: $Db" } }

# Account check from the account's FULL SHOW GRANTS (PUBLIC included) - same reading as policy.ts.
function Test-FlowAccountEffective($P, $Acct) {
  $url = $script:Cur[$Acct.f][$Acct.k]; $cred = if ($url) { Get-UrlPassword $url } else { $null }
  if (-not $cred) { return 'MISSING' }
  $r = Invoke-Provider $P 'QueryAs' @{ user = $cred[0]; password = $cred[1]; sql = 'SHOW GRANTS;' }
  $cred = $null
  if ($r.code -ne 0) { return "LOGIN $(Get-SqlError $r.out $r.code)" }
  $map = ConvertTo-GrantMap @($r.out | ForEach-Object { $_ -replace '\\\\', '\' }) # --batch doubles backslashes
  $own = @($Acct.g -split ',' | ForEach-Object { $_.Trim().ToUpperInvariant() } | Sort-Object -Unique) -join ','
  $extra = @($map.Keys | Where-Object { $_ -notin '*.*', "$($Acct.db).*" })
  if ($map['*.*'] -ne 'USAGE' -or $map["$($Acct.db).*"] -ne $own -or $extra.Count) { return "EFFECTIVE: $((@($extra) | Sort-Object) -join ', ')" }
  return 'OK'
}

# Real provider ops for the hardening (read ops run as the FLOW runtime account, never as admin).
function ProviderReal_QueryAs($P, $A) {
  $o = New-OptionFile $A.user $A.password 'account-query'
  try { return Invoke-FlowSql $P.client $o $A.sql -AllowFail } finally { [void](Remove-SecretFile $o.Path) }
}
function Get-RuntimeReaderCred { $acct = $script:Accounts | Where-Object n -eq 'flow_prod_app'; $c = Get-UrlPassword $script:Cur[$acct.f][$acct.k]; if (-not $c) { throw 'the FLOW runtime credential is missing (flow-db-provision.ps1 -VerifyOnly)' }; return $c }
function ProviderReal_PublicGrants($P, $A) {
  $c = Get-RuntimeReaderCred
  $r = ProviderReal_QueryAs $P @{ user = $c[0]; password = $c[1]; sql = 'SHOW GRANTS FOR PUBLIC;' }; $c = $null
  if ($r.code -ne 0) { throw "could not read PUBLIC grants: $(Get-SqlError $r.out $r.code)" }
  # --batch output doubles backslashes; return canonical lines.
  return @($r.out | Where-Object { $_ -match '^GRANT\s' } | ForEach-Object { $_ -replace '\\\\', '\' })
}
function ProviderReal_TestDbObjects($P, $A) {
  $c = Get-RuntimeReaderCred
  $sql = "SELECT (SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='test' OR TABLE_SCHEMA LIKE 'test\_%') + (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA='test' OR ROUTINE_SCHEMA LIKE 'test\_%') + (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA='test' OR EVENT_SCHEMA LIKE 'test\_%');"
  $r = ProviderReal_QueryAs $P @{ user = $c[0]; password = $c[1]; sql = $sql }; $c = $null
  if ($r.code -ne 0) { throw "could not count objects in the test databases: $(Get-SqlError $r.out $r.code)" }
  return [int](($r.out) -join '')
}
# Every privilege row on the server (information_schema + roles_mapping: grantee and privilege,
# never password hashes). Compared as SETS before and after the revoke.
function ProviderReal_PrivilegeRows($P, $A) {
  $sql = "SELECT CONCAT('U|',GRANTEE,'|',PRIVILEGE_TYPE,'|',IS_GRANTABLE) FROM information_schema.USER_PRIVILEGES UNION ALL SELECT CONCAT('S|',GRANTEE,'|',TABLE_SCHEMA,'|',PRIVILEGE_TYPE,'|',IS_GRANTABLE) FROM information_schema.SCHEMA_PRIVILEGES UNION ALL SELECT CONCAT('T|',GRANTEE,'|',TABLE_SCHEMA,'|',TABLE_NAME,'|',PRIVILEGE_TYPE,'|',IS_GRANTABLE) FROM information_schema.TABLE_PRIVILEGES UNION ALL SELECT CONCAT('C|',GRANTEE,'|',TABLE_SCHEMA,'|',TABLE_NAME,'|',COLUMN_NAME,'|',PRIVILEGE_TYPE,'|',IS_GRANTABLE) FROM information_schema.COLUMN_PRIVILEGES UNION ALL SELECT CONCAT('R|',User,'|',Host,'|',Role,'|',Admin_option) FROM mysql.roles_mapping;"
  return @(ProviderReal_Admin $P @{ sql = $sql } | ForEach-Object { $_ -replace '\\\\', '\' })
}
function Get-PrivilegeFingerprint([string[]]$Rows) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $hex = ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes((@($Rows | Sort-Object -CaseSensitive) -join "`n")))) -replace '-', '').ToLowerInvariant()
  return @{ rows = @($Rows).Count; sha256 = $hex }
}
# Allowed differences: rows REMOVED that are PUBLIC grants on the two default databases (whatever
# the grantee formatting). Anything added, or any other row removed, is an unintended change.
function Compare-PrivilegeRows([string[]]$Before, [string[]]$After) {
  $b = New-Object 'Collections.Generic.HashSet[string]' ([string[]]@($Before)), ([StringComparer]::Ordinal)
  $f = New-Object 'Collections.Generic.HashSet[string]' ([string[]]@($After)), ([StringComparer]::Ordinal)
  $added = @($After | Where-Object { -not $b.Contains($_) })
  $removed = @($Before | Where-Object { -not $f.Contains($_) })
  $allowed = @($removed | Where-Object { $_ -match '^S\|[^|]*PUBLIC[^|]*\|(test|test\\_%)\|' })
  $unexpected = @($removed | Where-Object { $_ -notmatch '^S\|[^|]*PUBLIC[^|]*\|(test|test\\_%)\|' })
  return @{ added = $added; removedPublic = $allowed; removedOther = $unexpected; ok = (-not $added.Count -and -not $unexpected.Count) }
}
function ProviderReal_RevokePublic($P, $A) { Assert-PublicDb $A.db; [void](ProviderReal_Admin $P @{ sql = "REVOKE ALL PRIVILEGES ON ``$($A.db)``.* FROM PUBLIC;" }) }
function ProviderReal_GrantPublic($P, $A) { Assert-PublicGrantStatement $A.statement; [void](ProviderReal_Admin $P @{ sql = "$($A.statement);" }) }

# Orchestration. Evidence of the ORIGINAL grants is written once (never overwritten) and is the only
# source for a rollback. Revokes only what is present (resumable after a partial run).
function Invoke-FlowPublicHardeningCore($P, [scriptblock]$OpenAdmin, [string]$EvidencePath, [switch]$Rollback) {
  Step 'Reading PUBLIC grants (as the FLOW runtime account, no administrator)'
  $now = @(Invoke-Provider $P 'PublicGrants' | ForEach-Object { ConvertFrom-PublicGrantLine $_ })
  $rawCount = @(Invoke-Provider $P 'PublicGrants').Count
  if ($now.Count -ne $rawCount) { Stop-Safe 'PUBLIC holds grants that are not schema grants of the expected form. Not touching them.' }
  Write-Host "   PUBLIC grants now: $(if ($now.Count) { ($now | ForEach-Object db) -join ', ' } else { 'none' })"
  Log "PUBLIC now: $(($now | ForEach-Object db) -join ',')"
  if (-not [IO.File]::Exists($EvidencePath)) {
    if ($Rollback) { Stop-Safe "no evidence of the original PUBLIC grants ($EvidencePath); rollback is not possible." }
    foreach ($g in $now) { if ($script:PublicDefaultDbs -cnotcontains $g.db -or $g.privs -ne $script:PublicDefaultPrivs) { Stop-Safe "PUBLIC grant on '$($g.db)' is not the known installer default. Not touching it." } }
    if (-not $now.Count) { Write-Host '   nothing to capture: PUBLIC holds no grants.' }
    $ev = [ordered]@{ capturedAt = (Get-Date).ToString('o'); server = $script:Computer; grants = @($now | ForEach-Object { [ordered]@{ db = $_.db; statement = $_.statement } }) }
    [IO.File]::WriteAllText($EvidencePath, ($ev | ConvertTo-Json -Depth 4), (New-Object Text.UTF8Encoding($false)))
    Log "EVIDENCE written $EvidencePath grants=$($now.Count)"
  }
  $orig = @((Get-Content -Raw -LiteralPath $EvidencePath | ConvertFrom-Json).grants)
  foreach ($g in $orig) { Assert-PublicGrantStatement $g.statement }
  $foreign = @($now | Where-Object { $db = $_.db; $st = $_.statement; -not ($orig | Where-Object { $_.db -ceq $db -and $_.statement -ceq $st }) })
  if ($foreign.Count) { Stop-Safe "PUBLIC holds grants that differ from the recorded originals ($(($foreign | ForEach-Object db) -join ', ')). Not touching them." }

  if ($Rollback) {
    $missing = @($orig | Where-Object { $db = $_.db; -not ($now | Where-Object { $_.db -ceq $db }) })
    if (-not $missing.Count) { Write-Host '   nothing to restore: all recorded grants are present.'; Log 'ROLLBACK nothing to restore'; return [pscustomobject]@{ action = 'none'; adminUsed = $false } }
    & $OpenAdmin
    try { foreach ($m in $missing) { Invoke-Provider $P 'GrantPublic' @{ statement = $m.statement } | Out-Null; Log "GRANTED PUBLIC $($m.db)" } }
    finally { Invoke-Provider $P 'CloseAdmin' | Out-Null }
    $after = @(Invoke-Provider $P 'PublicGrants' | ForEach-Object { ConvertFrom-PublicGrantLine $_ })
    $same = ($after.Count -eq $orig.Count) -and -not @($orig | Where-Object { $db = $_.db; $st = $_.statement; -not ($after | Where-Object { $_.db -ceq $db -and $_.statement -ceq $st }) }).Count
    if (-not $same) { throw 'after rollback, PUBLIC grants do not equal the recorded originals' }
    Write-Host "   restored exactly the $($orig.Count) recorded PUBLIC grant(s)."
    return [pscustomobject]@{ action = 'rollback'; restored = @($missing | ForEach-Object db); adminUsed = $true }
  }

  $admin = $false; $fpBefore = $null; $fpAfter = $null
  if ($now.Count) {
    $objects = Invoke-Provider $P 'TestDbObjects'
    Write-Host "   tables/routines/events in test databases: $objects"
    if ($objects -gt 0) { Stop-Safe "the test databases contain $objects object(s); something may use them. Not touching PUBLIC grants." }
    & $OpenAdmin; $admin = $true
    try {
      $si = Invoke-Provider $P 'ServerInfo'
      if ($si.host -ine $script:Computer) { Stop-Safe "the database server host ($($si.host)) is not this computer." }
      $rowsBefore = @(Invoke-Provider $P 'PrivilegeRows'); $fpBefore = Get-PrivilegeFingerprint $rowsBefore
      Log "PRIVILEGES before rows=$($fpBefore.rows) sha256=$($fpBefore.sha256)"
      foreach ($g in $now) { Invoke-Provider $P 'RevokePublic' @{ db = $g.db } | Out-Null; Log "REVOKED PUBLIC $($g.db)"; Write-Host "   revoked PUBLIC on $($g.db)" }
      $rowsAfter = @(Invoke-Provider $P 'PrivilegeRows'); $fpAfter = Get-PrivilegeFingerprint $rowsAfter
      $cmp = Compare-PrivilegeRows $rowsBefore $rowsAfter
      Log "PRIVILEGES after rows=$($fpAfter.rows) sha256=$($fpAfter.sha256) removedPublic=$($cmp.removedPublic.Count) removedOther=$($cmp.removedOther.Count) added=$($cmp.added.Count)"
      if (-not $cmp.ok) { throw "unexpected privilege change: added=[$((@($cmp.added) | ForEach-Object { Hide $_ }) -join '; ')] removed=[$((@($cmp.removedOther) | ForEach-Object { Hide $_ }) -join '; ')]" }
      Write-Host "   every other privilege row unchanged ($($fpAfter.rows) rows; removed only $($cmp.removedPublic.Count) PUBLIC row(s) on the default test databases)."
    } finally { Invoke-Provider $P 'CloseAdmin' | Out-Null }
  } else { Write-Host '   PUBLIC holds no grants (already hardened).' }

  Step 'Verifying without administrator'
  $left = @(Invoke-Provider $P 'PublicGrants')
  if ($left.Count) { throw "PUBLIC still holds $($left.Count) grant(s)" }
  $bad = @(foreach ($a in $script:Accounts) { $s = Test-FlowAccountEffective $P $a; if ($s -ne 'OK') { "$($a.n): $s" } })
  if ($bad.Count) { throw "FLOW accounts are not exactly scoped: $($bad -join '; ')" }
  Write-Host '   PUBLIC holds no grants; all 9 FLOW accounts: effective privileges = USAGE + own schema only.'
  return [pscustomobject]@{ action = $(if ($admin) { 'revoked' } else { 'none' }); revoked = @($now | ForEach-Object db); adminUsed = $admin; fingerprintBefore = $fpBefore; fingerprintAfter = $fpAfter }
}