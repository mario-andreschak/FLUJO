# Installs flujo-desktop-setup.exe the way a person does, checks the desktop icon, uses the app and removes it again.
# For throwaway Windows machines: it installs for the current user.
param([Parameter(Mandatory)] [string]$Evidence)
$ErrorActionPreference = 'Stop'
$setup = Join-Path $PSScriptRoot '..\dist\flujo-desktop-setup.exe' | Resolve-Path
$folder = Join-Path $env:LOCALAPPDATA 'Programs\flujo-desktop'
$program = Join-Path $folder 'FLUJO Desktop.exe'
$desktopIcon = Join-Path ([Environment]::GetFolderPath('Desktop')) 'FLUJO Desktop.lnk'
$startMenu = Join-Path ([Environment]::GetFolderPath('Programs')) 'FLUJO Desktop.lnk'
if (Test-Path -LiteralPath $folder) { throw "The app is already installed in $folder." }

$watch = [Diagnostics.Stopwatch]::StartNew()
$install = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
Write-Host "Installed in $([int]$watch.Elapsed.TotalSeconds) seconds (exit $($install.ExitCode))."
if ($install.ExitCode -ne 0) { throw "The setup ended with $($install.ExitCode)." }
foreach ($expected in $program, $desktopIcon, $startMenu) { if (-not (Test-Path -LiteralPath $expected)) { throw "Missing after the installation: $expected" } }
$target = (New-Object -ComObject WScript.Shell).CreateShortcut($desktopIcon).TargetPath
if ($target -ne $program) { throw "The desktop icon opens $target." }

node (Join-Path $PSScriptRoot 'smoke.mjs') --app $program --evidence $Evidence
if ($LASTEXITCODE -ne 0) { throw 'The installed app did not work.' }

$remove = Start-Process -FilePath (Join-Path $folder 'Uninstall FLUJO Desktop.exe') -ArgumentList '/S', "_?=$folder" -Wait -PassThru
if ($remove.ExitCode -ne 0) { throw "Removing the app ended with $($remove.ExitCode)." }
foreach ($gone in $program, $desktopIcon, $startMenu) { if (Test-Path -LiteralPath $gone) { throw "Still there after removing the app: $gone" } }
Write-Host 'Installed, used and removed.'
