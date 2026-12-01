<#
  PDA BLISS FLOW - EP05 provisioning tests (Windows PowerShell 5.1). Prints no secret.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-db-provision-test.ps1 -TestRoot <dir> [-Section Real|Sim|All] [-Out <file>]

  REAL  : the actual mariadb.exe through the real provider code (defaults files, quoting, paths with
          spaces, consecutive invocations, session file surviving child logins, cleanup, lock).
          Read-only: authenticates with the stored flow_prod_app credential (SELECT CURRENT_USER(),
          SHOW GRANTS, VERSION(), information_schema of its own schema) and with a non-existent
          account. Never changes anything in MariaDB. Never writes a real credential to disk.
  SIM   : the real orchestration (Invoke-FlowProvisionCore), real files, ACLs and secret-file
          lifecycle, against an in-memory MariaDB double with failure injection at every account
          step, interruption without cleanup, resume, preservation of working credentials.
          Administrator-only SQL (CREATE/ALTER USER, GRANT, mysql.user) is NOT executed for real here.
#>
[CmdletBinding()]
param([Parameter(Mandatory)][string]$TestRoot, [ValidateSet('Static', 'Real', 'Sim', 'All')][string]$Section = 'All', [string]$Out = '')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'flow-provision-lib.ps1')
function Step([string]$m) { Log "STEP $m" }
$results = [Collections.Generic.List[string]]::new()
function T([string]$Kind, [string]$Name, [bool]$Ok, [string]$Detail = '') {
  $line = '{0} {1,-4} {2}{3}' -f $Kind, $(if ($Ok) { 'PASS' } else { 'FAIL' }), $Name, $(if ($Detail) { " :: $(Hide $Detail)" } else { '' })
  $results.Add($line); Write-Host $line -ForegroundColor $(if ($Ok) { 'Green' } else { 'Red' })
}
$elev = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
$ctx = "cwd=$((Get-Location).Path) elevated=$elev"
$results.Add("CONTEXT $ctx"); Write-Host "CONTEXT $ctx"
if (-not [IO.Directory]::Exists($TestRoot)) { [void][IO.Directory]::CreateDirectory($TestRoot) }
$root = Get-LongPath $TestRoot
$script:ProvLog = Join-Path $root 'test.log'
$client = (Get-ChildItem "$env:ProgramFiles\MariaDB*\bin\mariadb.exe" | Sort-Object FullName -Descending | Select-Object -First 1).FullName
function Count-Scratch { if ([IO.Directory]::Exists($script:Scratch)) { return @([IO.Directory]::GetFiles($script:Scratch)).Count } return 0 }

# =============================================================== STATIC (always)
# Bug class of 2026-12-01 19:5x: PowerShell variable names are case-insensitive, so a local `$p`
# overwrote parameter `$P` and `$a = $A.acct` overwrote `$A`. No function in the library or the entry
# script may assign to a variable that has the name of one of its parameters.
$collisions = @()
foreach ($file in 'flow-provision-lib.ps1', 'flow-db-provision.ps1', 'flow-db-harden-public.ps1') {
  $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $file), [ref]$null, [ref]$null)
  foreach ($fn in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
    $params = @(@($fn.Parameters) + @(if ($fn.Body.ParamBlock) { $fn.Body.ParamBlock.Parameters }) | Where-Object { $_ } | ForEach-Object { $_.Name.VariablePath.UserPath.ToLowerInvariant() })
    foreach ($as in $fn.Body.FindAll({ param($n) $n -is [Management.Automation.Language.AssignmentStatementAst] -or $n -is [Management.Automation.Language.ForEachStatementAst] }, $true)) {
      # Direct variable targets only (`$x = `, `[t]$x = `, `$x, $y = `); member/index assignments such as `$P.admin = ` are intended.
      $left = if ($as -is [Management.Automation.Language.ForEachStatementAst]) { $as.Variable } else { $as.Left }
      if ($left -is [Management.Automation.Language.ConvertExpressionAst]) { $left = $left.Child }
      $targets = if ($left -is [Management.Automation.Language.ArrayLiteralAst]) { @($left.Elements) } else { @($left) }
      $targets = @($targets | Where-Object { $_ -is [Management.Automation.Language.VariableExpressionAst] })
      foreach ($v in $targets) { if ($v -and $v.VariablePath.IsUnqualified -and $params -contains $v.VariablePath.UserPath.ToLowerInvariant()) { $collisions += "$file $($fn.Name):$($as.Extent.StartLineNumber) assigns `$$($v.VariablePath.UserPath)" } }
    }
  }
}
T STATIC 'no function assigns to a (case-insensitive) parameter name' (-not $collisions.Count) ($collisions -join '; ')
$acct = @{ n = 'flow_x'; db = 'pdabliss_flow'; g = 'SELECT, INSERT' }
$e1 = $null; try { [void](Get-SetAccountSql $acct '') } catch { $e1 = $_.Exception.Message }
$e2 = $null; try { [void](Get-SetAccountSql $acct 'short') } catch { $e2 = $_.Exception.Message }
$sqlOk = Get-SetAccountSql $acct (New-Secret 24)
T STATIC 'account SQL refuses empty/short passwords; uses the password 4x (2 hosts x CREATE/ALTER)' ($e1 -and $e2 -and ([regex]::Matches($sqlOk, "IDENTIFIED BY '[0-9a-f]{48}'")).Count -eq 4)
$gm = ConvertTo-GrantMap @('GRANT USAGE ON *.* TO `u`@`localhost` IDENTIFIED BY PASSWORD ''*AB''', 'GRANT SELECT, LOCK TABLES, SHOW VIEW, EVENT, TRIGGER ON `pdabliss_flow`.* TO `u`@`localhost`')
T STATIC 'grant map: canonical MariaDB order compared as a set' ($gm['*.*'] -eq 'USAGE' -and $gm['pdabliss_flow.*'] -eq 'EVENT,LOCK TABLES,SELECT,SHOW VIEW,TRIGGER')

# =============================================================== REAL
if ($Section -in 'Real', 'All') {
  $realProd = Read-EnvFile (Join-Path (Resolve-FlowProfile) '.pdabliss\flow\production\production.env')
  $base = Join-Path $root 'real base with spaces\.pdabliss\flow'
  Initialize-FlowProvisionModel $base $env:COMPUTERNAME 3306
  Initialize-FlowDir (Split-Path -Parent $base) $true; Initialize-FlowDir $base $true; Initialize-FlowDir $script:Scratch $false
  # Credentials in memory only (no Save-EnvFile in this section).
  $script:Cur.production['DATABASE_URL'] = $realProd['DATABASE_URL']
  $script:Cur.production['DATABASE_MIGRATE_URL'] = $realProd['DATABASE_MIGRATE_URL']
  $app = $script:Accounts | Where-Object n -eq 'flow_prod_app'
  $mig = $script:Accounts | Where-Object n -eq 'flow_prod_migrate'
  $P = New-RealProvider $client

  T REAL 'login flow_prod_app via real defaults file (path with spaces)' ((Test-FlowAccount $P $app) -eq 'OK') (Test-FlowAccount $P $app)
  T REAL 'no temporary file after a login' ((Count-Scratch) -eq 0 -and $script:SecretFiles.Count -eq 0)
  $m = Test-FlowAccount $P $mig
  T REAL 'stored-but-not-applied credential classified DENIED' ($m -eq 'DENIED') $m
  $script:Cur.prodBackup['BACKUP_DATABASE_URL'] = "mysql://flow_prod_backup:$(New-Secret 24)@127.0.0.1:3306/pdabliss_flow"
  $b = Test-FlowAccount $P ($script:Accounts | Where-Object n -eq 'flow_prod_backup')
  T REAL 'random credential classified DENIED (no throw)' ($b -eq 'DENIED') $b
  T REAL 'missing credential classified MISSING' ((Test-FlowAccount $P ($script:Accounts | Where-Object n -eq 'flow_test')) -eq 'MISSING')

  # Regression of the 19:43 failure: a session defaults file (stand-in for the administrator, using
  # flow_prod_app) must survive child logins and many consecutive invocations.
  $cred = Get-UrlPassword $realProd['DATABASE_URL']
  ProviderReal_OpenAdmin $P @{ user = $cred[0]; password = $cred[1] }; $cred = $null
  $okAll = $true; $n = 0
  for ($i = 1; $i -le 10; $i++) {
    $who = (ProviderReal_Admin $P @{ sql = 'SELECT CURRENT_USER();' }) -join ''
    $okAll = $okAll -and $who -like 'flow_prod_app@*'; $n++
    $okAll = $okAll -and ((Test-FlowAccount $P $app) -eq 'OK') -and ((Test-FlowAccount $P $mig) -eq 'DENIED')
    $okAll = $okAll -and [IO.File]::Exists($P.admin.Path)
  }
  T REAL 'session file survives 10 rounds of session query + 2 child logins' ($okAll -and (Count-Scratch) -eq 1) "rounds=$n scratch=$(Count-Scratch)"
  $si = ProviderReal_ServerInfo $P @{}
  T REAL 'ServerInfo through session (MariaDB on this computer)' ($si.version -match '(?i)mariadb' -and $si.host -ieq $env:COMPUTERNAME) "$($si.version) $($si.host)"
  $ds = ProviderReal_DbState $P @{ db = 'pdabliss_flow' }
  T REAL 'DbState through session (pdabliss_flow exists, 0 tables)' ($ds.exists -eq 1 -and $ds.tables -eq 0) "exists=$($ds.exists) tables=$($ds.tables) ledger=$($ds.ledger)"
  # A failing statement: mariadb.exe echoes the statement text; only the ERROR line may be surfaced.
  $err = $null; try { ProviderReal_Admin $P @{ sql = "SELECT 'STATEMENT-TEXT-MARKER' FROM pdabliss_flow.flow_no_such_table_zz;" } | Out-Null } catch { $err = $_.Exception.Message }
  T REAL 'failed statement: ERROR line surfaced, statement text never' ($err -match 'ERROR 1146' -and $err -notmatch 'STATEMENT-TEXT-MARKER') $err
  # Identity check before every use: an externally removed/replaced file is refused with a clear error.
  $saved = $P.admin
  [void](Remove-SecretFile $saved.Path)
  $err = $null; try { ProviderReal_Admin $P @{ sql = 'SELECT 1;' } | Out-Null } catch { $err = $_.Exception.Message }
  T REAL 'removed session file refused before mariadb.exe runs' ($err -match 'no longer exists') $err
  $P.admin = $null
  T REAL 'close session leaves nothing' ((Count-Scratch) -eq 0 -and $script:SecretFiles.Count -eq 0)

  # 20 consecutive real logins (repeated helper execution)
  $okRep = $true; for ($i = 1; $i -le 20; $i++) { $okRep = $okRep -and ((Test-FlowAccount $P $app) -eq 'OK') }
  T REAL '20 consecutive real logins' ($okRep -and (Count-Scratch) -eq 0)

  # Cleanup on exception (what the entry script's trap does)
  try { $cred = Get-UrlPassword $realProd['DATABASE_URL']; ProviderReal_OpenAdmin $P @{ user = $cred[0]; password = $cred[1] }; $cred = $null; throw 'injected' } catch { Clear-AllSecretFiles }
  T REAL 'exception path removes session file' ((Count-Scratch) -eq 0 -and $script:SecretFiles.Count -eq 0)

  # Interrupted process (no trap, no finally): a child process opens a session and is terminated.
  $child = Join-Path $root 'child-kill.ps1'
  [IO.File]::WriteAllText($child, @"
. '$PSScriptRoot\flow-provision-lib.ps1'
Initialize-FlowProvisionModel '$base' `$env:COMPUTERNAME 3306
[void](New-OptionFile 'flow_selftest_nobody' (New-Secret 24) 'admin-session')
[Environment]::Exit(9)
"@)
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $child | Out-Null
  $left = Count-Scratch
  Clear-StaleSecretFiles
  T REAL 'killed run leaves a file; next run start removes it' ($left -eq 1 -and (Count-Scratch) -eq 0) "left=$left after=$(Count-Scratch)"

  # Lock: a second run is refused while the first holds the lock; released on dispose.
  $l1 = Lock-FlowProvision $base
  $err = $null; try { $l2 = Lock-FlowProvision $base; $l2.Dispose() } catch { $err = $_.Exception.Message }
  $l1.Dispose()
  T REAL 'second concurrent run refused by lock; lock file removed on release' ($err -match 'another provisioning run' -and -not [IO.File]::Exists((Join-Path $base '.provision.lock'))) $err
  $realProd = $null
}

# =============================================================== SIMULATED (MariaDB double)
if ($Section -in 'Sim', 'All') {
  $canon = @('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'CREATE', 'DROP', 'LOCK TABLES', 'SHOW VIEW', 'EVENT', 'TRIGGER')
  function New-FakeServer { return @{ users = @{}; dbs = @{ pdabliss_flow = @{ tables = 0; ledger = 0 } }; adminPw = 'right' } }
  function New-FakeProvider($Server, [string]$FailAt = '') { return [pscustomobject]@{ kind = 'Fake'; srv = $Server; admin = $null; adminPw = $null; failAt = $FailAt; ops = [Collections.Generic.List[string]]::new(); count = @{} } }
  function Fake-Step($P, [string]$Op) {
    $P.count[$Op] = 1 + [int]$P.count[$Op]; $P.ops.Add("${Op}#$($P.count[$Op])")
    if ($P.failAt -eq "${Op}#$($P.count[$Op])") { throw "INJECTED failure at ${Op}#$($P.count[$Op])" }
  }
  function Fake-Admin($P, [string]$Op) { if (-not $P.admin) { throw 'administrator session is not open' }; Assert-OptionFile $P.admin; Fake-Step $P $Op }
  function ProviderFake_LoginAs($P, $A) {
    $o = New-OptionFile $A.user $A.password 'account-login' # same lifecycle as the real provider
    try {
      Assert-OptionFile $o; Fake-Step $P "LoginAs:$($A.user)"
      $u = $P.srv.users[$A.user]
      if (-not $u -or $u.pw -ne $A.password) { return [pscustomobject]@{ code = 1; out = @("ERROR 1045 (28000): Access denied for user '$($A.user)'@'localhost' (using password: YES)") } }
      $lines = @("$($A.user)@localhost", "GRANT USAGE ON *.* TO ``$($A.user)``@``localhost`` IDENTIFIED BY PASSWORD '*0000'")
      $privs = @($u.grants -split ',' | ForEach-Object { $_.Trim() })
      $ordered = if ($privs -contains 'ALL PRIVILEGES') { 'ALL PRIVILEGES' } else { ($canon | Where-Object { $privs -contains $_ }) -join ', ' }
      $lines += "GRANT $ordered ON ``$($u.db)``.* TO ``$($A.user)``@``localhost``"
      if ($u.extra) { $lines += $u.extra }
      return [pscustomobject]@{ code = 0; out = $lines }
    } finally { [void](Remove-SecretFile $o.Path) }
  }
  function ProviderFake_OpenAdmin($P, $A) { $P.admin = New-OptionFile $A.user $A.password 'admin-session'; $P.adminPw = $A.password }
  function ProviderFake_CloseAdmin($P, $A) { if ($P.admin) { [void](Remove-SecretFile $P.admin.Path); $P.admin = $null } }
  function ProviderFake_ServerInfo($P, $A) { Fake-Admin $P 'ServerInfo'; if ($P.adminPw -ne $P.srv.adminPw) { throw "MariaDB command failed: ERROR 1045 (28000): Access denied for user 'root'@'localhost'" }; return @{ version = '12.3.3-MariaDB'; host = $script:Computer } }
  function ProviderFake_DbState($P, $A) { Fake-Admin $P 'DbState'; $d = $P.srv.dbs[$A.db]; if ($d) { return @{ exists = 1; tables = $d.tables; ledger = $d.ledger } } return @{ exists = 0; tables = 0; ledger = 0 } }
  function ProviderFake_CreateDb($P, $A) { Fake-Admin $P 'CreateDb'; $P.srv.dbs[$A.db] = @{ tables = 0; ledger = 0 } }
  # Applies exactly what the REAL SQL builder produces (password, grants, both hosts) - so a broken
  # builder (e.g. an empty password) fails here instead of on the server.
  function ProviderFake_SetAccount($P, $A) {
    Fake-Admin $P "SetAccount:$($A.acct.n)"
    $sql = Get-SetAccountSql $A.acct $A.password
    $pws = @([regex]::Matches($sql, "IDENTIFIED BY '([^']*)'") | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
    $grants = @([regex]::Matches($sql, "(?:^|;\s*)GRANT ([A-Z ,]+?) ON ``([^``]+)``\.\* TO '([^']+)'@'([^']+)'") | ForEach-Object { "$($_.Groups[1].Value)|$($_.Groups[2].Value)|$($_.Groups[3].Value)" } | Sort-Object -Unique)
    $hosts = @([regex]::Matches($sql, "ALTER USER '[^']+'@'([^']+)'") | ForEach-Object { $_.Groups[1].Value } | Sort-Object -Unique)
    if ($pws.Count -ne 1 -or $grants.Count -ne 1 -or ($hosts -join ',') -ne '127.0.0.1,localhost') { throw "fake server: unexpected account SQL shape (pw=$($pws.Count) grants=$($grants.Count) hosts=$($hosts -join ','))" }
    $g, $db, $user = $grants[0] -split '\|'
    $P.srv.users[$user] = @{ pw = $pws[0]; grants = $g; db = $db }
    if ($P.failAt -eq "AfterSet:$($A.acct.n)") { throw "INJECTED failure after applying $($A.acct.n)" }
  }
  function ProviderFake_FinalChecks($P, $A) { Fake-Admin $P 'FinalChecks'; return @{ global = @(); hosts = @($P.srv.users.Keys | ForEach-Object { "$_@localhost"; "$_@127.0.0.1" }) } }

  $simRoot = Join-Path $root 'sim base with spaces'
  function Reset-Sim { if ([IO.Directory]::Exists($simRoot)) { [IO.Directory]::Delete($simRoot, $true) }; [void][IO.Directory]::CreateDirectory($simRoot) }
  # One "process": fresh model from disk, empty secret registry (a new process knows nothing).
  function Invoke-SimRun($Server, [string]$FailAt = '', [switch]$Verify, [switch]$NoCleanup, [string]$AdminPw = 'right') {
    $script:SecretFiles = [ordered]@{}
    Initialize-FlowProvisionModel (Join-Path $simRoot '.pdabliss\flow') 'SIMHOST' 3306
    $P = New-FakeProvider $Server $FailAt
    $opened = @{ n = 0 }
    $open = { $opened.n++; ProviderFake_OpenAdmin $P @{ user = 'root'; password = $AdminPw } }
    $err = $null; $r = $null
    try { $r = Invoke-FlowProvisionCore $P $open -VerifyOnly:$Verify 6>$null } catch { $err = "$($_.Exception.Message) @ $([IO.Path]::GetFileName($_.InvocationInfo.ScriptName)):$($_.InvocationInfo.ScriptLineNumber)"; if (-not $NoCleanup) { Clear-AllSecretFiles } }
    return [pscustomobject]@{ r = $r; err = $err; P = $P; adminOpened = $opened.n; scratch = (Count-Scratch) }
  }
  function Get-StoredPw([string]$Name) { $a = $script:Accounts | Where-Object n -eq $Name; $u = $script:Cur[$a.f][$a.k]; if ($u) { (Get-UrlPassword $u)[1] } }
  function All-Ok($Server) { Initialize-FlowProvisionModel (Join-Path $simRoot '.pdabliss\flow') 'SIMHOST' 3306; $P = New-FakeProvider $Server; return -not @($script:Accounts | Where-Object { (Test-FlowAccount $P $_) -ne 'OK' }).Count }

  # S1 fresh provisioning
  Reset-Sim; $srv = New-FakeServer
  $x = Invoke-SimRun $srv
  T SIM 'fresh: 9 accounts set and verified, 1 admin session, no secret files left' (-not $x.err -and (All-Ok $srv) -and $x.adminOpened -eq 1 -and @($x.P.ops | Where-Object { $_ -like 'SetAccount*' }).Count -eq 9 -and $x.scratch -eq 0) "$($x.err)"
  $aclOk = -not @($script:Files.Keys | Where-Object { Test-FlowAcl $script:Files[$_].path $false $script:Files[$_].system }).Count
  T SIM 'fresh: 6 files with exact ACLs (test.env user-only)' $aclOk
  T SIM 'fresh: 4 missing databases created, existing one kept' (@($x.P.ops | Where-Object { $_ -like 'CreateDb*' }).Count -eq 4)

  # S2 replica of the real state after 19:43: app OK, migrate stored-but-not-applied, 7 missing
  Reset-Sim; $srv = New-FakeServer
  $x = Invoke-SimRun $srv -FailAt 'SetAccount:flow_prod_migrate#1'
  $srv.users.Remove('flow_prod_migrate'); $srv.users['flow_prod_migrate'] = @{ pw = 'lost-in-first-run'; grants = 'ALL PRIVILEGES'; db = 'pdabliss_flow' }
  Initialize-FlowProvisionModel (Join-Path $simRoot '.pdabliss\flow') 'SIMHOST' 3306; $appPw = Get-StoredPw 'flow_prod_app'
  $v = Invoke-SimRun $srv -Verify
  T SIM 'replica: verify shows app OK, migrate DENIED, 7 MISSING' ($v.r.state['flow_prod_app'] -eq 'OK' -and $v.r.state['flow_prod_migrate'] -eq 'DENIED' -and @($v.r.state.Values | Where-Object { $_ -eq 'MISSING' }).Count -eq 7) (($v.r.state.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ' ')
  $x = Invoke-SimRun $srv
  $sets = @($x.P.ops | Where-Object { $_ -like 'SetAccount*' })
  T SIM 'replica resume: exactly 8 accounts recovered, flow_prod_app untouched' (-not $x.err -and (All-Ok $srv) -and $sets.Count -eq 8 -and -not ($sets -match 'flow_prod_app#') -and (Get-StoredPw 'flow_prod_app') -eq $appPw -and $x.scratch -eq 0) "$($x.err) sets=$($sets.Count)"

  # S3 everything already OK: no administrator prompt at all
  $x = Invoke-SimRun $srv
  T SIM 'all OK: no admin login requested, no account changed' (-not $x.err -and $x.adminOpened -eq 0 -and -not @($x.P.ops | Where-Object { $_ -like 'SetAccount*' }).Count)

  # S4 failure injection at every account step, then resume (with and without cleanup = killed)
  $names = @($script:Accounts | ForEach-Object n)
  $fails = 0; $cases = 0
  foreach ($n in $names) {
    foreach ($mode in "SetAccount:$n#1", "AfterSet:$n", "LoginAs:$n#1", "LoginAs:$n#2") {
      foreach ($kill in $false, $true) {
        $cases++
        Reset-Sim; $srv = New-FakeServer
        $x1 = Invoke-SimRun $srv -FailAt $mode -NoCleanup:$kill
        Initialize-FlowProvisionModel (Join-Path $simRoot '.pdabliss\flow') 'SIMHOST' 3306
        $before = @{}; $Pchk = New-FakeProvider $srv
        foreach ($a in $script:Accounts) { if ((Test-FlowAccount $Pchk $a) -eq 'OK') { $before[$a.n] = Get-StoredPw $a.n } }
        $leftAfterFail = $x1.scratch
        $x2 = Invoke-SimRun $srv
        $resetGood = @($x2.P.ops | Where-Object { $_ -like 'SetAccount*' } | Where-Object { $s = $_; $before.Keys | Where-Object { $s -like "SetAccount:$_#*" } })
        $kept = -not @($before.Keys | Where-Object { (Get-StoredPw $_) -ne $before[$_] }).Count
        $ok = $x1.err -and -not $x2.err -and (All-Ok $srv) -and -not $resetGood.Count -and $kept -and $x2.scratch -eq 0 -and ($kill -or $leftAfterFail -eq 0)
        if (-not $ok) { $fails++; T SIM "inject $mode kill=$kill" $false "err1=$($x1.err) err2=$($x2.err) resetGood=$($resetGood -join ',') left=$leftAfterFail" }
      }
    }
  }
  T SIM "failure injection: $cases cases (9 accounts x before-apply / after-apply / post-set verify / final verify x cleaned-up / killed) all resume to 9 OK, working credentials kept, no leftovers" ($fails -eq 0) "failed=$fails"

  # S5 other failure points
  foreach ($fp in 'ServerInfo#1', 'DbState#3', 'CreateDb#2', 'FinalChecks#1') {
    Reset-Sim; $srv = New-FakeServer
    $x1 = Invoke-SimRun $srv -FailAt $fp; $x2 = Invoke-SimRun $srv
    T SIM "inject $fp then resume" ($x1.err -and $x1.scratch -eq 0 -and -not $x2.err -and (All-Ok $srv) -and $x2.scratch -eq 0) "$($x1.err) / $($x2.err)"
  }
  # S6 wrong administrator password: nothing changed, no file left, resume works
  Reset-Sim; $srv = New-FakeServer
  $x1 = Invoke-SimRun $srv -AdminPw 'wrong'; $x2 = Invoke-SimRun $srv
  T SIM 'wrong admin password: no account changed, no file left; next run succeeds' ($x1.err -match '1045' -and -not @($x1.P.ops | Where-Object { $_ -like 'SetAccount*' }).Count -and $x1.scratch -eq 0 -and -not $x2.err -and (All-Ok $srv)) "$($x1.err)"
  # S7 ownership stop: pdabliss_flow has foreign tables
  Reset-Sim; $srv = New-FakeServer; $srv.dbs.pdabliss_flow = @{ tables = 3; ledger = 0 }
  $x = Invoke-SimRun $srv
  T SIM 'foreign tables in pdabliss_flow: stops before any account change, no file left' ($x.err -match 'STOP-SAFE' -and -not @($x.P.ops | Where-Object { $_ -like 'SetAccount*' }).Count -and $x.scratch -eq 0) "$($x.err)"
  # S8 grant drift on a working account: detected and repaired (exact grants)
  Reset-Sim; $srv = New-FakeServer; [void](Invoke-SimRun $srv)
  $srv.users['flow_prod_app'].extra = 'GRANT SELECT ON `other_db`.* TO `flow_prod_app`@`localhost`'
  $v = Invoke-SimRun $srv -Verify
  $x = Invoke-SimRun $srv
  T SIM 'extra grant detected as GRANTS drift and re-provisioned' ($v.r.state['flow_prod_app'] -like 'GRANTS:*' -and -not $x.err -and (All-Ok $srv)) $v.r.state['flow_prod_app']
  # S9 ACL tampering: inherited ACL on a file and a folder is restricted again, never widened
  $f = $script:Files.production.path
  $acl = [IO.File]::GetAccessControl($f); $acl.SetAccessRuleProtection($false, $true); [IO.File]::SetAccessControl($f, $acl)
  $dacl = [IO.Directory]::GetAccessControl($script:Base); $dacl.SetAccessRuleProtection($false, $true); [IO.Directory]::SetAccessControl($script:Base, $dacl)
  $tampered = [bool](Test-FlowAcl $f $false $true)
  $x = Invoke-SimRun $srv
  T SIM 'tampered (inherited) ACLs detected and restricted again' ($tampered -and -not $x.err -and -not (Test-FlowAcl $f $false $true) -and -not (Test-FlowAcl $script:Base $true $true))
  Reset-Sim
}

$fail = @($results | Where-Object { $_ -match '^(STATIC|REAL|SIM) FAIL' }).Count
$results.Add("SUMMARY $(@($results | Where-Object { $_ -match '^(STATIC|REAL|SIM) PASS' }).Count) pass, $fail fail")
Write-Host $results[$results.Count - 1]
if ($Out) { [IO.File]::WriteAllLines($Out, $results) }
exit $(if ($fail) { 1 } else { 0 })
