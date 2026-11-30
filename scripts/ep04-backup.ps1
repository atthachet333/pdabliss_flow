#Requires -Version 7.0
[CmdletBinding()]
param(
  [ValidateSet('dev', 'test')][string]$Target = 'test',
  [switch]$RestoreDrill,
  [string]$MariaBin = 'C:\Program Files\MariaDB 12.3\bin'
)

$ErrorActionPreference = 'Stop'
if ($RestoreDrill -and $Target -ne 'test') { throw 'The restore drill only accepts synthetic test data.' }
$secretDir = if ($env:FLOW_SECRET_DIR) { $env:FLOW_SECRET_DIR } else { Join-Path $env:USERPROFILE '.pdabliss\flow' }
$backupRoot = (Resolve-Path -LiteralPath (Join-Path $secretDir 'backups')).Path
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$repoPrefix = $repo.TrimEnd('\') + '\'
if ($backupRoot -eq $repo -or $backupRoot.StartsWith($repoPrefix, [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Backups must be stored outside the repository.'
}
if ((Get-Item -LiteralPath $backupRoot).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Backup directory must be a real directory.' }
$acl = Get-Acl -LiteralPath $backupRoot
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$foreign = $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) |
  Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -ne $sid.Value }
if (-not $acl.AreAccessRulesProtected -or $foreign) { throw 'Backup directory requires a private ACL for the current account.' }

$key = if ($Target -eq 'dev') { 'DATABASE_URL' } else { 'TEST_DATABASE_URL' }
$sourceDb = "pdabliss_flow_$Target"
$line = Get-Content -LiteralPath (Join-Path $secretDir "$Target.env") |
  Where-Object { $_ -match "^\s*$key\s*=" } | Select-Object -Last 1
$raw = if ($line) { ($line -split '=', 2)[1].Trim().Trim('"', "'") } else { '' }
$uri = $null
if (-not [Uri]::TryCreate($raw, [UriKind]::Absolute, [ref]$uri) -or
    $uri.Scheme -notin 'mysql', 'mariadb' -or $uri.Host -notin 'localhost', '127.0.0.1', '[::1]' -or
    $uri.AbsolutePath -cne "/$sourceDb" -or $uri.Query -or $uri.Fragment) { throw 'Refusing an unapproved database target.' }
$creds = $uri.UserInfo -split ':', 2
if ($creds.Count -ne 2) { throw 'A database-specific account is required.' }
$dbUser = [Uri]::UnescapeDataString($creds[0]); $dbPass = [Uri]::UnescapeDataString($creds[1]);
if ($dbUser -cne $(if ($Target -eq 'dev') { 'flow_dev_app' } else { 'flow_test' })) { throw 'Backup account differs from the FLOW allow-list.' }

function Start-Maria([string]$Program, [string[]]$Arguments, [switch]$Pipe) {
  $info = [Diagnostics.ProcessStartInfo]::new((Join-Path $MariaBin $Program))
  $info.UseShellExecute = $false; $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = [bool]$Pipe; $info.RedirectStandardError = [bool]$Pipe
  $info.RedirectStandardInput = [bool]$Pipe
  foreach ($arg in $Arguments) { $info.ArgumentList.Add($arg) }
  return [Diagnostics.Process]::Start($info)
}

function Invoke-Maria([string]$Program, [string[]]$Arguments, [string]$InputPath) {
  $p = Start-Maria $Program $Arguments -Pipe
  try {
    $stdout = $p.StandardOutput.ReadToEndAsync()
    $stderr = $p.StandardError.ReadToEndAsync()
    if ($InputPath) {
      $inputFile = [IO.File]::OpenRead($InputPath)
      try { $inputFile.CopyTo($p.StandardInput.BaseStream) } finally { $inputFile.Dispose() }
    }
    $p.StandardInput.Close()
    if (-not $p.WaitForExit(60000)) { throw "$Program timed out." }
    $errText = $stderr.GetAwaiter().GetResult()
    if ($p.ExitCode -ne 0) {
      $reasons = [regex]::Matches($errText, '(?:ERROR\s+|Got error: |\()(?<code>\d{4})(?=[ :)]|$)') |
        ForEach-Object { $_.Groups['code'].Value } | Sort-Object -Unique
      throw "$Program failed (exit $($p.ExitCode), MariaDB codes $($reasons -join ',')). Output omitted to protect database data."
    }
    return $stdout.GetAwaiter().GetResult().Trim()
  } finally {
    if (-not $p.HasExited) { $p.Kill(); $p.WaitForExit() }
    $p.Dispose()
  }
}

function Write-ClientOptions([string]$Path, [string]$DbAddress, [int]$Port, [string]$User, [string]$Password) {
  if ($User -notmatch '^[a-z_]+$' -or $Password -match '[\r\n\x00]') { throw 'Unsupported MariaDB option value.' }
  $quoted = $Password.Replace('\', '\\').Replace('"', '\"')
  [IO.File]::WriteAllText($Path, "[client]`nprotocol=tcp`nhost=$DbAddress`nport=$Port`nuser=$User`npassword=`"$quoted`"`n")
}

function Query([string]$Config, [string]$Database, [string]$Sql) {
  Invoke-Maria 'mariadb.exe' @("--defaults-file=$Config", '--batch', '--skip-column-names', "--database=$Database", "--execute=$Sql")
}

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd-HHmmss') + '-' + [Guid]::NewGuid().ToString('N').Substring(0, 8)
$work = Join-Path $backupRoot "ep04-work-$stamp"
$server = $null
$dump = Join-Path $backupRoot "$sourceDb-ep04-$stamp.sql"
$part = "$dump.partial"
New-Item -ItemType Directory -Path $work | Out-Null
try {
  $source = Join-Path $work 'source.cnf'
  $address = if ($uri.Host -eq 'localhost') { '127.0.0.1' } else { $uri.Host.Trim('[', ']') }
  Write-ClientOptions $source $address $(if ($uri.Port -gt 0) { $uri.Port } else { 3306 }) $dbUser $dbPass
  if ((Query $source $sourceDb 'SELECT DATABASE()') -cne $sourceDb) { throw 'MariaDB reported an unexpected database.' }
  if ((Query $source $sourceDb "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema=DATABASE() AND (table_type<>'BASE TABLE' OR engine<>'InnoDB')") -ne '0') { throw 'Backup requires FLOW InnoDB tables.' }
  $null = Invoke-Maria 'mariadb-dump.exe' @("--defaults-file=$source", '--single-transaction', '--skip-lock-tables', '--skip-add-locks', '--skip-add-drop-table', '--skip-triggers', '--no-tablespaces', '--hex-blob', "--result-file=$part", $sourceDb)
  if (-not (Get-Content -LiteralPath $part -Tail 6 | Select-String -SimpleMatch 'Dump completed on')) { throw 'Dump completion marker missing.' }
  Move-Item -LiteralPath $part -Destination $dump
  $hash = (Get-FileHash -LiteralPath $dump -Algorithm SHA256).Hash
  Set-Content -LiteralPath "$dump.sha256" -Value $hash -Encoding ascii
  if ((Get-FileHash -LiteralPath $dump -Algorithm SHA256).Hash -cne (Get-Content -LiteralPath "$dump.sha256" -TotalCount 1)) { throw 'Backup checksum mismatch.' }
  Write-Output "Backup generated for $sourceDb ($((Get-Item -LiteralPath $dump).Length) bytes, SHA-256 $hash)."
  if (-not $RestoreDrill) { return }

  $port = 36704
  $scratch = 'pdabliss_flow_ep04_restore'
  $data = Join-Path $work 'data'
  $listen = { @(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) }
  if (& $listen) { throw 'Scratch MariaDB port is already in use.' }
  $rootPass = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
  $null = Invoke-Maria 'mariadb-install-db.exe' @("--datadir=$data", "--port=$port", "--password=$rootPass", '--silent')
  $server = Start-Maria 'mariadbd.exe' @('--no-defaults', "--datadir=$data", '--bind-address=127.0.0.1', "--port=$port", '--skip-name-resolve', "--log-error=$(Join-Path $work 'server.log')")
  $deadline = (Get-Date).AddSeconds(20)
  do {
    $listeners = @(& $listen)
    if ($listeners.Count -or $server.HasExited) { break }
    Start-Sleep -Milliseconds 200
  } while ((Get-Date) -lt $deadline)
  if ($listeners.Count -ne 1 -or $listeners[0].OwningProcess -ne $server.Id -or $listeners[0].LocalAddress -ne '127.0.0.1') { throw 'Scratch listener identity could not be confirmed.' }

  $root = Join-Path $work 'scratch-root.cnf'
  Write-ClientOptions $root '127.0.0.1' $port 'root' $rootPass
  if ((Query $root 'mysql' 'SELECT @@port') -ne [string]$port) { throw 'Unexpected scratch server.' }
  $restorePass = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
  $null = Query $root 'mysql' "CREATE DATABASE $scratch CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci; CREATE USER 'flow_restore'@'127.0.0.1' IDENTIFIED BY '$restorePass'; GRANT SELECT, INSERT, UPDATE, CREATE, ALTER, INDEX, REFERENCES ON $scratch.* TO 'flow_restore'@'127.0.0.1';"
  $restore = Join-Path $work 'scratch-restore.cnf'
  Write-ClientOptions $restore '127.0.0.1' $port 'flow_restore' $restorePass
  if ((Query $restore $scratch 'SELECT DATABASE()') -cne $scratch) { throw 'Unexpected restore target.' }
  $null = Invoke-Maria 'mariadb.exe' @("--defaults-file=$restore", "--database=$scratch", '--binary-mode=1') $dump

  $tableSql = 'SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() ORDER BY table_name'
  $tableList = Query $source $sourceDb $tableSql
  if ($tableList -cne (Query $restore $scratch $tableSql)) { throw 'Restored table inventory differs.' }
  $tables = @($tableList -split '\r?\n')
  if ($tables.Count -lt 20 -or ($tables | Where-Object { $_ -cnotmatch '^_?[a-z_]+$' })) { throw 'Unexpected FLOW table inventory.' }
  $counts = ($tables | ForEach-Object { "SELECT COUNT(*) FROM $_" }) -join '; '
  if ((Query $source $sourceDb $counts) -cne (Query $restore $scratch $counts)) { throw 'Restored row counts differ.' }
  $checksums = 'CHECKSUM TABLE ' + ($tables -join ', ') + ' EXTENDED'
  $sourceChecksums = (Query $source $sourceDb $checksums) -replace "(?m)^$sourceDb\.", ''
  $restoredChecksums = (Query $restore $scratch $checksums) -replace "(?m)^$scratch\.", ''
  if ($sourceChecksums -cne $restoredChecksums -or $sourceChecksums -match '\bNULL\b') { throw 'Restored table checksums differ.' }
  $migrations = 'SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name'
  if ((Query $source $sourceDb $migrations) -cne (Query $restore $scratch $migrations)) { throw 'Restored migration ledger differs.' }
  $refs = 'SELECT COUNT(*) FROM appointments a LEFT JOIN users u ON u.id=a.createdByUserId LEFT JOIN workspaces w ON w.id=a.workspaceId WHERE u.id IS NULL OR w.id IS NULL'
  if ((Query $restore $scratch $refs) -ne '0') { throw 'Restored appointment relationships are invalid.' }
  $representative = 'SELECT COUNT(*) FROM appointments a JOIN workspaces w ON w.id=a.workspaceId JOIN reminder_rules r ON r.appointmentId=a.id'
  if ([int](Query $restore $scratch $representative) -lt 1) { throw 'Restore drill requires synthetic appointment and reminder fixtures.' }
  $null = Query $restore $scratch "SET @cutoff = GREATEST(UTC_TIMESTAMP(3), COALESCE((SELECT MAX(createdAt) + INTERVAL 1000 MICROSECOND FROM appointments), UTC_TIMESTAMP(3)), COALESCE((SELECT MAX(createdAt) + INTERVAL 1000 MICROSECOND FROM appointment_series), UTC_TIMESTAMP(3))); INSERT INTO notification_control (id,state,version,updatedAt,quarantineBefore) VALUES ('global','EMERGENCY_STOP',1,UTC_TIMESTAMP(3),@cutoff) ON DUPLICATE KEY UPDATE state='EMERGENCY_STOP',version=version+1,updatedAt=UTC_TIMESTAMP(3),quarantineBefore=GREATEST(COALESCE(quarantineBefore,@cutoff),@cutoff); UPDATE notification_deliveries SET status=IF(maybeSent=1 OR status='SENDING','DELIVERY_UNCERTAIN','SUPPRESSED'),reasonCode='synthetic-quarantine',leaseOwner=NULL,leaseUntil=NULL,completedAt=UTC_TIMESTAMP(3) WHERE status IN ('PENDING','RETRY_PENDING','CLAIMED','SENDING');"
  if ((Query $restore $scratch "SELECT COUNT(*) FROM notification_deliveries WHERE status IN ('PENDING','RETRY_PENDING','CLAIMED','SENDING')") -ne '0') { throw 'Restored queue still contains dispatchable rows.' }
  if ((Query $restore $scratch "SELECT state FROM notification_control WHERE id='global'") -cne 'EMERGENCY_STOP') { throw 'Restored control is not stopped.' }
  Write-Output "Restore drill passed ($($tables.Count) tables, matching row counts, table checksums and migration ledger, appointment relationships and queue quarantine verified)."
} finally {
  if ($server) {
    if (-not $server.HasExited) { $server.Kill(); $server.WaitForExit() }
    $server.Dispose()
  }
  if (Test-Path -LiteralPath $part) { Remove-Item -LiteralPath $part -Force }
  $resolvedWork = (Resolve-Path -LiteralPath $work).Path
  if ((Split-Path -Parent $resolvedWork) -ceq $backupRoot -and (Split-Path -Leaf $resolvedWork) -ceq "ep04-work-$stamp") {
    Remove-Item -LiteralPath $resolvedWork -Recurse -Force
  }
}
