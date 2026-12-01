<#
  PDA BLISS FLOW - EP05: remove MariaDB's installer-default PUBLIC grants on `test` / `test\_%`.
  SHARED SERVER CHANGE - run only with the owner's explicit approval.

      powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-db-harden-public.ps1
      ... -Rollback        re-grant exactly the two default grants (restores the previous state)

  Why: MariaDB 11+/12 installs "GRANT <all table privileges> ON `test`.* TO PUBLIC" and the same on
  `test\_%`.*. PUBLIC applies to EVERY account, so every FLOW account (including the production
  runtime) holds privileges outside its own schema, and the FLOW production guard refuses to
  connect. MariaDB cannot subtract a PUBLIC grant per account; the fix is server-wide.

  What it does (and nothing more):
    1. Without administrator (as the FLOW runtime account): reads SHOW GRANTS FOR PUBLIC. Exactly the
       two known default grants must be present (anything else: stop, no change); if none are
       present: nothing to do. The databases `test` / `test\_%` must contain NO tables (stop otherwise).
    2. Administrator login (masked, user-only defaults file owned by the admin session).
    3. REVOKE ALL PRIVILEGES ON `test`.* FROM PUBLIC; REVOKE ALL PRIVILEGES ON `test\_%`.* FROM PUBLIC.
       No database is dropped; no account other than the PUBLIC role is changed.
    4. Verifies without administrator: SHOW GRANTS FOR PUBLIC is empty, and every one of the 9 FLOW
       accounts' full SHOW GRANTS (PUBLIC included) is exactly USAGE + its own schema.
  Exit: 0 done/nothing to do, 1 failed, 2 stopped safely without change.
#>
[CmdletBinding()]
param([switch]$Rollback, [switch]$NoPause, [switch]$CredentialFromStdin, [string]$AdminUser = 'root', [int]$Port = 3306)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
. (Join-Path $PSScriptRoot 'flow-provision-lib.ps1')
$LogDir = 'D:\S2A_PROJECT\PDA_BLISS_FLOW\logs'
$script:ProvLog = Join-Path $LogDir ("harden-public-{0}{1}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'), $(if ($Rollback) { '-rollback' } else { '' }))
$script:Lock = $null
function Pause-End { if (-not $NoPause) { Read-Host 'Press Enter to close' | Out-Null } }
function Exit-Flow([int]$Code) { Clear-AllSecretFiles; if ($script:Lock) { $script:Lock.Dispose(); $script:Lock = $null }; Pause-End; exit $Code }
function Stop-Safe([string]$m) { Write-Host "STOPPED (no change): $m" -ForegroundColor Yellow; Log "STOPPED $m"; Exit-Flow 2 }
trap { $msg = Hide $_.Exception.Message; Write-Host "FAILED: $msg" -ForegroundColor Red; Log "FAILED $msg (line $($_.InvocationInfo.ScriptLineNumber))"; Exit-Flow 1 }

# Installer defaults observed on S2A-SERVER (MariaDB 12.3.3), privilege list as SHOW GRANTS prints it.
$DefaultPrivs = 'SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, REFERENCES, INDEX, ALTER, CREATE TEMPORARY TABLES, LOCK TABLES, CREATE VIEW, SHOW VIEW, CREATE ROUTINE, EVENT, TRIGGER, DELETE HISTORY, SHOW CREATE ROUTINE'
$Scopes = @('test.*', 'test\_%.*')   # as stored (backticks removed)
function Normalize-Scope([string]$s) { return ($s -replace '`', '') -replace '\\\\', '\' } # batch output doubles backslashes

Log "start user=$($script:UserName) mode=$(if ($Rollback) {'rollback'} else {'revoke'}) cwd=$((Get-Location).Path)"
$base = Join-Path (Resolve-FlowProfile) '.pdabliss\flow'
Initialize-FlowProvisionModel $base $env:COMPUTERNAME $Port
Initialize-FlowDir $script:Scratch $false
$script:Lock = Lock-FlowProvision $base
Clear-StaleSecretFiles
$client = (Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mariadb.exe" | Sort-Object FullName -Descending | Select-Object -First 1).FullName
$P = New-RealProvider $client

# Non-admin reader: the FLOW production runtime account (works while PUBLIC grants exist or not).
function Invoke-AsRuntime([string]$Sql) {
  $a = $script:Accounts | Where-Object n -eq 'flow_prod_app'
  $c = Get-UrlPassword $script:Cur[$a.f][$a.k]
  if (-not $c) { throw 'the FLOW runtime credential is missing (run flow-db-provision.ps1 -VerifyOnly)' }
  $o = New-OptionFile $c[0] $c[1] 'runtime-reader'; $c = $null
  try { return (Invoke-FlowSql $client $o $Sql).out } finally { [void](Remove-SecretFile $o.Path) }
}
function Get-PublicGrants { return @(Invoke-AsRuntime 'SHOW GRANTS FOR PUBLIC;' | Where-Object { $_ -match '^GRANT\s' }) }
function Test-AllAccountsFullGrants {
  $bad = @()
  foreach ($a in $script:Accounts) {
    $c = Get-UrlPassword $script:Cur[$a.f][$a.k]; $o = New-OptionFile $c[0] $c[1] 'account-check'; $c = $null
    try { $r = Invoke-FlowSql $client $o 'SHOW GRANTS;' -AllowFail } finally { [void](Remove-SecretFile $o.Path) }
    if ($r.code -ne 0) { $bad += "$($a.n): login failed"; continue }
    $map = ConvertTo-GrantMap @($r.out)
    $own = @($a.g -split ',' | ForEach-Object { $_.Trim().ToUpperInvariant() } | Sort-Object -Unique) -join ','
    $extra = @($map.Keys | Where-Object { $_ -notin '*.*', "$($a.db).*" })
    if ($map['*.*'] -ne 'USAGE' -or $map["$($a.db).*"] -ne $own -or $extra.Count) { $bad += "$($a.n): $(($map.GetEnumerator() | ForEach-Object { "$($_.Key)=[$($_.Value)]" }) -join ' ')" }
  }
  return $bad
}

Step 'Reading PUBLIC grants (as the FLOW runtime account, no administrator)'
$pub = Get-PublicGrants
$pubMap = @{}; foreach ($l in $pub) { if ($l -match '^GRANT\s+(.+?)\s+ON\s+(\S+)\s+TO\s+PUBLIC') { $pubMap[(Normalize-Scope $Matches[2])] = $Matches[1] } }
Write-Host "   PUBLIC grants: $(if ($pubMap.Count) { ($pubMap.Keys | Sort-Object) -join ', ' } else { 'none' })"
Log "PUBLIC before: $(($pubMap.Keys | Sort-Object) -join ',')"
if ($Rollback) {
  if ($pubMap.Count) { Stop-Safe 'PUBLIC grants already exist; rollback not applicable.' }
} else {
  if (-not $pubMap.Count) {
    $bad = Test-AllAccountsFullGrants
    if ($bad.Count) { throw "PUBLIC has no grants but FLOW accounts are not exact: $($bad -join '; ')" }
    Write-Host 'Nothing to do: PUBLIC holds no grants; all 9 FLOW accounts are exactly scoped.' -ForegroundColor Green; Log 'NOTHING-TO-DO'; Exit-Flow 0
  }
  $unknown = @($pubMap.Keys | Where-Object { $_ -notin $Scopes }) + @($pubMap.Keys | Where-Object { $_ -in $Scopes -and $pubMap[$_] -ne $DefaultPrivs })
  if ($unknown.Count) { Stop-Safe "PUBLIC holds grants that are not the known installer defaults ($($unknown -join ', ')). Not touching them." }
  $tables = [int]((Invoke-AsRuntime "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'test' OR TABLE_SCHEMA LIKE 'test\_%';") -join '')
  Write-Host "   tables in test / test_% databases: $tables"
  if ($tables -gt 0) { Stop-Safe "the test databases contain $tables table(s); something may use them. Not touching PUBLIC grants." }
}

Step 'MariaDB administrator login (input hidden, never stored)'
if ($CredentialFromStdin) {
  if (-not [Console]::IsInputRedirected) { Stop-Safe '-CredentialFromStdin requires redirected standard input.' }
  $u = [Console]::In.ReadLine(); $pw_ = [Console]::In.ReadLine()
  try { ProviderReal_OpenAdmin $P @{ user = $u; password = $pw_ } } finally { $pw_ = $null }
} else {
  $u = Read-Host "Admin user [$AdminUser]"; if (-not $u) { $u = $AdminUser }
  $sec = Read-Host -AsSecureString 'Admin password'
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
  try { ProviderReal_OpenAdmin $P @{ user = $u; password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr) } }
  finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr); $sec.Dispose() }
}
try {
  $si = ProviderReal_ServerInfo $P @{}
  if ($si.host -ine $env:COMPUTERNAME) { Stop-Safe "the database server host ($($si.host)) is not this computer." }
  if ($Rollback) {
    Step 'Re-granting the two installer-default PUBLIC grants'
    [void](ProviderReal_Admin $P @{ sql = "GRANT $DefaultPrivs ON ``test``.* TO PUBLIC; GRANT $DefaultPrivs ON ``test\_%``.* TO PUBLIC;" })
  } else {
    Step 'Revoking the two installer-default PUBLIC grants (no database dropped, no account changed)'
    [void](ProviderReal_Admin $P @{ sql = 'REVOKE ALL PRIVILEGES ON `test`.* FROM PUBLIC; REVOKE ALL PRIVILEGES ON `test\_%`.* FROM PUBLIC;' })
  }
} finally { ProviderReal_CloseAdmin $P @{} }

Step 'Verifying (no administrator)'
$after = @(Get-PublicGrants)
Log "PUBLIC after: $($after.Count) grant line(s)"
if ($Rollback) {
  if ($after.Count -ne 2) { throw "expected 2 PUBLIC grants after rollback, found $($after.Count)" }
  Write-Host 'Rollback done: the two default PUBLIC grants are back.' -ForegroundColor Green; Log 'DONE rollback'; Exit-Flow 0
}
if ($after.Count) { throw "PUBLIC still holds $($after.Count) grant(s)" }
$bad = Test-AllAccountsFullGrants
if ($bad.Count) { throw "FLOW accounts are not exactly scoped: $($bad -join '; ')" }
Write-Host '   PUBLIC holds no grants; all 9 FLOW accounts: full SHOW GRANTS = USAGE + own schema only.'
Write-Host 'Done. Tell Claude Code "public grants removed" - it verifies independently and continues.' -ForegroundColor Green
Log 'DONE revoke'
Exit-Flow 0
