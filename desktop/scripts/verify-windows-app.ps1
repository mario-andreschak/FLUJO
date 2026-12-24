# Installs flujo-desktop-setup.exe the way a person does, checks the desktop icon, updates the running app, uses it and
# removes it again. For throwaway Windows machines: it installs for the current user and starts FLUJO with its data.
param([Parameter(Mandatory)] [string]$Evidence)
$ErrorActionPreference = 'Stop'
$setup = Join-Path $PSScriptRoot '..\dist\flujo-desktop-setup.exe' | Resolve-Path
$folder = Join-Path $env:LOCALAPPDATA 'Programs\flujo-desktop'
$program = Join-Path $folder 'FLUJO Desktop.exe'
$desktopIcon = Join-Path ([Environment]::GetFolderPath('Desktop')) 'FLUJO Desktop.lnk'
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'FLUJO Desktop.lnk'
$records = Join-Path $HOME '.flujo\instances'
if (Test-Path -LiteralPath $folder) { throw "The app is already installed in $folder." }
if (Test-Path -LiteralPath $records) { throw "FLUJO is already in use here: $records" }

function Assert-Installed {
  foreach ($expected in $program, $desktopIcon, $startMenu) { if (-not (Test-Path -LiteralPath $expected)) { throw "Missing: $expected" } }
  $target = (New-Object -ComObject WScript.Shell).CreateShortcut($desktopIcon).TargetPath
  if ($target -ne $program) { throw "The desktop icon opens $target." }
}
function Get-AppProcess { Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith($folder, 'OrdinalIgnoreCase') } }

$watch = [Diagnostics.Stopwatch]::StartNew()
$install = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
Write-Host "Installed in $([int]$watch.Elapsed.TotalSeconds) seconds (exit $($install.ExitCode))."
if ($install.ExitCode -ne 0) { throw "The setup ended with $($install.ExitCode)." }
Assert-Installed

# A running FLUJO keeps a record of itself and takes it away when it ends by itself, not when it is killed.
$env:FLUJO_TELEMETRY_URL = 'http://127.0.0.1:9/disabled-telemetry'
Start-Process -FilePath $program -ArgumentList '--hidden'
$until = (Get-Date).AddMinutes(3)
while (-not (Get-ChildItem $records -Filter *.json -ErrorAction Ignore)) {
  if ((Get-Date) -gt $until) { throw 'The installed app did not start FLUJO.' }
  Start-Sleep -Seconds 1
}
$watch.Restart()
$update = Start-Process -FilePath $setup -ArgumentList '--updated', '/S' -Wait -PassThru
Write-Host "Updated the running app in $([int]$watch.Elapsed.TotalSeconds) seconds (exit $($update.ExitCode))."
if ($update.ExitCode -ne 0) { throw "The update ended with $($update.ExitCode)." }
Assert-Installed
if (Get-ChildItem $records -Filter *.json) { throw 'The update killed FLUJO instead of letting it finish.' }
if (Get-AppProcess) { throw "Still running after the update: $((Get-AppProcess).Path -join ', ')" }
if (Test-Path -LiteralPath "$folder.old") { throw 'The update left the old version behind.' }

node (Join-Path $PSScriptRoot 'smoke.mjs') --app $program --evidence $Evidence
if ($LASTEXITCODE -ne 0) { throw 'The installed app did not work.' }

$remove = Start-Process -FilePath (Join-Path $folder 'Uninstall FLUJO Desktop.exe') -ArgumentList '/S', "_?=$folder" -Wait -PassThru
if ($remove.ExitCode -ne 0) { throw "Removing the app ended with $($remove.ExitCode)." }
foreach ($gone in $program, $desktopIcon, $startMenu) { if (Test-Path -LiteralPath $gone) { throw "Still there after removing the app: $gone" } }
Write-Host 'Installed, updated, used and removed.'
