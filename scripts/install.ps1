<#
.SYNOPSIS
    FLUJO installer / updater for Windows.

.DESCRIPTION
    Installs Git, Python, uv and ripgrep via winget, and missing Node.js + npm
    from a checksum-pinned official archive in the user's FLUJO-cli directory,
    refreshes the environment (PATH + vars) for the current session so the new
    tools are usable immediately, clones (or updates) FLUJO, builds it, registers
    a global 'flujo' command (start FLUJO from any folder), and optionally starts
    it. Can also optionally install Ollama (the local-model runtime) via winget;
    FLUJO then talks to it over HTTP.

    Designed to be run either directly:

        powershell -ExecutionPolicy Bypass -File scripts\install.ps1

    or as a one-liner straight from GitHub:

        irm https://raw.githubusercontent.com/mario-andreschak/FLUJO/main/scripts/install.ps1 | iex

    When run as a one-liner it will interactively ask for the install folder
    (default: %LOCALAPPDATA%\FLUJO) and whether to start FLUJO afterwards.

.NOTES
    Parameters only take effect when the script is run as a file. When piped
    through `iex` the script falls back to interactive prompts (or the
    FLUJO_DIR / FLUJO_START / FLUJO_BRANCH / FLUJO_SHORTCUT / FLUJO_OLLAMA
    environment variables if they are set). Corporate networks may additionally
    set FLUJO_HTTP_PROXY / FLUJO_HTTPS_PROXY / FLUJO_NO_PROXY,
    FLUJO_EXTRA_CA_CERTS, FLUJO_PLAYWRIGHT_DOWNLOAD_HOST, and
    FLUJO_PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT. These are process-scoped.
#>
[CmdletBinding()]
param(
    [string]$InstallDir = $env:FLUJO_DIR,
    [string]$Branch     = $(if ($env:FLUJO_BRANCH) { $env:FLUJO_BRANCH } else { 'main' }),
    [switch]$Start
)

$ErrorActionPreference = 'Stop'
$RepoUrl = 'https://github.com/mario-andreschak/FLUJO/'
if ($Branch -notmatch '^[A-Za-z0-9][A-Za-z0-9._/-]*$' -or $Branch.Contains('..')) {
    throw 'FLUJO_BRANCH must be a branch name or a version tag (for example main or v3.45.2).'
}
$isReleaseRef = $Branch -match '^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$'
if ($env:FLUJO_REVISION -and $env:FLUJO_REVISION -notmatch '^[a-fA-F0-9]{40}$') { throw 'FLUJO_REVISION must be a full Git commit ID.' }

# The graphical installer extracts this helper beside install.ps1. The documented
# `irm ... | iex` entry point has no script directory, so it loads the same helper
# from the selected repository branch.
$installerFunctionsPath = if ($PSScriptRoot) { Join-Path $PSScriptRoot 'installer-functions.ps1' } else { $null }
if ($installerFunctionsPath -and (Test-Path -LiteralPath $installerFunctionsPath)) {
    . $installerFunctionsPath
} else {
    $installerFunctionsUrl = "https://raw.githubusercontent.com/mario-andreschak/FLUJO/$Branch/scripts/installer-functions.ps1"
    Invoke-Expression ([string](Invoke-RestMethod -Uri $installerFunctionsUrl))
}

# On a fresh Windows the user's execution policy defaults to 'Restricted', which
# blocks running .ps1 files. The `irm ... | iex` one-liner is unaffected (iex
# evaluates a string), but `npm` is a PowerShell shim (npm.ps1) and fails with
# "running scripts is disabled on this system". Relax the policy for THIS PROCESS
# unconditionally so the install below always completes. This does not persist.
try {
    Set-ExecutionPolicy -ExecutionPolicy Bypass -Scope Process -Force -ErrorAction Stop
} catch {
    # Process scope cannot override a Group-Policy-locked machine; in that rare
    # case the persistent prompt below (and a reopened admin terminal) is needed.
}

function Write-Step([string]$Message) { Write-Host "`n==> $Message" -ForegroundColor Cyan }
function Write-Ok([string]$Message)   { Write-Host "    $Message" -ForegroundColor Green }
function Write-Warn2([string]$Message) { Write-Host "    $Message" -ForegroundColor Yellow }

function Read-InstallerGit {
    param([string[]]$Arguments)
    $output = & git -C $InstallDir @Arguments 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the existing Git checkout. No repository files were changed.' }
    return ($output -join "`n").Trim()
}

function Assert-InstallerRepository {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        throw 'Git is required to safely inspect an existing checkout. Install Git before updating.'
    }
    $packageName = ''
    try { $packageName = (Get-Content -LiteralPath (Join-Path $InstallDir 'package.json') -Raw | ConvertFrom-Json).name } catch { }
    $decision = Get-RepositoryUpdateDecision `
        -OriginUrl (Read-InstallerGit @('remote', 'get-url', 'origin')) `
        -WorkingTreeStatus (Read-InstallerGit @('status', '--porcelain', '--untracked-files=normal')) `
        -PackageName $packageName `
        -CurrentBranch (Read-InstallerGit @('branch', '--show-current')) -RequestedRef $Branch
    if (-not $decision.CanProceed) { throw $decision.Reason }
}

function Test-InstallerPartialClone {
    $version = (& git --version 2>$null) -join ' '
    if ($LASTEXITCODE -ne 0 -or $version -notmatch '(\d+)\.(\d+)') { return $false }
    $major = [int]$Matches[1]
    return ($major -gt 2) -or ($major -eq 2 -and [int]$Matches[2] -ge 25)
}

# A new install downloads only the files of the chosen version, not the whole
# history, and leaves out the website folder (githubpages/, mostly video and
# audio) except the OAuth metadata the app builds in. The Docker image leaves
# out the same files (.dockerignore). `git sparse-checkout disable` brings the
# website back. Older Git without partial clone downloads the full history.
function Install-InstallerRepository {
    $template = Join-Path ([IO.Path]::GetTempPath()) ('flujo-clone-template-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Force -Path (Join-Path $template 'info') | Out-Null
    try {
        $patterns = "/*`n!/githubpages/`n/githubpages/oauth/client-metadata.json`n"
        [IO.File]::WriteAllText((Join-Path $template 'info\sparse-checkout'), $patterns, (New-Object System.Text.UTF8Encoding $false))
        $arguments = @('clone')
        if (Test-InstallerPartialClone) { $arguments += '--filter=blob:none' }
        $arguments += @("--template=$template", '-c', 'core.sparseCheckout=true', '-c', 'core.sparseCheckoutCone=false', '-b', $Branch, $RepoUrl, $InstallDir)
        Invoke-InstallerCommand -Stage 'repository' -Command 'git' -Arguments $arguments -Environment $installerEnvironment
    } finally {
        Remove-Item -LiteralPath $template -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($env:FLUJO_REVISION -and -not $isReleaseRef -and (Read-InstallerGit @('rev-parse', 'HEAD')) -cne $env:FLUJO_REVISION.ToLowerInvariant()) {
        # The branch moved on after this installer was built: install the installer's own revision.
        Invoke-InstallerCommand -Stage 'repository' -Command 'git' -Arguments @('-C', $InstallDir, 'fetch', 'origin', $env:FLUJO_REVISION.ToLowerInvariant()) -Environment $installerEnvironment
        Invoke-InstallerCommand -Stage 'repository' -Command 'git' -Arguments @('-C', $InstallDir, 'checkout', '-B', $Branch, 'FETCH_HEAD') -Environment $installerEnvironment
    }
}

function Update-InstallerRepository {
    Assert-InstallerRepository
    # An installer built from a branch downloads exactly its own revision, so a
    # branch that moved on since the build does not change what gets installed.
    # A release tag is fetched by name: a tag that moved is refused below.
    $fetchTarget = if ($env:FLUJO_REVISION -and -not $isReleaseRef) { $env:FLUJO_REVISION.ToLowerInvariant() } else { $Branch }
    Invoke-InstallerCommand -Stage 'repository' -Command 'git' -Arguments @('-C', $InstallDir, 'fetch', 'origin', $fetchTarget) -Environment $installerEnvironment
    if ($env:FLUJO_REVISION -and (Read-InstallerGit @('rev-parse', 'FETCH_HEAD^{commit}')) -cne $env:FLUJO_REVISION.ToLowerInvariant()) {
        throw 'The downloaded source does not match the installer revision. No checkout update was applied.'
    }
    & git -C $InstallDir merge-base --is-ancestor HEAD FETCH_HEAD
    if ($LASTEXITCODE -ne 0) { throw 'The requested version would discard local commits or downgrade this checkout. Back up your work and choose a separate install directory.' }
    Assert-InstallerRepository
    if ($isReleaseRef) {
        Invoke-InstallerCommand -Stage 'repository' -Command 'git' -Arguments @('-C', $InstallDir, 'checkout', '--detach', 'FETCH_HEAD') -Environment $installerEnvironment
    } else {
        Invoke-InstallerCommand -Stage 'repository' -Command 'git' -Arguments @('-C', $InstallDir, 'merge', '--ff-only', 'FETCH_HEAD') -Environment $installerEnvironment
    }
}

function Stop-Installer {
    param(
        [Parameter(Mandatory)] [string]$Message,
        [int]$ExitCode = 1
    )

    if ($script:InstallerErrorPath) {
        $safeMessage = Protect-InstallerDiagnostic -Text $Message -SensitiveValues $script:InstallerSensitiveValues -MaximumLength 2400
        Set-Content -LiteralPath $script:InstallerErrorPath -Value $safeMessage -Encoding UTF8
    }
    Write-Host "`nERROR: $Message" -ForegroundColor Red
    if ($PSCommandPath) {
        exit $ExitCode
    }

    # `irm ... | iex` runs inside the caller's interactive session. Preserve the
    # native status for automation without closing that session.
    $global:LASTEXITCODE = $ExitCode
    throw $Message
}

$installerDiagnosticRoot = if ($env:FLUJO_INSTALL_LOG) {
    Split-Path -Parent $env:FLUJO_INSTALL_LOG
} elseif ($env:LOCALAPPDATA) {
    Join-Path $env:LOCALAPPDATA 'FLUJO-cli'
} else {
    Join-Path ([IO.Path]::GetTempPath()) 'FLUJO-cli'
}
if ([string]::IsNullOrWhiteSpace($installerDiagnosticRoot)) {
    $installerDiagnosticRoot = Join-Path ([IO.Path]::GetTempPath()) 'FLUJO-cli'
}
New-Item -ItemType Directory -Force -Path $installerDiagnosticRoot | Out-Null
$script:InstallerLogPath = if ($env:FLUJO_INSTALL_LOG) {
    $env:FLUJO_INSTALL_LOG
} else {
    Join-Path $installerDiagnosticRoot 'install.log'
}
$script:InstallerStagePath = if ($env:FLUJO_INSTALL_STAGE_FILE) {
    $env:FLUJO_INSTALL_STAGE_FILE
} else {
    Join-Path $installerDiagnosticRoot 'install-stage.txt'
}
$script:InstallerResultPath = Join-Path $installerDiagnosticRoot 'browser-install-result.json'
$script:InstallerErrorPath = Join-Path $installerDiagnosticRoot 'install-error.txt'
$script:InstallerSensitiveValues = @(
    $env:FLUJO_HTTP_PROXY,
    $env:FLUJO_HTTPS_PROXY,
    $env:HTTP_PROXY,
    $env:HTTPS_PROXY,
    $env:ALL_PROXY,
    $env:http_proxy,
    $env:https_proxy,
    $env:all_proxy,
    $env:FLUJO_EXTRA_CA_CERTS,
    $env:NODE_EXTRA_CA_CERTS,
    $env:npm_config_cafile
) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }
Set-Content -LiteralPath $script:InstallerLogPath -Value '' -Encoding UTF8
Set-Content -LiteralPath $script:InstallerErrorPath -Value '' -Encoding UTF8

# Include preflight/prerequisite exceptions in the same sanitized diagnostics as
# native-command failures. Otherwise setup only sees an unexplained stage name.
trap {
    if ($script:InstallerLogPath -and (Get-Command Protect-InstallerDiagnostic -ErrorAction SilentlyContinue)) {
        $safeError = Protect-InstallerDiagnostic -Text $_.Exception.Message -SensitiveValues $script:InstallerSensitiveValues
        Add-Content -LiteralPath $script:InstallerLogPath -Value $safeError -Encoding UTF8
        $safeLocation = Protect-InstallerDiagnostic -Text ([string]$_.ScriptStackTrace) -SensitiveValues $script:InstallerSensitiveValues
        Add-Content -LiteralPath $script:InstallerLogPath -Value $safeLocation -Encoding UTF8
        $failedStage = Get-Content -LiteralPath $script:InstallerStagePath -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($failedStage) { Write-InstallerStage -Name $failedStage -State failed -ExitCode 1 }
        Stop-Installer -Message $safeError
    }
    break
}

function Write-InstallerStage {
    param(
        [Parameter(Mandatory)] [string]$Name,
        [ValidateSet('started', 'completed', 'failed')] [string]$State = 'started',
        [int]$ExitCode = 0
    )

    Set-Content -LiteralPath $script:InstallerStagePath -Value $Name -Encoding ASCII
    $marker = "[FLUJO_INSTALL_STAGE] name=$Name state=$State exit=$ExitCode"
    Add-Content -LiteralPath $script:InstallerLogPath -Value $marker -Encoding UTF8
    if ($State -eq 'started') { Write-Step $Name } else { Write-Host "    $marker" }
}

function Stop-FlujoInstallProcesses {
    param([Parameter(Mandatory)] [string]$InstallDir)

    if (-not (Test-Path -LiteralPath $InstallDir)) { return }
    try {
        $own = @($PID)
        $parent = (Get-CimInstance Win32_Process -Filter "ProcessId = $PID" -ErrorAction Stop).ParentProcessId
        if ($parent) { $own += [int]$parent }
        $running = Select-FlujoInstallProcesses -InstallDir $InstallDir -ExcludeProcessIds $own `
            -Processes @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId, ExecutablePath, CommandLine)
    } catch {
        Write-Warn2 "Could not list running FLUJO processes: $($_.Exception.Message)"
        return
    }
    if ($running.Count -eq 0) { return }
    # A running FLUJO and the MCP servers it started hold files in node_modules
    # and .next open; Windows then refuses to replace them (issue #1283).
    Write-Step "Stopping $($running.Count) running FLUJO process(es) so their files can be updated"
    foreach ($process in $running) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    }
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline -and @($running | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }).Count -gt 0) {
        Start-Sleep -Milliseconds 250
    }
}

function Invoke-InstallerCommand {
    param(
        [Parameter(Mandatory)] [string]$Stage,
        [Parameter(Mandatory)] [string]$Command,
        [string[]]$Arguments = @(),
        [hashtable]$Environment = @{},
        # Extra attempts when the failure is a transient Windows file lock.
        [int]$LockRetries = 0
    )

    for ($attempt = 0; ; $attempt++) {
        $result = Invoke-InstallerCommandOnce -Stage $Stage -Command $Command -Arguments $Arguments -Environment $Environment
        if (-not $result.Failure -and $result.ExitCode -eq 0) { break }
        if ($attempt -ge $LockRetries -or -not $result.TransientLock) {
            Write-InstallerStage -Name $Stage -State failed -ExitCode $result.ExitCode
            $detail = if ($result.Failure) {
                Protect-InstallerDiagnostic -Text $result.Failure.Exception.Message -SensitiveValues $script:InstallerSensitiveValues
            } else {
                "exit code $($result.ExitCode)`n$($result.RecentOutput -join "`n")"
            }
            Stop-Installer -Message "Installer stage '$Stage' failed ($detail). Sanitized log: $script:InstallerLogPath" -ExitCode $result.ExitCode
        }
        Write-Warn2 "Stage '$Stage' hit a locked file; stopping FLUJO processes and retrying ($($attempt + 1)/$LockRetries)."
        Stop-FlujoInstallProcesses -InstallDir $InstallDir
        Start-Sleep -Seconds 3
    }
    Write-InstallerStage -Name $Stage -State completed -ExitCode 0
}

function Invoke-InstallerCommandOnce {
    param(
        [Parameter(Mandatory)] [string]$Stage,
        [Parameter(Mandatory)] [string]$Command,
        [string[]]$Arguments = @(),
        [hashtable]$Environment = @{}
    )

    Write-InstallerStage -Name $Stage
    $saved = @{}
    foreach ($name in $Environment.Keys) {
        $saved[$name] = [PSCustomObject]@{
            Exists = Test-Path -LiteralPath "Env:\$name"
            Value = [Environment]::GetEnvironmentVariable($name, 'Process')
        }
        Set-Item -LiteralPath "Env:\$name" -Value ([string]$Environment[$name])
    }
    $savedTls = [PSCustomObject]@{
        Exists = Test-Path -LiteralPath 'Env:\NODE_TLS_REJECT_UNAUTHORIZED'
        Value = $env:NODE_TLS_REJECT_UNAUTHORIZED
    }
    Remove-Item -LiteralPath 'Env:\NODE_TLS_REJECT_UNAUTHORIZED' -ErrorAction SilentlyContinue

    $exitCode = 1
    $failure = $null
    $recentOutput = New-Object 'System.Collections.Generic.Queue[string]'
    $commandResult = @{ ExitCode = $null; TransientLock = $false }
    try {
        # Resolve the native executable before relaxing stderr handling. This
        # also selects npm.cmd instead of the execution-policy-dependent npm.ps1.
        $application = Get-Command -Name $Command -CommandType Application -ErrorAction Stop | Select-Object -First 1
        & {
            # Windows PowerShell 5.1 turns redirected native stderr (including
            # Git's normal "Cloning into..." progress) into ErrorRecords.
            # Only this child scope accepts that stream; logging errors still
            # terminate, and the native exit code remains authoritative.
            $ErrorActionPreference = 'Continue'
            $PSNativeCommandUseErrorActionPreference = $false
            $global:LASTEXITCODE = $null
            & $application.Source @Arguments 2>&1
            $commandResult.ExitCode = $global:LASTEXITCODE
        } | ForEach-Object {
            $safeLine = Protect-InstallerDiagnostic -Text ([string]$_) -SensitiveValues $script:InstallerSensitiveValues
            Write-Host $safeLine
            Add-Content -LiteralPath $script:InstallerLogPath -Value $safeLine -Encoding UTF8 -ErrorAction Stop
            if (-not [string]::IsNullOrWhiteSpace($safeLine)) {
                $recentOutput.Enqueue($safeLine)
                if ($recentOutput.Count -gt 8) { $null = $recentOutput.Dequeue() }
                if (Test-InstallerTransientLockFailure -Output $safeLine) { $commandResult.TransientLock = $true }
            }
        }
        if ($null -eq $commandResult.ExitCode) { throw "Could not obtain the exit code from $Command." }
        $exitCode = [int]$commandResult.ExitCode
    } catch {
        $failure = $_
        $safeLine = Protect-InstallerDiagnostic -Text $_.Exception.Message -SensitiveValues $script:InstallerSensitiveValues
        Add-Content -LiteralPath $script:InstallerLogPath -Value $safeLine -Encoding UTF8
    } finally {
        foreach ($name in $Environment.Keys) {
            if ($saved[$name].Exists) {
                Set-Item -LiteralPath "Env:\$name" -Value $saved[$name].Value
            } else {
                Remove-Item -LiteralPath "Env:\$name" -ErrorAction SilentlyContinue
            }
        }
        if ($savedTls.Exists) {
            Set-Item -LiteralPath 'Env:\NODE_TLS_REJECT_UNAUTHORIZED' -Value $savedTls.Value
        }
    }

    return [PSCustomObject]@{
        ExitCode = $exitCode
        Failure = $failure
        RecentOutput = @($recentOutput)
        TransientLock = [bool]$commandResult.TransientLock
    }
}

function Test-NodeSystemCaSupport {
    try {
        return ((& node -p "process.allowedNodeEnvironmentFlags.has('--use-system-ca')" 2>$null) -eq 'true')
    } catch {
        return $false
    }
}

function Test-Command([string]$Name) {
    return Test-CommandAvailable -CommandName $Name
}

# Refresh the CURRENT session's environment from the Machine + User registry
# hives, so tools just installed by winget (git, node, uv, ...) are usable in
# this same session without reopening the terminal. winget writes the new PATH
# entries to the registry during install; this re-reads them.
function Update-SessionEnvironment {
    # Preserve PATH entries already added to the live process (e.g. by uv), so a
    # registry refresh does not drop them.
    $processPath = $env:Path

    # Apply Machine-level then User-level vars (User wins). PATH is handled
    # separately below because it must be MERGED, not overwritten.
    foreach ($level in 'Machine', 'User') {
        $vars = [Environment]::GetEnvironmentVariables($level)
        foreach ($name in $vars.Keys) {
            if ($name -ieq 'Path') { continue }
            try { Set-Item -LiteralPath "Env:\$name" -Value $vars[$name] -ErrorAction Stop } catch { }
        }
    }

    # Keep explicitly selected tools first; append newly installed registry paths.
    $machinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
    $userPath    = [Environment]::GetEnvironmentVariable('Path', 'User')
    $env:Path = Merge-InstallerPath -ProcessPath $processPath -MachinePath $machinePath -UserPath $userPath
}

# Install a package via winget only if the given command is missing.
function Install-Prereq {
    param(
        [string]$CommandName,
        [string]$WingetId,
        [string]$DisplayName
    )
    # Record whether the command was already on the system BEFORE we touch it, so
    # the uninstaller can default to removing only what FLUJO installed itself.
    $preexisting = Test-Command $CommandName
    if ($preexisting) {
        Write-Ok "$DisplayName already installed ($((Get-Command $CommandName).Source))"
    } else {
        Write-Step "Installing $DisplayName via winget ($WingetId)"
        # Use the same native exit-code and sanitized logging boundary as Git/npm.
        Invoke-InstallerCommand -Stage 'prerequisites' -Command 'winget' -Arguments @(
            'install', '--id', $WingetId, '-e', '--source', 'winget',
            '--accept-source-agreements', '--accept-package-agreements', '--silent', '--disable-interactivity'
        )
        Update-SessionEnvironment
        if (Test-Command $CommandName) {
            Write-Ok "$DisplayName installed."
        } else {
            Write-Warn2 "$DisplayName installed but '$CommandName' is not yet on PATH. You may need to reopen the terminal."
        }
    }
    return New-PrerequisiteRecord -CommandName $CommandName -WingetId $WingetId `
        -DisplayName $DisplayName -Preexisting $preexisting
}

# WinGet can lag behind security releases. A missing or outdated runtime must be
# bootstrapped from the same signed official release qualified by CI.
# This private runtime is removed with FLUJO-cli by the existing uninstaller.
function Get-ManagedNodeSpec {
    param([string]$Architecture = $(if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }))
    $arch = switch ($Architecture.ToUpperInvariant()) {
        'AMD64' { 'x64' }
        'ARM64' { 'arm64' }
        default { throw "FLUJO requires 64-bit Windows; unsupported architecture: $Architecture" }
    }
    $hashes = @{
        x64 = 'd2046d28c2c3dcd211ac5145c0bf30e2047ef9dfb306693c8c6e2eccd8b95fa5'
        arm64 = 'a0c807319fede24c4a0d8f84564c82a619bd313b16b10c007c383c2609e99171'
    }
    $folder = "node-v24.22.1-win-$arch"
    return [PSCustomObject]@{ Folder = $folder; Sha256 = $hashes[$arch]; Url = "https://nodejs.org/dist/v24.22.1/$folder.zip" }
}

function Install-ManagedNode {
    param([Parameter(Mandatory)] [string]$RuntimeRoot)
    $spec = Get-ManagedNodeSpec
    $destination = Join-Path $RuntimeRoot $spec.Folder
    if (Test-Path -LiteralPath $destination) { throw "Incomplete managed Node runtime exists at $destination. Move it aside and retry setup." }
    New-Item -ItemType Directory -Force -Path $RuntimeRoot | Out-Null
    $staging = Join-Path $RuntimeRoot ([Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $staging | Out-Null
    $archive = Join-Path $staging 'node.zip'
    try {
        Write-Step 'Downloading verified Node.js 24.22.1 (includes npm)'
        $download = @{ Uri = $spec.Url; OutFile = $archive; UseBasicParsing = $true }
        if ($installerEnvironment['HTTPS_PROXY']) { $download.Proxy = $installerEnvironment['HTTPS_PROXY'] }
        Invoke-WebRequest @download
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant() -cne $spec.Sha256) {
            throw 'Official Node.js archive checksum mismatch. No downloaded code was executed.'
        }
        Expand-Archive -LiteralPath $archive -DestinationPath $staging
        $extracted = Join-Path $staging $spec.Folder
        if (-not (Test-Path -LiteralPath (Join-Path $extracted 'node.exe')) -or -not (Test-Path -LiteralPath (Join-Path $extracted 'npm.cmd'))) {
            throw 'Official Node.js archive did not contain the expected runtime and npm.'
        }
        Move-Item -LiteralPath $extracted -Destination $destination
    } finally {
        # The random directory was created above beneath this task-owned root.
        if (Test-Path -LiteralPath $staging) { Remove-Item -LiteralPath $staging -Recurse -Force }
    }
    return $destination
}

function Initialize-InstallerNodeRuntime {
    param([Parameter(Mandatory)] [string]$RuntimeRoot)
    $script:ManagedNodeDirectory = ''
    $managedNodeCandidate = Join-Path $RuntimeRoot (Get-ManagedNodeSpec).Folder
    if (Test-Path -LiteralPath (Join-Path $managedNodeCandidate 'node.exe')) {
        $script:ManagedNodeDirectory = $managedNodeCandidate
        $env:Path = "$managedNodeCandidate;$env:Path"
    }
    Write-Step 'Validating Node.js version (requires 22.23.4+ within 22.x, or 24.22.1+ within 24.x)'
    $nodeResult = Test-FlujoNodeVersion
    switch ($nodeResult.Status) {
        'Supported' {
            Write-Ok "Node.js $($nodeResult.Version) meets the supported runtime requirement"
        }
        { $_ -in @('Missing', 'Outdated') } {
            if ($nodeResult.Status -eq 'Outdated') {
                Write-Step "Node.js $($nodeResult.Version) is outside FLUJO's supported range. Installing a private runtime; the existing Node installation will remain unchanged."
            }
            $script:ManagedNodeDirectory = Install-ManagedNode -RuntimeRoot $RuntimeRoot
            $env:Path = "$script:ManagedNodeDirectory;$env:Path"
        }
        'Malformed' {
            throw "Node.js version probe returned malformed output: $($nodeResult.Message). The 'node' command exists but produced unexpected output. Uninstall or fix the existing Node installation and re-run."
        }
        'ProbeFailed' {
            throw "Node.js version probe failed: $($nodeResult.Message). The 'node' command exists but failed to execute. Uninstall or fix the existing Node installation and re-run."
        }
        default { throw "Unknown Node.js validation status: $($nodeResult.Status)" }
    }
}

# Install the Claude Code CLI (provides the `claude` command) via npm. This is
# only needed for the "Claude Subscription" model provider, which drives a Claude
# Pro/Max subscription through the Claude Agent SDK and authenticates with the
# OAuth token from `claude setup-token`. npm is available because Node.js was
# installed above. Returns a record folded into the uninstall manifest.
function Install-ClaudeCli {
    param([hashtable]$Environment = @{})

    $preexisting = Test-Command 'claude'
    if ($preexisting) {
        Write-Ok "Claude CLI already installed ($((Get-Command claude).Source))"
    } else {
        Write-Step "Installing Claude Code CLI via npm (@anthropic-ai/claude-code)"
        Write-Warn2 "(Only needed for the 'Claude Subscription' model provider; safe to skip otherwise.)"
        $saved = @{}
        foreach ($name in $Environment.Keys) {
            $saved[$name] = [PSCustomObject]@{
                Exists = Test-Path -LiteralPath "Env:\$name"
                Value = [Environment]::GetEnvironmentVariable($name, 'Process')
            }
            Set-Item -LiteralPath "Env:\$name" -Value ([string]$Environment[$name])
        }
        $savedTls = [PSCustomObject]@{
            Exists = Test-Path -LiteralPath 'Env:\NODE_TLS_REJECT_UNAUTHORIZED'
            Value = $env:NODE_TLS_REJECT_UNAUTHORIZED
        }
        Remove-Item -LiteralPath 'Env:\NODE_TLS_REJECT_UNAUTHORIZED' -ErrorAction SilentlyContinue
        try {
            npm install -g '@anthropic-ai/claude-code' | Out-Host
            Update-SessionEnvironment
            if (Test-Command 'claude') {
                Write-Ok "Claude CLI installed. Authenticate your subscription later with: claude setup-token"
            } else {
                Write-Warn2 "Claude CLI installed but 'claude' is not yet on PATH. Reopen the terminal."
            }
        } catch {
            $safeError = Protect-InstallerDiagnostic -Text $_.Exception.Message -SensitiveValues $script:InstallerSensitiveValues
            Write-Warn2 "Could not install the Claude CLI: $safeError"
            Write-Warn2 "Install it later (only for Claude Subscription) with: npm install -g @anthropic-ai/claude-code"
        } finally {
            foreach ($name in $Environment.Keys) {
                if ($saved[$name].Exists) {
                    Set-Item -LiteralPath "Env:\$name" -Value $saved[$name].Value
                } else {
                    Remove-Item -LiteralPath "Env:\$name" -ErrorAction SilentlyContinue
                }
            }
            if ($savedTls.Exists) {
                Set-Item -LiteralPath 'Env:\NODE_TLS_REJECT_UNAUTHORIZED' -Value $savedTls.Value
            } else {
                Remove-Item -LiteralPath 'Env:\NODE_TLS_REJECT_UNAUTHORIZED' -ErrorAction SilentlyContinue
            }
        }
    }
    return [PSCustomObject]@{
        Installed   = [bool](Test-Command 'claude')
        Preexisting = $preexisting
        NpmPackage  = '@anthropic-ai/claude-code'
    }
}

# Create a global 'flujo' command so FLUJO can be started from any folder by
# typing `flujo`. Writes a tiny launcher to a bin dir on the user's PATH, with
# the chosen install location baked in.
function Register-FlujoCommand {
    param([string]$AppDir)

    $binDir = Join-Path $env:LOCALAPPDATA 'FLUJO-cli'
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null

    $launcher = Join-Path $binDir 'flujo.cmd'
    $cmd = Get-LauncherContent -AppDir $AppDir -NodeDirectory $script:ManagedNodeDirectory
    # OEM encoding matches the codepage cmd.exe reads .cmd files in (handles
    # non-ASCII characters in the install path correctly).
    Set-Content -LiteralPath $launcher -Value $cmd -Encoding Oem

    # Persist the bin dir to the User PATH if it isn't already there.
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $binDir) {
        $newUserPath = (@($userPath, $binDir) | Where-Object { $_ }) -join ';'
        [Environment]::SetEnvironmentVariable('Path', $newUserPath, 'User')
        Write-Ok "'flujo' command installed (added $binDir to your user PATH)."
    } else {
        Write-Ok "'flujo' command updated."
    }

    # Make 'flujo' resolvable in the current session too.
    Update-SessionEnvironment

    return $launcher
}

# Create a Desktop shortcut that launches FLUJO via the 'flujo' launcher.
function Add-DesktopShortcut {
    param([string]$Launcher, [string]$AppDir)
    try {
        $desktop = [Environment]::GetFolderPath('Desktop')
        $lnkPath = Join-Path $desktop 'FLUJO.lnk'
        $wsh = New-Object -ComObject WScript.Shell
        $sc = $wsh.CreateShortcut($lnkPath)
        $sc.TargetPath = $Launcher
        $sc.WorkingDirectory = $AppDir
        $sc.Description = 'Start FLUJO'
        $icon = Join-Path $AppDir 'public\favicon.ico'
        if (Test-Path -LiteralPath $icon) { $sc.IconLocation = $icon }
        $sc.Save()
        Write-Ok "Desktop shortcut created: $lnkPath"
    } catch {
        Write-Warn2 "Could not create desktop shortcut: $($_.Exception.Message)"
    }
}

# Record what this install did, so scripts\uninstall.ps1 can cleanly reverse it.
# Stored in the FLUJO-cli bin dir (NOT inside $AppDir, which the uninstaller
# deletes) so it survives folder reinstalls and is readable after the app is gone.
function Write-InstallManifest {
    param(
        [string]$AppDir,
        [object[]]$Prereqs,
        [bool]$DesktopShortcut,
        [bool]$ExecutionPolicyChanged,
        [object]$ClaudeCli
    )
    try {
        $binDir = Join-Path $env:LOCALAPPDATA 'FLUJO-cli'
        New-Item -ItemType Directory -Force -Path $binDir | Out-Null

        $manifest = ConvertTo-InstallManifest -AppDir $AppDir -BinDir $binDir `
            -Branch $Branch -RepoUrl $RepoUrl -Revision $installedRevision -Prerequisites $Prereqs `
            -DesktopShortcut $DesktopShortcut -ExecutionPolicyChanged $ExecutionPolicyChanged `
            -ClaudeCli $ClaudeCli

        $manifestPath = Join-Path $binDir 'install-manifest.json'
        Set-Content -LiteralPath $manifestPath -Value ($manifest | ConvertTo-Json -Depth 5) -Encoding UTF8
        Write-Ok "Uninstall manifest written: $manifestPath"
    } catch {
        # Non-fatal: the install is fine without it; the uninstaller falls back to
        # detect-and-ask (defaulting to keep) when no manifest is present.
        Write-Warn2 "Could not write uninstall manifest: $($_.Exception.Message)"
    }
}

# Ensure the user can run .ps1 shims (npm, npx, ...) in normal terminals from
# now on - not just inside this installer's process. FLUJO builds and runs MCP
# servers (npm/npx/uv/python) on demand later, and developers will run npm by
# hand, so a persistent policy is worthwhile. We use the Microsoft-recommended
# 'RemoteSigned' (local scripts run; downloaded scripts must be signed) at
# 'CurrentUser' scope, which needs no admin. Skipped if scripts are already
# allowed; persistent change is asked for first (or driven by FLUJO_SET_POLICY).
# Determine the execution policy that NEW terminals will actually get, i.e. the
# effective policy IGNORING this installer's transient Process-scope Bypass.
# Precedence (highest first) is MachinePolicy > UserPolicy > CurrentUser >
# LocalMachine; the first scope that isn't 'Undefined' wins. (We skip Process on
# purpose - it does not persist to future terminals.) If all are Undefined,
# Windows falls back to 'Restricted'.
function Get-FutureExecutionPolicy {
    foreach ($scope in 'MachinePolicy', 'UserPolicy', 'CurrentUser', 'LocalMachine') {
        $p = Get-ExecutionPolicy -Scope $scope
        if ($p -ne 'Undefined') { return $p }
    }
    return 'Restricted'
}

function Set-PersistentExecutionPolicy {
    # Declining a persistent change needs no policy-module access. The wizard
    # already starts this one process with Bypass, and native npm.cmd is used.
    if ($env:FLUJO_SET_POLICY -in @('0', 'false', 'no')) { return $false }
    # Check the policy future terminals will inherit, NOT just the CurrentUser
    # scope: a machine can already allow scripts via LocalMachine (or a GPO) with
    # CurrentUser left Undefined, in which case there is nothing to do.
    $current = Get-FutureExecutionPolicy
    if ($current -in @('RemoteSigned', 'Unrestricted', 'Bypass')) {
        Write-Ok "Execution policy already allows scripts in new terminals (effective = $current)."
        return $false
    }

    $consent = $false
    if ($env:FLUJO_SET_POLICY -in @('1', 'true', 'yes')) {
        $consent = $true
    } elseif ($env:FLUJO_SET_POLICY -in @('0', 'false', 'no')) {
        $consent = $false
    } else {
        Write-Warn2 "Windows blocks running PowerShell scripts (npm/npx are .ps1 shims) by default."
        Write-Warn2 "FLUJO needs to run npm/npx for this install and when building MCP servers later."
        $ans = Read-Host "Set execution policy to RemoteSigned for your user account? (recommended) (Y/n)"
        $consent = -not ($ans -match '^\s*(n|no)\s*$')
    }

    if ($consent) {
        try {
            Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser -Force -ErrorAction Stop
            Write-Ok "Execution policy set to RemoteSigned (CurrentUser). Revert anytime with:"
            Write-Ok "    Set-ExecutionPolicy -ExecutionPolicy Restricted -Scope CurrentUser"
            return $true
        } catch {
            # Most commonly a System.Security.SecurityException ("Security error.")
            # when security software or a locked-down HKCU ACL blocks writing the
            # ShellIds key. The install is unaffected (Process scope is bypassed),
            # and a one-off admin command can set it machine-wide if ever needed.
            Write-Warn2 "Could not set execution policy: $($_.Exception.Message)"
            Write-Warn2 "This install will still proceed (policy is bypassed for this session)."
            Write-Warn2 "If npm/npx fail in new terminals later, run this once in an admin PowerShell:"
            Write-Warn2 "    Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope LocalMachine"
            return $false
        }
    } else {
        Write-Warn2 "Skipped. This install proceeds (session-only bypass), but npm/npx may fail"
        Write-Warn2 "in new terminals later until you run:"
        Write-Warn2 "    Set-ExecutionPolicy -ExecutionPolicy RemoteSigned -Scope CurrentUser"
        return $false
    }
}

Write-Host "FLUJO Installer" -ForegroundColor Magenta
Write-Host "===============" -ForegroundColor Magenta

# winget is required to bootstrap the prerequisites.
Write-InstallerStage -Name 'bootstrap'
if (-not (Test-WingetAvailable)) {
    throw "winget (App Installer) was not found. Install 'App Installer' from the Microsoft Store, then re-run this script."
}
Write-InstallerStage -Name 'bootstrap' -State completed -ExitCode 0

# ---------------------------------------------------------------------------
# 1. Gather all the user's choices up front, then run the install in one go.
#    Order: install path -> desktop shortcut -> start after -> security policy.
#    (Script execution already works this session via the Process-scope bypass
#    set at the top; the persistent policy question comes last, just before the
#    work begins.)
# ---------------------------------------------------------------------------
$defaultDir = Get-DefaultInstallDirectory -LocalAppData $env:LOCALAPPDATA -HomeDirectory $HOME

if ([string]::IsNullOrWhiteSpace($InstallDir)) {
    $answer = Read-Host "Where should FLUJO be installed? (press Enter for: $defaultDir)"
    $InstallDir = if ([string]::IsNullOrWhiteSpace($answer)) { $defaultDir } else { $answer.Trim() }
}
# Expand any environment variables the user may have typed (e.g. %USERPROFILE%).
$InstallDir = Resolve-InstallDirectory -RequestedPath $InstallDir -DefaultPath $defaultDir
$targetPathExists = Test-Path -LiteralPath $InstallDir
$targetGitExists = Test-Path -LiteralPath (Join-Path $InstallDir '.git')
if ($targetGitExists) { Assert-InstallerRepository }
$targetDirectoryEmpty = $targetPathExists -and `
    -not [bool](Get-ChildItem -LiteralPath $InstallDir -Force | Select-Object -First 1)
$installIntent = Get-InstallIntent -InstallDirectory $InstallDir `
    -PathExists $targetPathExists -GitDirectoryExists $targetGitExists `
    -DirectoryIsEmpty $targetDirectoryEmpty -RepositoryVerified $targetGitExists
if (-not $installIntent.CanProceed) {
    throw "Cannot install into '$InstallDir': $($installIntent.Reason). Choose a new folder or an existing FLUJO Git checkout."
}
Write-Ok "Installing into: $InstallDir ($($installIntent.Action.ToLowerInvariant()))"
if ($isReleaseRef) { Write-Ok "Stable release channel: $Branch (pinned release tag)" }
else { Write-Warn2 "Development channel: $Branch (moving source; may contain unreleased changes). Use a versioned setup.exe for a stable release." }

Write-InstallerStage -Name 'preflight'
try {
    $installerEnvironment = Get-FlujoInstallerEnvironment -SupportsSystemCa $false
} catch {
    $safeError = Protect-InstallerDiagnostic -Text $_.Exception.Message -SensitiveValues $script:InstallerSensitiveValues
    Add-Content -LiteralPath $script:InstallerLogPath -Value $safeError -Encoding UTF8
    Write-InstallerStage -Name 'preflight' -State failed -ExitCode 1
    throw $safeError
}
if (-not [string]::IsNullOrWhiteSpace($env:NODE_TLS_REJECT_UNAUTHORIZED)) {
    Write-Warn2 'Security warning: NODE_TLS_REJECT_UNAUTHORIZED is set. The installer will ignore it; configure a trusted CA instead of disabling TLS verification.'
}
$proxyConfigured = $installerEnvironment.ContainsKey('HTTP_PROXY') -or $installerEnvironment.ContainsKey('HTTPS_PROXY')
$customCaConfigured = $installerEnvironment.ContainsKey('NODE_EXTRA_CA_CERTS')
Write-Ok "Corporate network preflight: proxy configured=$proxyConfigured; custom CA validated=$customCaConfigured"
Write-Ok "Sanitized installer log: $script:InstallerLogPath"
Write-InstallerStage -Name 'preflight' -State completed -ExitCode 0

# Decide whether to create a Desktop shortcut (defaults to yes).
if ($env:FLUJO_SHORTCUT -in @('1', 'true', 'yes')) {
    $makeShortcut = $true
} elseif ($env:FLUJO_SHORTCUT -in @('0', 'false', 'no')) {
    $makeShortcut = $false
} else {
    $scAnswer = Read-Host "Create a desktop shortcut for FLUJO? (Y/n)"
    $makeShortcut = -not ($scAnswer -match '^\s*(n|no)\s*$')
}

# Decide whether to start FLUJO afterwards.
$startAfter = $Start.IsPresent
if (-not $startAfter) {
    if ($env:FLUJO_START -in @('1', 'true', 'yes')) {
        $startAfter = $true
    } elseif ($env:FLUJO_START -in @('0', 'false', 'no')) {
        $startAfter = $false
    } else {
        $startAnswer = Read-Host "Start FLUJO after building? (Y/n)"
        $startAfter = -not ($startAnswer -match '^\s*(n|no)\s*$')
    }
}

# Decide whether to install Ollama (optional local-model runtime). It is a large
# download, so it defaults to NO (unlike the prompts above). Set FLUJO_OLLAMA=1 to
# opt in non-interactively.
if ($env:FLUJO_OLLAMA -in @('1', 'true', 'yes')) {
    $installOllama = $true
} elseif ($env:FLUJO_OLLAMA -in @('0', 'false', 'no')) {
    $installOllama = $false
} else {
    $ollamaAnswer = Read-Host "Install Ollama for local models? (large download, optional) (y/N)"
    $installOllama = ($ollamaAnswer -match '^\s*(y|yes)\s*$')
}

# ---------------------------------------------------------------------------
# 1. Validate Node.js version BEFORE any side effects (execution policy, etc.)
# ---------------------------------------------------------------------------
Write-InstallerStage -Name 'prerequisites'
# A second setup launched by the same desktop/parent inherits its old PATH even
# though the first setup installed tools. Refresh before deciding what is missing.
Update-SessionEnvironment
$managedNodeRoot = Join-Path $env:LOCALAPPDATA 'FLUJO-cli\runtime'
Initialize-InstallerNodeRuntime -RuntimeRoot $managedNodeRoot

# Verify the active command after selecting a private runtime, before asking
# about policy or running any prerequisite installer. A stale PATH must fail
# here even when private runtime acquisition itself reported success.
Write-Step "Validating Node.js version selected for FLUJO"
$nodeResult = Test-FlujoNodeVersion
if ($nodeResult.Status -eq 'Outdated') {
    throw "The installer will not switch to an unsupported Node.js runtime ($($nodeResult.Version)). $($nodeResult.Message)"
}
if ($nodeResult.Status -ne 'Supported') {
    throw "Selected Node.js runtime validation failed: $($nodeResult.Message)"
}
Write-Ok "Node.js $($nodeResult.Version) is ready for FLUJO prerequisites"

# Last question: persist the script-execution policy for future terminals / on-
# demand MCP server builds (with the user's consent). Skipped automatically if
# scripts are already allowed. After this, the install runs without interruption.
$policyChanged = Set-PersistentExecutionPolicy

# ---------------------------------------------------------------------------
# 2. Install prerequisites via winget.
# ---------------------------------------------------------------------------
# npm ships with Node.js, so there is no separate winget package for it.
# Each Install-Prereq returns a record (incl. whether it was already present)
# that is folded into the uninstall manifest below.
$prereqResults = @(
    Install-Prereq -CommandName 'git'    -WingetId 'Git.Git'            -DisplayName 'Git'
    if (-not $script:ManagedNodeDirectory) {
        Install-Prereq -CommandName 'node' -WingetId 'OpenJS.NodeJS.LTS' -DisplayName 'Node.js (includes npm)'
    }
    Install-Prereq -CommandName 'python' -WingetId 'Python.Python.3.12' -DisplayName 'Python 3.12'
    Install-Prereq -CommandName 'uv'     -WingetId 'astral-sh.uv'       -DisplayName 'uv'
    Install-Prereq -CommandName 'rg'     -WingetId 'BurntSushi.ripgrep.MSVC' -DisplayName 'ripgrep'
)

# Re-validate Node.js after prerequisite installation
Write-Step "Re-validating Node.js version after prerequisite installation"
$nodeResult = Test-FlujoNodeVersion
if ($nodeResult.Status -ne 'Supported') {
    throw "Node.js validation failed after installation: $($nodeResult.Message). The installed Node.js ($($nodeResult.Version)) does not meet the minimum requirement (22.23.4+ within 22.x, or 24.22.1+ within 24.x). This may indicate a stale PATH; try reopening your terminal and re-running the installer."
}
Write-Ok "Node.js $($nodeResult.Version) validated successfully (22.23.4+ within 22.x, or 24.22.1+ within 24.x)"

Update-SessionEnvironment

# Claude Code CLI (npm global) — needed only by the optional "Claude Subscription"
# model provider. Installed after Node/npm are present.
$claudeCliResult = Install-ClaudeCli -Environment $installerEnvironment

# Ollama (optional) — the local-model runtime. Installed only when the user opted
# in above. Uses the same winget + manifest path as the core prerequisites (its
# Windows package registers a background service that runs `ollama serve`), so the
# uninstaller can offer to remove it just like Git/Node/uv. Appending its result
# to $prereqResults is what folds it into the manifest's prerequisites array.
if ($installOllama) {
    $prereqResults += Install-Prereq -CommandName 'ollama' -WingetId 'Ollama.Ollama' -DisplayName 'Ollama'
    Update-SessionEnvironment
}
Write-InstallerStage -Name 'prerequisites' -State completed -ExitCode 0

$supportsSystemCa = Test-NodeSystemCaSupport
$installerEnvironment = Get-FlujoInstallerEnvironment -SupportsSystemCa $supportsSystemCa
$npmVersion = (& npm --version 2>$null)
Write-Ok "Network clients: Node.js $($nodeResult.Version); npm $npmVersion; Node system CA support=$supportsSystemCa"

# ---------------------------------------------------------------------------
# 3. Clone or update the repository.
# ---------------------------------------------------------------------------
if (Test-Path (Join-Path $InstallDir '.git')) {
    Update-InstallerRepository
} else {
    $parent = Split-Path -Parent $InstallDir
    if ($parent -and -not (Test-Path $parent)) {
        New-Item -ItemType Directory -Force -Path $parent | Out-Null
    }
    Install-InstallerRepository
}
$installedRevision = Read-InstallerGit @('rev-parse', 'HEAD')
if ($env:FLUJO_REVISION -and $installedRevision -cne $env:FLUJO_REVISION.ToLowerInvariant()) { throw 'The cloned source does not match the installer revision. Installation stopped before building or registration.' }
Write-Ok "Installed source: $Branch at $installedRevision"

# ---------------------------------------------------------------------------
# 4. Install dependencies and build.
# ---------------------------------------------------------------------------
Push-Location $InstallDir
try {
    # Keep every dependency lifecycle enabled, but defer only the browser
    # workspace's managed download so it can be diagnosed and retried separately.
    $dependencyEnvironment = $installerEnvironment.Clone()
    $dependencyEnvironment['FLUJO_SKIP_PATCHRIGHT_DOWNLOAD'] = '1'
    # An update over a running FLUJO used to fail here on files it held open
    # (issue #1283). Stop it first, and retry a transient lock twice.
    Stop-FlujoInstallProcesses -InstallDir $InstallDir
    Invoke-InstallerCommand -Stage 'npm-dependencies' -Command 'npm' -Arguments @('ci', '--include=dev') -Environment $dependencyEnvironment -LockRetries 2

    $browserEnvironment = $installerEnvironment.Clone()
    $browserEnvironment['FLUJO_SKIP_PATCHRIGHT_DOWNLOAD'] = '0'
    $browserEnvironment['FLUJO_INSTALL_RESULT_FILE'] = $script:InstallerResultPath
    Invoke-InstallerCommand -Stage 'patchright-chromium' -Command 'node' -Arguments @('mcp-servers/browser/scripts/install-browser.mjs') -Environment $browserEnvironment

    Invoke-InstallerCommand -Stage 'build' -Command 'npm' -Arguments @('run', 'build') -Environment $installerEnvironment -LockRetries 1
    Invoke-InstallerCommand -Stage 'validation' -Command 'npm' -Arguments @('run', 'validate:mcp-release') -Environment $installerEnvironment
    Write-Ok "Build complete."

    Write-InstallerStage -Name 'registration'
    # Register the global 'flujo' command (works from any folder).
    $flujoLauncher = Register-FlujoCommand -AppDir $InstallDir
    if ($makeShortcut) {
        Add-DesktopShortcut -Launcher $flujoLauncher -AppDir $InstallDir
    }

    # Record everything we did, so scripts\uninstall.ps1 can reverse it precisely.
    Write-InstallManifest -AppDir $InstallDir -Prereqs $prereqResults `
        -DesktopShortcut $makeShortcut -ExecutionPolicyChanged $policyChanged `
        -ClaudeCli $claudeCliResult
    Write-InstallerStage -Name 'registration' -State completed -ExitCode 0

    if ($startAfter) {
        Write-Step "Starting FLUJO (npm start) - open http://localhost:4200"
        Start-Process 'http://localhost:4200'
        npm start
    } else {
        Write-Host "`nDone! Start FLUJO from any folder by typing:" -ForegroundColor Green
        Write-Host "    flujo" -ForegroundColor Green
        Write-Host "(in a new terminal). Then open http://localhost:4200" -ForegroundColor Green
    }
}
finally {
    Pop-Location
}
