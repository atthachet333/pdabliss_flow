<#
  PDA BLISS FLOW - EP05 masked entry of ONE LINE setting into a protected deployment file.
  Owner-run, only when the corresponding gate is approved (webhook verification, quota read,
  canary). Values are typed hidden, format-checked, never printed, never sent anywhere.

      powershell -NoProfile -ExecutionPolicy Bypass -File scripts\flow-set-secret.ps1 -Target production -Name LINE_MESSAGING_CHANNEL_SECRET

  Changing a running process's configuration requires restarting only that FLOW process.
  This script never rotates or regenerates anything at LINE; it only stores what you type.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory)][ValidateSet('production', 'rehearsal')][string]$Target,
  [Parameter(Mandatory)][ValidateSet('LINE_MESSAGING_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_MESSAGING_CHANNEL_ID', 'LINE_BOT_USER_ID')][string]$Name
)
$ErrorActionPreference = 'Stop'
$file = Join-Path $env:USERPROFILE ".pdabliss\flow\$Target\$Target.env"
if (-not (Test-Path -LiteralPath $file)) { Write-Host 'The deployment file does not exist yet (run flow-db-provision.ps1 first).' -ForegroundColor Yellow; exit 2 }
$rules = @{
  LINE_MESSAGING_CHANNEL_SECRET = '^[0-9a-f]{32}$'
  LINE_CHANNEL_ACCESS_TOKEN     = '^[A-Za-z0-9+/=._-]{40,}$'
  LINE_MESSAGING_CHANNEL_ID     = '^\d{10}$'
  LINE_BOT_USER_ID              = '^U[0-9a-f]{32}$'
}
$sec = Read-Host -AsSecureString "$Name (input hidden)"
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec)
try { $value = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr).Trim() } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
if ($value -cnotmatch $rules[$Name]) { $value = $null; Write-Host "The value does not have the expected format for $Name. Nothing was written." -ForegroundColor Yellow; exit 2 }
$lines = @(Get-Content -LiteralPath $file | Where-Object { $_ -notmatch "^\s*$Name\s*=" })
$lines += "$Name=$value"
$value = $null
# Overwriting the content keeps the file's protected ACL.
[IO.File]::WriteAllLines($file, [string[]]$lines, (New-Object Text.UTF8Encoding($false)))
$lines = $null
$log = 'D:\S2A_PROJECT\PDA_BLISS_FLOW\logs'
if (Test-Path $log) { Add-Content -LiteralPath (Join-Path $log 'secret-changes.log') -Value ("{0} {1} set {2} in {3}.env (value not recorded)" -f (Get-Date -Format o), "$env:USERDOMAIN\$env:USERNAME", $Name, $Target) }
Write-Host "$Name stored for $Target (value not shown). Tell Claude Code it is done." -ForegroundColor Green
