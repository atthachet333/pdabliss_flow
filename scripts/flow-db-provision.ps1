<#
  PDA BLISS FLOW - EP05 database provisioning on the company server. Idempotent. Owner-run once.

      powershell -NoProfile -ExecutionPolicy Bypass -File D:\S2A_PROJECT\pdabliss_flow\scripts\flow-db-provision.ps1

  It asks ONLY for a MariaDB administrator login (masked; never stored or echoed; handed to the
  client through a temporary option file readable only by you, deleted at the end).

  What it does (and nothing more):
    1. Uses the EXISTING MariaDB service on this computer. Never installs, upgrades, restarts or
       reconfigures it. Never reads any other schema's data.
    2. Ownership check: a FLOW database that already exists with tables is never reset, dropped or
       overwritten. If `pdabliss_flow` contains tables that are not a FLOW migration ledger, it
       STOPS without changes.
    3. Creates only these databases if missing (utf8mb4 / utf8mb4_unicode_ci, InnoDB default):
         pdabliss_flow            production
         pdabliss_flow_rehearsal  isolated deployment rehearsal (same code path, synthetic only)
         pdabliss_flow_restore    isolated restore-drill scratch target
         pdabliss_flow_test       guarded automated tests (MariaDB integration suite)
         pdabliss_flow_shadow     guarded migration replay
    4. Creates least-privilege accounts, only for 'localhost' and '127.0.0.1' (not reachable from
       the LAN even though MariaDB listens on all interfaces), with cryptographically random
       passwords and no global privileges:
         flow_prod_app      SELECT, INSERT, UPDATE, DELETE        on pdabliss_flow            (runtime)
         flow_prod_migrate  ALL (schema only)                     on pdabliss_flow            (migrations)
         flow_prod_backup   SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES on pdabliss_flow   (backup)
         flow_reh_app / flow_reh_migrate / flow_reh_backup        same, on pdabliss_flow_rehearsal
         flow_restore       ALL (schema only)                     on pdabliss_flow_restore
         flow_test          ALL (schema only)                     on pdabliss_flow_test
         flow_shadow        ALL (schema only)                     on pdabliss_flow_shadow
       Accounts whose connection string already exists in the protected files are left unchanged
       (use -RotatePasswords to rotate deliberately). Accounts of other systems are never touched.
    5. Writes connection strings (never printed) to protected files outside Git/OneDrive, ACL'd to
       you and SYSTEM only (SYSTEM runs the scheduled backup):
         %USERPROFILE%\.pdabliss\flow\production\production.env   runtime + migration (+ non-secret settings)
         %USERPROFILE%\.pdabliss\flow\production\backup.env       backup account only
         %USERPROFILE%\.pdabliss\flow\rehearsal\rehearsal.env     rehearsal runtime + migration
         %USERPROFILE%\.pdabliss\flow\rehearsal\backup.env        rehearsal backup account
         %USERPROFILE%\.pdabliss\flow\restore.env                 restore scratch account
         %USERPROFILE%\.pdabliss\flow\test.env                    test + shadow accounts
       SESSION_SECRET values are generated once per target. LINE channel secrets are NOT asked
       for here (scripts\flow-set-secret.ps1 does that, masked, when they are needed).
    6. Verifies: no flow_% account has global privileges; prints a sanitized summary.
  It applies NO migrations and starts NO process. Exit 0 = done, 2 = stopped safely (no change).
#>
[CmdletBinding()]
param([switch]$RotatePasswords, [string]$AdminUser = 'root', [int]$Port = 3306)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Me = "$env:USERDOMAIN\$env:USERNAME"
$Base = Join-Path $env:USERPROFILE '.pdabliss\flow'
$Computer = $env:COMPUTERNAME

# Progress log for Claude Code to read (step names and outcomes only; never a password or URL).
$LogDir = 'D:\S2A_PROJECT\PDA_BLISS_FLOW\logs'
if (-not (Test-Path -LiteralPath $LogDir)) { New-Item -ItemType Directory -Path $LogDir -Force | Out-Null }
$Log = Join-Path $LogDir ("provision-{0}.log" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
function Log([string]$m) { Add-Content -LiteralPath $Log -Value ("{0} {1}" -f (Get-Date -Format 'HH:mm:ss'), $m) -Encoding UTF8 }
Log "start user=$Me computer=$Computer ps=$($PSVersionTable.PSVersion) base=$Base"

function Step([string]$m) { Write-Host ">> $m" -ForegroundColor Cyan; Log "STEP $m" }
function Stop-Safe([string]$m) { Write-Host "STOPPED (no change): $m" -ForegroundColor Yellow; Log "STOPPED $m"; Read-Host 'Press Enter to close'; exit 2 }
trap {
  $msg = ($_.Exception.Message -replace '(?i)password\S*', '***')
  Write-Host "FAILED: $msg" -ForegroundColor Red
  Log "FAILED $msg"
  Read-Host 'Press Enter to close'
  exit 1
}

if ($Base -match '(?i)onedrive') { Stop-Safe 'the secret folder would be inside OneDrive.' }

Step 'Locating the existing MariaDB server (no install, no restart)'
$svc = Get-Service -Name MariaDB -ErrorAction SilentlyContinue
if (-not $svc -or $svc.Status -ne 'Running') { Stop-Safe 'the MariaDB service is not running.' }
$client = Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mariadb.exe" -ErrorAction SilentlyContinue | Sort-Object FullName -Descending | Select-Object -First 1
if (-not $client) { Stop-Safe 'mariadb.exe was not found.' }
$client = $client.FullName
Write-Host "   client: $client"

Step "MariaDB administrator login for 127.0.0.1:$Port (input hidden, never stored)"
$u = Read-Host "Admin user [$AdminUser]"
if ($u) { $AdminUser = $u }
$sec = Read-Host -AsSecureString 'Admin password'
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
$adminPwd = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)

$opt = Join-Path $env:TEMP ('flow-prov-' + [guid]::NewGuid().ToString('N') + '.cnf')
function New-Secret([int]$bytes = 24) {
  $b = New-Object byte[] $bytes
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b)
  # Hex: exact length, URL-safe, nothing to escape in a connection string or option file.
  return ([BitConverter]::ToString($b) -replace '-', '').ToLowerInvariant()
}
function Protect-Path([string]$path, [switch]$Dir) {
  if ($Dir) { & icacls.exe $path /inheritance:r /grant:r "${Me}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null }
  else { & icacls.exe $path /inheritance:r /grant:r "${Me}:F" '*S-1-5-18:F' | Out-Null }
  if ($LASTEXITCODE -ne 0) { throw "Could not restrict access to $path" }
}
function Read-EnvFile([string]$file) {
  $h = [ordered]@{}
  if (Test-Path -LiteralPath $file) {
    foreach ($line in Get-Content -LiteralPath $file) {
      if ($line -match '^\s*([A-Z][A-Z0-9_]*)\s*=\s*(.*)$') { $h[$Matches[1]] = $Matches[2].Trim() }
    }
  }
  return $h
}
function Write-EnvFile([string]$file, $values, [string]$header) {
  $dir = Split-Path -Parent $file
  if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null; Protect-Path $dir -Dir }
  $lines = @("# $header", '# Managed by scripts/flow-db-provision.ps1 and scripts/flow-set-secret.ps1. Never commit or paste into chat.')
  foreach ($k in $values.Keys) { $lines += "$k=$($values[$k])" }
  [IO.File]::WriteAllLines($file, [string[]]$lines, (New-Object System.Text.UTF8Encoding($false)))
  Protect-Path $file
  Write-Host "   wrote $file (keys: $((@($values.Keys)) -join ', '); values not shown)"
  Log "WROTE $file keys=$((@($values.Keys)) -join ',')"
}

try {
  Set-Content -LiteralPath $opt -Encoding ascii -Value @('[client]', "user=$AdminUser", "password=`"$(($adminPwd -replace '\\', '\\') -replace '"', '\"')`"", 'host=127.0.0.1', "port=$Port", 'default-character-set=utf8mb4')
  & icacls.exe $opt /inheritance:r /grant:r "${Me}:F" | Out-Null
  $adminPwd = $null

  function Invoke-Sql([string]$sql) {
    # PS 5.1: native stderr under ErrorActionPreference=Stop aborts; check the exit code instead.
    $ErrorActionPreference = 'Continue'
    $out = $sql | & $client "--defaults-extra-file=$opt" --batch --skip-column-names 2>&1
    if ($LASTEXITCODE -ne 0) {
      $first = (($out | Select-Object -First 1) -as [string]) -replace '(?i)password\S*', '***'
      throw "MariaDB command failed: $first"
    }
    return @($out | ForEach-Object { "$_" })
  }

  $info = (Invoke-Sql 'SELECT CONCAT(VERSION(),''|'',@@hostname);') -join ''
  $version, $dbHost = $info -split '\|', 2
  Write-Host "   server: $version on $dbHost"
  if ($version -notmatch '(?i)mariadb') { Stop-Safe 'the server does not report itself as MariaDB.' }
  if ($dbHost -ine $Computer) { Stop-Safe "the database server host ($dbHost) is not this computer ($Computer)." }

  # ---------------------------------------------------------------- ownership check
  Step 'Checking existing FLOW databases (metadata only)'
  $dbs = [ordered]@{ pdabliss_flow = 'production'; pdabliss_flow_rehearsal = 'rehearsal'; pdabliss_flow_restore = 'restore'; pdabliss_flow_test = 'test'; pdabliss_flow_shadow = 'shadow' }
  foreach ($db in $dbs.Keys) {
    $exists = (Invoke-Sql "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME='$db';") -join ''
    if ($exists -eq '1') {
      $tables = [int]((Invoke-Sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db';") -join '')
      $ledger = [int]((Invoke-Sql "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA='$db' AND TABLE_NAME='_prisma_migrations';") -join '')
      Write-Host "   $db exists: $tables table(s), FLOW migration ledger: $(if ($ledger) {'yes'} else {'no'})"
      if ($db -eq 'pdabliss_flow' -and $tables -gt 0 -and -not $ledger) {
        Stop-Safe 'pdabliss_flow already contains tables without a FLOW migration ledger. Ownership must be established first.'
      }
    } else { Write-Host "   $db : not present (will be created)" }
  }

  Step 'Creating missing databases (never dropped, never reset)'
  foreach ($db in $dbs.Keys) {
    Invoke-Sql "CREATE DATABASE IF NOT EXISTS ``$db`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" | Out-Null
  }

  # ---------------------------------------------------------------- accounts
  $files = @{
    production = Join-Path $Base 'production\production.env'
    prodBackup = Join-Path $Base 'production\backup.env'
    rehearsal  = Join-Path $Base 'rehearsal\rehearsal.env'
    rehBackup  = Join-Path $Base 'rehearsal\backup.env'
    restore    = Join-Path $Base 'restore.env'
    test       = Join-Path $Base 'test.env'
  }
  $cur = @{}; foreach ($k in $files.Keys) { $cur[$k] = Read-EnvFile $files[$k] }
  $accounts = @(
    @{ n = 'flow_prod_app';     db = 'pdabliss_flow';           g = 'SELECT, INSERT, UPDATE, DELETE';                 f = 'production'; k = 'DATABASE_URL' },
    @{ n = 'flow_prod_migrate'; db = 'pdabliss_flow';           g = 'ALL PRIVILEGES';                                 f = 'production'; k = 'DATABASE_MIGRATE_URL' },
    @{ n = 'flow_prod_backup';  db = 'pdabliss_flow';           g = 'SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES'; f = 'prodBackup'; k = 'BACKUP_DATABASE_URL' },
    @{ n = 'flow_reh_app';      db = 'pdabliss_flow_rehearsal'; g = 'SELECT, INSERT, UPDATE, DELETE';                 f = 'rehearsal';  k = 'DATABASE_URL' },
    @{ n = 'flow_reh_migrate';  db = 'pdabliss_flow_rehearsal'; g = 'ALL PRIVILEGES';                                 f = 'rehearsal';  k = 'DATABASE_MIGRATE_URL' },
    @{ n = 'flow_reh_backup';   db = 'pdabliss_flow_rehearsal'; g = 'SELECT, SHOW VIEW, TRIGGER, EVENT, LOCK TABLES'; f = 'rehBackup';  k = 'BACKUP_DATABASE_URL' },
    @{ n = 'flow_restore';      db = 'pdabliss_flow_restore';   g = 'ALL PRIVILEGES';                                 f = 'restore';    k = 'RESTORE_DATABASE_URL' },
    @{ n = 'flow_test';         db = 'pdabliss_flow_test';      g = 'ALL PRIVILEGES';                                 f = 'test';       k = 'TEST_DATABASE_URL' },
    @{ n = 'flow_shadow';       db = 'pdabliss_flow_shadow';    g = 'ALL PRIVILEGES';                                 f = 'test';       k = 'SHADOW_DATABASE_URL' }
  )
  Step 'Creating/verifying FLOW accounts (localhost + 127.0.0.1 only, schema-level grants only)'
  foreach ($a in $accounts) {
    $known = $cur[$a.f].Contains($a.k)
    $existing = [int]((Invoke-Sql "SELECT COUNT(*) FROM mysql.user WHERE User='$($a.n)';") -join '')
    if ($known -and $existing -ge 2 -and -not $RotatePasswords) {
      # Keep the password; re-assert exactly the intended grants (idempotent, no rotation).
      foreach ($h in 'localhost', '127.0.0.1') {
        Invoke-Sql "REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$($a.n)'@'$h'; GRANT $($a.g) ON ``$($a.db)``.* TO '$($a.n)'@'$h';" | Out-Null
      }
      Write-Host "   $($a.n): kept (grants re-asserted)"
      continue
    }
    $pw = New-Secret 24
    foreach ($h in 'localhost', '127.0.0.1') {
      Invoke-Sql "CREATE USER IF NOT EXISTS '$($a.n)'@'$h' IDENTIFIED BY '$pw'; ALTER USER '$($a.n)'@'$h' IDENTIFIED BY '$pw'; REVOKE ALL PRIVILEGES, GRANT OPTION FROM '$($a.n)'@'$h'; GRANT $($a.g) ON ``$($a.db)``.* TO '$($a.n)'@'$h';" | Out-Null
    }
    $cur[$a.f][$a.k] = "mysql://$($a.n):$pw@127.0.0.1:$Port/$($a.db)"
    $pw = $null
    Write-Host "   $($a.n): $(if ($existing) {'password set'} else {'created'})"
  }
  Invoke-Sql 'FLUSH PRIVILEGES;' | Out-Null
  $global = Invoke-Sql "SELECT CONCAT(User,'@',Host) FROM mysql.user WHERE User LIKE 'flow\_%' AND (Select_priv='Y' OR Insert_priv='Y' OR Create_priv='Y' OR Drop_priv='Y' OR Super_priv='Y' OR Grant_priv='Y' OR File_priv='Y' OR Create_user_priv='Y' OR Process_priv='Y' OR Reload_priv='Y');"
  if ($global) { throw "A FLOW account has global privileges ($($global -join ', ')). Not continuing." }
  $wild = Invoke-Sql "SELECT CONCAT(User,'@',Host) FROM mysql.user WHERE User LIKE 'flow\_%' AND Host NOT IN ('localhost','127.0.0.1');"
  if ($wild) { Write-Host "   WARNING: FLOW-named accounts for other hosts exist and were not changed: $($wild -join ', ')" -ForegroundColor Yellow }
  Write-Host '   OK: FLOW accounts hold schema-level privileges only.'
} finally {
  if (Test-Path -LiteralPath $opt) { Remove-Item -LiteralPath $opt -Force -ErrorAction SilentlyContinue }
}

# ---------------------------------------------------------------- protected configuration files
Step 'Writing protected configuration (outside Git and OneDrive; ACL: you + SYSTEM)'
if (-not (Test-Path -LiteralPath $Base)) { New-Item -ItemType Directory -Path $Base -Force | Out-Null; Protect-Path $Base -Dir }
$common = [ordered]@{
  NODE_ENV = 'production'; FLOW_DEPLOYMENT_HOST = $Computer; FLOW_DB_EXPECTED_HOST = '127.0.0.1'; FLOW_DB_EXPECTED_PORT = "$Port"
  API_HOST = '127.0.0.1'; PUBLIC_BASE_URL = 'https://flow.pdabliss.com'; CORS_ORIGINS = 'https://flow.pdabliss.com'
  FLOW_OUTBOUND_MODE = 'DISABLED'; FLOW_WORKER_POLL_MS = '15000'; FLOW_WORKER_BATCH = '20'
  LINE_LOGIN_CHANNEL_ID = '2012804685'; LINE_LIFF_ID = '2012804685-QPWPdFGL'
}
foreach ($t in 'production', 'rehearsal') {
  $v = $cur[$t]
  $ordered = [ordered]@{ FLOW_DEPLOYMENT = $t }
  foreach ($k in $common.Keys) { $ordered[$k] = if ($v.Contains($k)) { $v[$k] } else { $common[$k] } }
  $ordered['FLOW_DEPLOYMENT_HOST'] = $Computer
  if (-not $v.Contains('API_PORT')) { $ordered['API_PORT'] = $(if ($t -eq 'production') { '6768' } else { '36768' }) }
  if (-not $v.Contains('GATEWAY_PORT')) { $ordered['GATEWAY_PORT'] = $(if ($t -eq 'production') { '6769' } else { '36769' }) }
  if (-not $v.Contains('SESSION_SECRET')) { $ordered['SESSION_SECRET'] = New-Secret 48 }
  foreach ($k in $v.Keys) { if (-not $ordered.Contains($k)) { $ordered[$k] = $v[$k] } }
  Write-EnvFile $files[$t] $ordered "PDA BLISS FLOW $t deployment configuration ($Computer)"
}
Write-EnvFile $files.prodBackup $cur.prodBackup 'FLOW production backup account (read-only)'
Write-EnvFile $files.rehBackup $cur.rehBackup 'FLOW rehearsal backup account (read-only)'
Write-EnvFile $files.restore $cur.restore 'FLOW isolated restore-drill scratch account'
Write-EnvFile $files.test $cur.test 'FLOW guarded automated-test and shadow accounts'

Write-Host ''
Write-Host 'FLOW database provisioning finished. No migration was applied and no process was started.' -ForegroundColor Green
Write-Host 'Tell Claude Code "provisioning done" - it continues from here.' -ForegroundColor Green
Log 'DONE'
Read-Host 'Press Enter to close'
exit 0
