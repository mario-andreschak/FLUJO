<#
.SYNOPSIS
    FLUJO uninstaller for Windows.

.DESCRIPTION
    Reverses what scripts\install.ps1 did:
      - Optionally removes the prerequisites it installed via winget (Git, Node.js,
        Python, uv, ripgrep, and Ollama if it was installed). For each one it asks, defaulting
        to YES when FLUJO installed it and NO when it was already on the system (read
        from the install manifest).
      - Removes the global 'flujo' command and its user-PATH entry.
      - Removes the desktop shortcut.
      - Optionally reverts the CurrentUser execution policy (only if FLUJO set it).
      - Deletes the FLUJO install folder: the program in app\ and all user data in
        workspaces\ (installs from before #1777 also hold the source code there).

    It only says that FLUJO has been uninstalled once the folder is gone. While another
    program holds a file, it says so and tries again when the person asks for it.

    Designed to be run either directly:

        powershell -ExecutionPolicy Bypass -File scripts\uninstall.ps1

    or as a one-liner straight from GitHub:

        irm https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/uninstall.ps1 | iex

    The folder to delete is taken from the install manifest
    (%LOCALAPPDATA%\FLUJO-cli\install-manifest.json), so the one-liner works even though
    the script itself never lives on disk inside the install folder.

.NOTES
    Installs done before the manifest existed have no manifest. In that case the script
    detects which prerequisites are present and asks about each one, defaulting to NO
    (keep) since it cannot prove FLUJO installed them.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$installerFunctionsPath = if ($PSScriptRoot) { Join-Path $PSScriptRoot 'installer-functions.ps1' } else { $null }
if ($installerFunctionsPath -and (Test-Path -LiteralPath $installerFunctionsPath)) {
    . $installerFunctionsPath
} else {
    $installerFunctionsUrl = 'https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/installer-functions.ps1'
    Invoke-Expression ([string](Invoke-RestMethod -Uri $installerFunctionsUrl))
}

# Match install.ps1: relax the policy for THIS process so .ps1 shims work this session.
try {
    Set-ExecutionPolicy -ExecutionPolicy Bypass -Scope Process -Force -ErrorAction Stop
} catch { }

function Write-Step([string]$Message) { Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host "    $Message" -ForegroundColor Green }
function Write-Warn2([string]$Message) { Write-Host "    $Message" -ForegroundColor Yellow }

function Test-Command([string]$Name) {
    return Test-CommandAvailable -CommandName $Name
}

# Yes/No prompt with a configurable default (returned on empty/unrecognized input).
function Read-YesNo([string]$Prompt, [bool]$DefaultYes) {
    $suffix = if ($DefaultYes) { '(Y/n)' } else { '(y/N)' }
    $ans = Read-Host "$Prompt $suffix"
    if ($ans -match '^\s*(y|yes)\s*$') { return $true }
    if ($ans -match '^\s*(n|no)\s*$')  { return $false }
    return $DefaultYes
}

# The winget IDs install.ps1 uses, for the fallback path when there is no manifest.
$KnownPrereqs = Get-KnownInstallerPrerequisites

Write-Host "FLUJO Uninstaller" -ForegroundColor Magenta
Write-Host "=================" -ForegroundColor Magenta

# ---------------------------------------------------------------------------
# 1. Load the install manifest (written by install.ps1), if present.
# ---------------------------------------------------------------------------
$binDir = Join-Path $env:LOCALAPPDATA 'FLUJO-cli'
$manifestPath = Join-Path $binDir 'install-manifest.json'
$manifest = $null
if (Test-Path -LiteralPath $manifestPath) {
    try {
        $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
        Write-Ok "Found install manifest: $manifestPath"
    } catch {
        Write-Warn2 "Install manifest is unreadable ($($_.Exception.Message)); continuing without it."
        $manifest = $null
    }
} else {
    Write-Warn2 "No install manifest found - this install predates it (or was moved)."
}

# ---------------------------------------------------------------------------
# 2. Resolve the install directory to delete.
# ---------------------------------------------------------------------------
if ($manifest -and $manifest.installDir) {
    $installDir = [string]$manifest.installDir
    # Prefer the binDir recorded in the manifest if present.
    if ($manifest.binDir) { $binDir = [string]$manifest.binDir }
} else {
    $defaultDir = Get-DefaultInstallDirectory -LocalAppData $env:LOCALAPPDATA -HomeDirectory $HOME
    $guess = if ($env:FLUJO_DIR) {
        $env:FLUJO_DIR
    } elseif ($PSScriptRoot -and (Test-Path -LiteralPath (Join-Path (Split-Path -Parent $PSScriptRoot) 'package.json'))) {
        Split-Path -Parent $PSScriptRoot   # running as a file from <install>\scripts
    } else {
        $defaultDir
    }
    $answer = Read-Host "Where is FLUJO installed? (press Enter for: $guess)"
    $installDir = if ([string]::IsNullOrWhiteSpace($answer)) { $guess } else { $answer.Trim() }
}
$installDir = [Environment]::ExpandEnvironmentVariables($installDir)

if ([string]::IsNullOrWhiteSpace($installDir)) {
    throw "Could not determine the FLUJO install directory. Aborting."
}
Write-Ok "FLUJO install directory: $installDir"
if (-not (Test-Path -LiteralPath (Join-Path $installDir 'package.json')) -and -not (Get-InstalledFlujoPackage -InstallDirectory $installDir)) {
    Write-Warn2 "Warning: '$installDir' does not look like a FLUJO install (no FLUJO program in it)."
    Write-Warn2 "Double-check the path below before confirming - the wrong folder could be deleted."
}

# ---------------------------------------------------------------------------
# 3. Gather all choices up front (prereqs, execution policy), then confirm.
# ---------------------------------------------------------------------------
# Build the list of prerequisites to ask about. The helper calculates defaults;
# this script owns the prompts and later package-manager side effects.
if ($manifest -and (@($manifest.PSObject.Properties.Name) -contains 'prerequisites')) {
    Write-Step "Prerequisites (winget). FLUJO-installed default to remove; pre-existing default to keep."
} else {
    Write-Step "Prerequisites (winget). No manifest - cannot confirm which FLUJO installed, so each defaults to KEEP."
}
$prerequisiteDecisions = Get-UninstallPrerequisiteDecisions -Manifest $manifest `
    -KnownPrerequisites $KnownPrereqs -CommandResolver { param($Name) Test-Command $Name } `
    -AnswerResolver {
        param($Candidate)
        if ($Candidate.Command -eq 'node') {
            Write-Warn2 "Note: Node.js/npm is shared by many tools; removing it affects them too."
        }
        if ($Candidate.HasManifest) {
            $note = if ($Candidate.Preexisting) { "was already on your system before FLUJO" } else { "installed by FLUJO" }
            return Read-YesNo "Remove $($Candidate.DisplayName)? ($note; winget: $($Candidate.WingetId))" $Candidate.DefaultRemove
        }
        return Read-YesNo "Remove $($Candidate.DisplayName)? (can't confirm FLUJO installed it; winget: $($Candidate.WingetId))" $false
    }
foreach ($decision in $prerequisiteDecisions | Where-Object { -not $_.Present }) {
    Write-Ok "$($decision.DisplayName) is not installed (nothing to remove)."
}
$toRemove = @($prerequisiteDecisions | Where-Object { $_.Remove } | ForEach-Object {
    [PSCustomObject]@{ wingetId = $_.WingetId; displayName = $_.DisplayName }
})

# Claude Code CLI (npm global) - offer removal only if FLUJO installed it (and it
# wasn't already present), mirroring the prereq default-to-remove behavior.
$removeClaudeCli = $false
if ($manifest -and $manifest.claudeCli -and $manifest.claudeCli.installed -and `
    -not $manifest.claudeCli.preexisting -and (Test-Command 'claude')) {
    $pkg = if ($manifest.claudeCli.npmPackage) { [string]$manifest.claudeCli.npmPackage } else { '@anthropic-ai/claude-code' }
    $removeClaudeCli = Read-YesNo "Remove the Claude Code CLI that FLUJO installed (npm: $pkg)?" $true
}

# Execution policy revert - only offered if the manifest records that FLUJO set it.
$revertPolicy = $false
if ($manifest -and $manifest.executionPolicyChanged) {
    $revertPolicy = Read-YesNo "FLUJO set your PowerShell execution policy to RemoteSigned. Revert it to Restricted?" $false
}

# ---------------------------------------------------------------------------
# 4. Final destructive confirmation (gates everything below).
# ---------------------------------------------------------------------------
Write-Host ""
Write-Warn2 "This will PERMANENTLY DELETE the FLUJO folder:"
Write-Warn2 "    $installDir"
Write-Warn2 "including workspaces\ - ALL your flows, encrypted API keys, MCP server configs and chat"
Write-Warn2 "history. If you want to keep any of it, cancel now and use FLUJO's built-in"
Write-Warn2 "backup/export first."
$confirm = Read-Host "Type DELETE (in capitals) to confirm, or anything else to cancel"
if ($confirm -cne 'DELETE') {
    Write-Host "`nCancelled. Nothing was changed." -ForegroundColor Green
    return
}

# ---------------------------------------------------------------------------
# 5. Execute.
# ---------------------------------------------------------------------------

# 5a. Close the running FLUJO of this folder the way the setup does: it may keep its data elsewhere, and saves first.
Stop-FlujoInstallProcesses -InstallDir $installDir

# 5b. Remove the Claude Code CLI (npm global) if FLUJO installed it, while Node.js and its npm are still there: the ones of
# this computer, or the private ones the setup fetched.
if ($removeClaudeCli) {
    $pkg = if ($manifest.claudeCli.npmPackage) { [string]$manifest.claudeCli.npmPackage } else { '@anthropic-ai/claude-code' }
    Write-Step "Removing Claude Code CLI via npm ($pkg)"
    $privateNode = @(Get-ChildItem -LiteralPath (Join-Path $binDir 'runtime') -Directory -ErrorAction SilentlyContinue |
        Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'npm.cmd') } | ForEach-Object { $_.FullName })
    if ($privateNode.Count -gt 0) { $env:Path = (@($privateNode) + @($env:Path)) -join ';' }
    try {
        npm uninstall -g $pkg | Out-Host
        Write-Ok "Claude CLI removed (or removal started)."
    } catch {
        Write-Warn2 "Could not remove the Claude CLI: $($_.Exception.Message)"
    }
}

# 5b-2. Uninstall the chosen prerequisites via winget.
foreach ($p in $toRemove) {
    Write-Step "Removing $($p.displayName) via winget ($($p.wingetId))"
    try {
        winget uninstall --id $p.wingetId -e --silent
        Write-Ok "$($p.displayName) removed (or removal started)."
    } catch {
        Write-Warn2 "Could not remove $($p.displayName): $($_.Exception.Message)"
    }
}

# 5c. Remove the desktop shortcut (reverses Add-DesktopShortcut).
try {
    $lnk = Join-Path ([Environment]::GetFolderPath('Desktop')) 'FLUJO.lnk'
    if (Test-Path -LiteralPath $lnk) {
        Remove-Item -LiteralPath $lnk -Force
        Write-Ok "Desktop shortcut removed."
    }
} catch {
    Write-Warn2 "Could not remove desktop shortcut: $($_.Exception.Message)"
}

# 5d. Remove the 'flujo' bin dir from the user PATH (reverses Register-FlujoCommand).
#     The flujo.cmd file and the manifest inside binDir are deleted by the detached
#     helper below (along with the install folder).
try {
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($userPath) {
        $target = $binDir.TrimEnd('\')
        $kept = $userPath -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ne $target) }
        $newPath = $kept -join ';'
        if ($newPath -ne $userPath) {
            [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
            Write-Ok "'flujo' command removed from your user PATH."
        }
    }
} catch {
    Write-Warn2 "Could not update user PATH: $($_.Exception.Message)"
}

# 5e. Revert execution policy if requested.
if ($revertPolicy) {
    try {
        Set-ExecutionPolicy -ExecutionPolicy Restricted -Scope CurrentUser -Force -ErrorAction Stop
        Write-Ok "Execution policy reverted to Restricted (CurrentUser)."
    } catch {
        Write-Warn2 "Could not revert execution policy: $($_.Exception.Message)"
    }
}

# 5f. Delete the install folder, then the FLUJO-cli metadata folder. The metadata goes last: it says where FLUJO is, so
#     the uninstaller can be run again for what is left. PowerShell has read this script completely, so the script does
#     not hold its own folder; the current directory would.
Write-Step "Removing the FLUJO folder"
Set-Location $env:TEMP
[Environment]::CurrentDirectory = $env:TEMP
$left = $null
foreach ($folder in @($installDir, $binDir)) {
    while ($reason = Remove-FolderUntilGone -Path $folder) {
        Write-Warn2 "$folder is still there: $reason"
        $answer = Read-Host '    Close the program or window that uses it and press Enter to try again, or type LEAVE to keep the rest'
        if ($answer -match '^\s*leave\s*$') { $left = $folder; break }
    }
    if ($left) { break }
    Write-Ok "Removed: $folder"
}

Write-Host "`nThe 'flujo' command will be gone from new terminals." -ForegroundColor Green
if ($left) {
    Write-Host "FLUJO is not completely uninstalled. This folder is still there: $left" -ForegroundColor Yellow
    Write-Host 'Run the uninstaller again later, or delete the folder yourself.' -ForegroundColor Yellow
} else {
    Write-Host 'FLUJO has been uninstalled.' -ForegroundColor Green
}
