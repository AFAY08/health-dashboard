<#
  Coach vault sync for Windows (Windows PowerShell 5.1 or PowerShell 7).
  Downloads the coach's Obsidian notes from the dashboard and writes them into your vault.

  First time (from the dashboard, Settings > Obsidian, which fills in the key):
    coach-sync.ps1 -Install -Vault "C:\Users\you\vault" -Key "cvk_..."
  After that a Windows scheduled task runs it every day at 2:15 PM (after the coach's last morning run) and when you sign in.
  Run now:      coach-sync.ps1
  Remove:       coach-sync.ps1 -Uninstall

  It only writes inside <vault>\Coach and <vault>\Project, never deletes anything, and skips
  files that haven't changed. The key is read-only (it can download the notes, nothing else)
  and is stored encrypted for your Windows account (DPAPI) in %LOCALAPPDATA%\CoachVault.
#>
param(
  [string]$Vault,
  [string]$Key,
  [string]$Base = "https://your-app.vercel.app",
  [string]$At = "2:15PM",
  [switch]$Install,
  [switch]$Uninstall
)
$ErrorActionPreference = "Stop"
$TaskName = "Coach vault sync"
$Roots = @("Coach", "Project")
$Home_ = Join-Path $env:LOCALAPPDATA "CoachVault"
$KeyFile = Join-Path $Home_ "key.dat"
$ConfigFile = Join-Path $Home_ "config.json"
$LogFile = Join-Path $Home_ "sync.log"
$Installed = Join-Path $Home_ "coach-sync.ps1"
New-Item -ItemType Directory -Force -Path $Home_ | Out-Null

function Log([string]$msg) {
  $line = "{0}  {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $msg
  Write-Host $line
  Add-Content -Path $LogFile -Value $line -Encoding UTF8
}

if ($Uninstall) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Remove-Item -Force -ErrorAction SilentlyContinue $KeyFile, $ConfigFile, $Installed
  Write-Host "Removed the scheduled task and the saved key. Your vault notes were left as they are."
  return
}

# Save the key (encrypted for this Windows user) and the vault path.
if ($Key) {
  if ($Key -notmatch '^cvk_[A-Za-z0-9_-]{43}$') { throw "That doesn't look like a vault key (cvk_...). Create one in the dashboard: Settings > Obsidian." }
  ConvertTo-SecureString -String $Key -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -Path $KeyFile -Encoding ASCII
}
if ($Vault) {
  $Vault = [IO.Path]::GetFullPath($Vault)
  @{ vault = $Vault; base = $Base } | ConvertTo-Json | Set-Content -Path $ConfigFile -Encoding UTF8
} elseif (Test-Path $ConfigFile) {
  $cfg = Get-Content -Raw -Path $ConfigFile | ConvertFrom-Json
  $Vault = $cfg.vault
  if (-not $PSBoundParameters.ContainsKey("Base") -and $cfg.base) { $Base = $cfg.base }
}
if (-not $Vault) { throw "Pass -Vault with your Obsidian vault folder the first time." }
if (-not (Test-Path $Vault)) { throw "Vault folder not found: $Vault" }
if (-not (Test-Path $KeyFile)) { throw "No key saved. Pass -Key (from the dashboard, Settings > Obsidian)." }

if ($Install) {
  $self = $PSCommandPath
  if ($self -and ([IO.Path]::GetFullPath($self) -ne [IO.Path]::GetFullPath($Installed))) { Copy-Item -Force -Path $self -Destination $Installed }
  $action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$Installed`""
  $daily = New-ScheduledTaskTrigger -Daily -At $At
  $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
  $desc = "Writes the coach's notes into $Vault (Coach and Project folders only)."
  try {
    $logon = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($daily, $logon) -Settings $settings -Description $desc -Force | Out-Null
    Log "Installed: scheduled task '$TaskName' runs daily at $At (or as soon as the PC is on after that) and at sign-in."
  } catch {
    # Some Windows setups only let administrators add sign-in triggers; the daily one is enough.
    Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $daily -Settings $settings -Description $desc -Force | Out-Null
    Log "Installed: scheduled task '$TaskName' runs daily at $At (or as soon as the PC is on after that)."
  }
}

# Sync
$secure = Get-Content -Path $KeyFile | ConvertTo-SecureString
$plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
$work = Join-Path ([IO.Path]::GetTempPath()) ("coach-vault-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Force -Path $work | Out-Null
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $zip = Join-Path $work "vault.zip"
  try {
    Invoke-WebRequest -UseBasicParsing -Uri "$Base/api/analysis/vault?format=zip" -Headers @{ Authorization = "Bearer $plain" } -OutFile $zip -TimeoutSec 120
  } catch {
    $code = $null; if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    if ($code -eq 401) { throw "The dashboard rejected the key (revoked?). Make a new one in Settings > Obsidian and run with -Key." }
    throw "Download failed: $($_.Exception.Message)"
  }
  $out = Join-Path $work "x"
  Expand-Archive -Path $zip -DestinationPath $out -Force
  $written = 0; $same = 0
  foreach ($root in $Roots) {
    $src = Join-Path $out $root
    if (-not (Test-Path $src)) { continue }
    $srcFull = (Resolve-Path $src).Path
    foreach ($f in Get-ChildItem -Path $src -Recurse -File) {
      $rel = $f.FullName.Substring($srcFull.Length).TrimStart('\', '/')
      $dest = Join-Path (Join-Path $Vault $root) $rel
      if (Test-Path -LiteralPath $dest) {
        if ((Get-FileHash -LiteralPath $f.FullName).Hash -eq (Get-FileHash -LiteralPath $dest).Hash) { $same++; continue }
      }
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
      Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
      $written++
    }
  }
  Log "Synced into ${Vault}: $written written, $same unchanged."
} catch {
  Log "ERROR: $($_.Exception.Message)"
  throw
} finally {
  $plain = $null
  Remove-Item -Recurse -Force -ErrorAction SilentlyContinue $work
}
