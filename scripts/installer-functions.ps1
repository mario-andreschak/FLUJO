<#
.SYNOPSIS
    Side-effect-free decision helpers shared by the Windows installer and uninstaller.

.DESCRIPTION
    This file is safe to dot-source from Pester. Functions here calculate plans,
    launcher content, and manifest payloads. They do not prompt, install packages,
    change policy or PATH, write files, invoke Git/npm, or delete directories.
#>

function Test-CommandAvailable {
    param(
        [Parameter(Mandatory)] [string]$CommandName,
        [scriptblock]$CommandResolver = { param($Name) Get-Command $Name -ErrorAction SilentlyContinue }
    )

    return [bool](& $CommandResolver $CommandName)
}

function Test-WingetAvailable {
    param(
        [scriptblock]$CommandResolver = { param($Name) Get-Command $Name -ErrorAction SilentlyContinue }
    )

    return Test-CommandAvailable -CommandName 'winget' -CommandResolver $CommandResolver
}

function Merge-InstallerPath {
    param(
        [AllowEmptyString()] [string]$ProcessPath,
        [AllowEmptyString()] [string]$MachinePath,
        [AllowEmptyString()] [string]$UserPath
    )
    $separator = [System.IO.Path]::PathSeparator
    $seen = @{}
    $entries = foreach ($entry in (@($ProcessPath, $MachinePath, $UserPath) -join $separator).Split($separator)) {
        $path = $entry.Trim()
        if ($path -and -not $seen.ContainsKey($path)) {
            $seen[$path] = $true
            $path
        }
    }
    return $entries -join $separator
}

function Get-DefaultInstallDirectory {
    param(
        [AllowEmptyString()] [string]$LocalAppData,
        [Parameter(Mandatory)] [string]$HomeDirectory
    )

    $root = if ([string]::IsNullOrWhiteSpace($LocalAppData)) { $HomeDirectory } else { $LocalAppData }
    return Join-Path $root 'FLUJO'
}

function Resolve-InstallDirectory {
    param(
        [AllowEmptyString()] [string]$RequestedPath,
        [Parameter(Mandatory)] [string]$DefaultPath
    )

    $selected = if ([string]::IsNullOrWhiteSpace($RequestedPath)) { $DefaultPath } else { $RequestedPath.Trim() }
    return [Environment]::ExpandEnvironmentVariables($selected)
}

# The install folder holds the program in app\ (an npm project whose only
# dependency is flujo-ai) and is FLUJO's data folder itself, as it always was.
function Get-FlujoPackageDirectory {
    param([Parameter(Mandatory)] [string]$InstallDirectory)
    return Join-Path $InstallDirectory 'app\node_modules\flujo-ai'
}

# flujo-ai ships @flujo-ai/avatar-sdk as a file: dependency, so npm links
# app\node_modules\@flujo-ai\avatar-sdk to a folder inside flujo-ai. npm cannot
# install over that link again ("Cannot destructure property 'package' of
# 'node.target'"), so setup removes such links first and npm makes them anew.
# Only the links go; their targets and every real package folder stay.
function Remove-NpmFolderLinks {
    param([Parameter(Mandatory)] [string]$NodeModules)

    if (-not (Test-Path -LiteralPath $NodeModules -PathType Container)) { return @() }
    $removed = @()
    $entries = @(Get-ChildItem -LiteralPath $NodeModules -Force -Directory -ErrorAction SilentlyContinue)
    $scoped = @($entries | Where-Object { $_.Name.StartsWith('@') -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) })
    foreach ($scope in $scoped) {
        $entries += @(Get-ChildItem -LiteralPath $scope.FullName -Force -Directory -ErrorAction SilentlyContinue)
    }
    foreach ($entry in $entries) {
        if (-not ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
        [IO.Directory]::Delete($entry.FullName, $false)
        $removed += $entry.FullName
    }
    return $removed
}

function Get-InstalledFlujoPackage {
    param([Parameter(Mandatory)] [string]$InstallDirectory)

    $directory = Get-FlujoPackageDirectory -InstallDirectory $InstallDirectory
    try {
        $package = Get-Content -LiteralPath (Join-Path $directory 'package.json') -Raw -ErrorAction Stop | ConvertFrom-Json
    } catch {
        return $null
    }
    if ($package.name -cne 'flujo-ai' -or [string]::IsNullOrWhiteSpace([string]$package.version)) { return $null }
    return [PSCustomObject]@{ Version = [string]$package.version; Directory = $directory }
}

# A versioned setup.exe installs its own release; the one-line script installs
# the newest one. FLUJO_BRANCH from older instructions still selects a release
# tag such as v3.49.8; branches are built from source instead.
function Get-FlujoPackageRequest {
    param(
        [AllowEmptyString()] [string]$Version,
        [AllowEmptyString()] [string]$Branch
    )

    $requested = if (-not [string]::IsNullOrWhiteSpace($Version)) {
        $Version.Trim() -replace '^v', ''
    } elseif ($Branch -match '^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$') {
        $Matches[1]
    } elseif ([string]::IsNullOrWhiteSpace($Branch) -or $Branch -ceq 'main') {
        'latest'
    } else {
        throw "FLUJO_BRANCH '$Branch' is not a release. This installer sets up released versions of FLUJO; to run a branch, build it from source (docs/start-here/source.md)."
    }
    if ($requested -cne 'latest' -and $requested -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') {
        throw 'FLUJO_VERSION must be latest or an exact version such as 3.49.8.'
    }
    return [PSCustomObject]@{ Version = $requested; Spec = "flujo-ai@$requested"; Pinned = ($requested -cne 'latest') }
}

# FLUJO_PACKAGE_DIR names a release candidate folder (manifest.json plus the
# .tgz files of flujo-ai and its tool server packages), as `npm run release`
# and the checks build it. The installer then installs exactly those files.
function Get-FlujoPackageFiles {
    param([Parameter(Mandatory)] [string]$Directory)

    if (-not [IO.Path]::IsPathRooted($Directory)) { throw 'FLUJO_PACKAGE_DIR must be an absolute folder path.' }
    try {
        $manifest = Get-Content -LiteralPath (Join-Path $Directory 'manifest.json') -Raw -ErrorAction Stop | ConvertFrom-Json
    } catch {
        throw "FLUJO_PACKAGE_DIR has no readable manifest.json: $($_.Exception.Message)"
    }
    $packages = @($manifest.packages)
    if (-not ($packages | Where-Object { $_.name -ceq 'flujo-ai' })) { throw 'FLUJO_PACKAGE_DIR has no flujo-ai package in its manifest.json.' }
    $files = @(foreach ($item in $packages) {
        $name = [string]$item.filename
        if ($name -notmatch '^[A-Za-z0-9._-]+\.tgz$') { throw 'The manifest.json in FLUJO_PACKAGE_DIR names an unexpected file.' }
        $file = Join-Path $Directory $name
        if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw "FLUJO_PACKAGE_DIR is missing $name." }
        $file
    })
    if ([string]$manifest.version -notmatch '^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$') { throw 'The manifest.json in FLUJO_PACKAGE_DIR has no exact version.' }
    return [PSCustomObject]@{ Version = [string]$manifest.version; Files = $files }
}

# Negative when First is older than Second. A pre-release sorts before its release.
function Compare-FlujoVersion {
    param([Parameter(Mandatory)] [string]$First, [Parameter(Mandatory)] [string]$Second)

    $parse = {
        param($Text)
        if ($Text -notmatch '^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$') { throw "Not a FLUJO version: $Text" }
        [PSCustomObject]@{ Core = [version]::new([int]$Matches[1], [int]$Matches[2], [int]$Matches[3]); Pre = [string]$Matches[4] }
    }
    $a = & $parse $First
    $b = & $parse $Second
    $core = $a.Core.CompareTo($b.Core)
    if ($core -ne 0) { return [Math]::Sign($core) }
    if ($a.Pre -ceq $b.Pre) { return 0 }
    if (-not $a.Pre) { return 1 }
    if (-not $b.Pre) { return -1 }
    return [Math]::Sign([string]::CompareOrdinal($a.Pre, $b.Pre))
}

# Read the origin of an existing checkout from .git\config, so the decision
# needs no Git program: on a rerun Git may not be on PATH yet.
function Get-GitOriginUrl {
    param([AllowEmptyString()] [string]$ConfigText)

    $inOrigin = $false
    foreach ($line in ($ConfigText -split "`r?`n")) {
        $trimmed = $line.Trim()
        if ($trimmed -match '^\[') {
            $inOrigin = $trimmed -match '^\[remote\s+"origin"\]$'
            continue
        }
        if ($inOrigin -and $trimmed -match '^url\s*=\s*(.+)$') { return $Matches[1].Trim() }
    }
    return ''
}

# Earlier setups (before #1777) left a FLUJO source checkout. Only the official
# repository is taken over; its data stays where it is.
function Test-FlujoSourceCheckout {
    param(
        [AllowEmptyString()] [string]$OriginUrl,
        [AllowEmptyString()] [string]$PackageName
    )
    return ($OriginUrl -match '^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)mario-andreschak/flujo(?:\.git)?/?$') -and ($PackageName -ceq 'flujo-ai')
}

function Get-InstallIntent {
    param(
        [Parameter(Mandatory)] [string]$InstallDirectory,
        [Parameter(Mandatory)] [bool]$PathExists,
        [bool]$DirectoryIsEmpty = $false,
        [bool]$PackageInstalled = $false,
        [bool]$OnlyAppFolder = $false,
        [bool]$GitDirectoryExists = $false,
        [bool]$SourceCheckoutVerified = $false
    )

    $intent = {
        param([string]$Action, [string]$Reason)
        [PSCustomObject]@{
            InstallDirectory = $InstallDirectory
            Action           = $Action
            CanProceed       = $Action -cne 'Reject'
            Reason           = $Reason
        }
    }
    if ($PackageInstalled) { return & $intent 'Update' 'Existing FLUJO installation' }
    if ($GitDirectoryExists) {
        if ($SourceCheckoutVerified) { return & $intent 'Migrate' 'FLUJO source checkout from an earlier setup; its data stays in this folder' }
        return & $intent 'Reject' 'Target is a Git folder but not the official FLUJO repository'
    }
    if (-not $PathExists) { return & $intent 'Install' 'New install target' }
    if ($DirectoryIsEmpty) { return & $intent 'Install' 'Existing empty install target' }
    if ($OnlyAppFolder) { return & $intent 'Update' 'Unfinished earlier FLUJO installation' }
    return & $intent 'Reject' 'Target exists, is not empty, and is not a FLUJO installation'
}

function Get-RepositoryUpdateDecision {
    param(
        [AllowEmptyString()] [string]$OriginUrl,
        [AllowEmptyString()] [string]$WorkingTreeStatus,
        [AllowEmptyString()] [string]$PackageName,
        [AllowEmptyString()] [string]$CurrentBranch,
        [Parameter(Mandatory)] [string]$RequestedRef
    )

    $reason = $null
    if ($OriginUrl -notmatch '^(https://github\.com/|git@github\.com:|ssh://git@github\.com/)mario-andreschak/flujo(?:\.git)?/?$' -or $PackageName -ne 'flujo-ai') {
        $reason = 'Target is not the official FLUJO repository. Choose a new installation directory.'
    } elseif (-not [string]::IsNullOrWhiteSpace($WorkingTreeStatus)) {
        $reason = 'Checkout contains local changes or untracked files. Commit or back them up before updating; the installer never discards them.'
    } elseif ($RequestedRef -notmatch '^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$' -and $CurrentBranch -cne $RequestedRef) {
        $reason = 'Checkout is on a different branch. Select the intended branch yourself before updating.'
    }
    return [PSCustomObject]@{ CanProceed = ($null -eq $reason); Reason = $reason }
}

function New-PrerequisiteRecord {
    param(
        [Parameter(Mandatory)] [string]$CommandName,
        [Parameter(Mandatory)] [string]$WingetId,
        [Parameter(Mandatory)] [string]$DisplayName,
        [Parameter(Mandatory)] [bool]$Preexisting
    )

    return [PSCustomObject]@{
        Command     = $CommandName
        WingetId    = $WingetId
        DisplayName = $DisplayName
        Preexisting = $Preexisting
    }
}

function Get-PrerequisitePlan {
    param(
        [Parameter(Mandatory)] [object[]]$Prerequisites,
        [scriptblock]$CommandResolver = { param($Name) Get-Command $Name -ErrorAction SilentlyContinue }
    )

    $wingetAvailable = Test-WingetAvailable -CommandResolver $CommandResolver
    $items = foreach ($prerequisite in $Prerequisites) {
        $preexisting = Test-CommandAvailable -CommandName $prerequisite.Command -CommandResolver $CommandResolver
        $action = if ($preexisting) { 'Keep' } elseif ($wingetAvailable) { 'Install' } else { 'Blocked' }
        [PSCustomObject]@{
            Command     = [string]$prerequisite.Command
            WingetId    = [string]$prerequisite.WingetId
            DisplayName = [string]$prerequisite.DisplayName
            Preexisting = $preexisting
            Action      = $action
        }
    }

    return [PSCustomObject]@{
        WingetAvailable = $wingetAvailable
        CanInstall      = $wingetAvailable -or -not ($items | Where-Object { -not $_.Preexisting })
        Prerequisites   = @($items)
    }
}

# The launcher starts the installed package's own `flujo` entry point. Data and
# the .env.local settings file stay in the install folder; FLUJO_DATA_DIR from
# the environment or that settings file still wins.
function Get-LauncherContent {
    param([Parameter(Mandatory)] [string]$InstallDir, [string]$NodeDirectory = '')

    $runtimePath = if ($NodeDirectory) { "set `"PATH=$NodeDirectory;%PATH%`"" } else { '' }

    return @"
@echo off
REM FLUJO launcher - generated by install.ps1
$runtimePath
set "FLUJO_HOME=$InstallDir"
set "FLUJO_ENTRY=%FLUJO_HOME%\app\node_modules\flujo-ai\bin\flujo.mjs"
if not exist "%FLUJO_ENTRY%" (
  echo FLUJO was not found at "%FLUJO_HOME%". Please run the FLUJO installer again.
  exit /b 1
)
if not defined FLUJO_BOOTSTRAP_DIR set "FLUJO_BOOTSTRAP_DIR=%FLUJO_HOME%"
set "FLUJO_DEFAULT_DATA_DIR=%FLUJO_HOME%"
cd /d "%FLUJO_HOME%"
echo Starting FLUJO ... your browser opens http://localhost:4200
node "%FLUJO_ENTRY%" %*
"@
}

function ConvertTo-InstallManifest {
    param(
        [Parameter(Mandatory)] [string]$InstallDir,
        [Parameter(Mandatory)] [string]$BinDir,
        [Parameter(Mandatory)] [string]$PackageVersion,
        [Parameter(Mandatory)] [ValidateSet('npm', 'files')] [string]$PackageSource,
        [object[]]$Prerequisites = @(),
        [Parameter(Mandatory)] [bool]$DesktopShortcut,
        [Parameter(Mandatory)] [bool]$ExecutionPolicyChanged,
        [AllowNull()] [object]$ClaudeCli
    )

    return [PSCustomObject]@{
        schema                 = 2
        installDir             = $InstallDir
        appDir                 = Join-Path $InstallDir 'app'
        binDir                 = $BinDir
        package                = 'flujo-ai'
        packageVersion         = $PackageVersion
        packageSource          = $PackageSource
        channel                = 'stable'
        desktopShortcut        = $DesktopShortcut
        executionPolicyChanged = $ExecutionPolicyChanged
        claudeCli              = if ($ClaudeCli) {
            [PSCustomObject]@{
                installed   = [bool]$ClaudeCli.Installed
                preexisting = [bool]$ClaudeCli.Preexisting
                npmPackage  = [string]$ClaudeCli.NpmPackage
            }
        } else { $null }
        prerequisites          = @($Prerequisites | Where-Object { $_ } | ForEach-Object {
            [PSCustomObject]@{
                command     = [string]$_.Command
                wingetId    = [string]$_.WingetId
                displayName = [string]$_.DisplayName
                preexisting = [bool]$_.Preexisting
            }
        })
    }
}

function Get-KnownInstallerPrerequisites {
    return @(
        [PSCustomObject]@{ command = 'git';    wingetId = 'Git.Git';            displayName = 'Git' }
        [PSCustomObject]@{ command = 'node';   wingetId = 'OpenJS.NodeJS.LTS';      displayName = 'Node.js (includes npm)' }
        [PSCustomObject]@{ command = 'python'; wingetId = 'Python.Python.3.12'; displayName = 'Python 3.12' }
        [PSCustomObject]@{ command = 'uv';     wingetId = 'astral-sh.uv';       displayName = 'uv' }
        [PSCustomObject]@{ command = 'rg';     wingetId = 'BurntSushi.ripgrep.MSVC'; displayName = 'ripgrep' }
        [PSCustomObject]@{ command = 'ollama'; wingetId = 'Ollama.Ollama';      displayName = 'Ollama' }
    )
}

function Test-NodeVersion {
    param(
        [string]$CommandName = 'node',
        [scriptblock]$CommandResolver = { param($Name) Get-Command $Name -ErrorAction SilentlyContinue },
        [scriptblock]$VersionResolver = {
            param($Cmd)
            $resolvedOutput = & $Cmd.Source --version 2>&1
            [PSCustomObject]@{
                Output   = $resolvedOutput
                ExitCode = $LASTEXITCODE
            }
        },
        [int]$MinMajor = 22,
        [int]$MinMinor = 0
    )

    # Resolve the command
    $cmd = & $CommandResolver $CommandName
    if (-not $cmd) {
        return [PSCustomObject]@{
            Status = 'Missing'
            Version = $null
            ExitCode = $null
            Message = "Command '$CommandName' not found"
        }
    }

    # Invoke with --version, capture output and exit code
    $probeResult = & $VersionResolver $cmd
    $probeProperties = if ($null -eq $probeResult) { @() } else { @($probeResult.PSObject.Properties.Name) }
    if ($probeProperties -contains 'Output' -and $probeProperties -contains 'ExitCode') {
        $output = $probeResult.Output
        $exitCode = $probeResult.ExitCode
    } else {
        # Simple injected resolvers return only stdout and represent a successful probe.
        $output = $probeResult
        $exitCode = 0
    }

    # Distinguish missing command from command that failed
    if ($exitCode -ne 0) {
        if ([string]::IsNullOrWhiteSpace($output)) {
            return [PSCustomObject]@{
                Status = 'ProbeFailed'
                Version = $null
                ExitCode = $exitCode
                Message = "Command '$CommandName' exited with code $exitCode and produced no output"
            }
        } else {
            return [PSCustomObject]@{
                Status = 'ProbeFailed'
                Version = $null
                ExitCode = $exitCode
                Message = "Command '$CommandName' exited with code $exitCode"
            }
        }
    }

    # Normalize output - accept optional leading 'v'
    $version = $output.Trim()
    if ($version -match '^v(.+)$') {
        $version = $matches[1]
    }

    # Require complete numeric version shape (major.minor.patch)
    if (-not ($version -match '^[0-9]+\.[0-9]+\.[0-9]+$')) {
        return [PSCustomObject]@{
            Status = 'Malformed'
            Version = $version
            ExitCode = $exitCode
            Message = "Version output '$version' is not a valid semantic version"
        }
    }

    # Parse version components
    $parts = $version.Split('.')
    $major = 0; $minor = 0; $patch = 0
    if (-not [int]::TryParse($parts[0], [ref]$major) -or -not [int]::TryParse($parts[1], [ref]$minor) -or -not [int]::TryParse($parts[2], [ref]$patch)) {
        return [PSCustomObject]@{ Status = 'Malformed'; Version = $version; ExitCode = $exitCode; Message = 'Node.js version components exceed the numeric range.' }
    }

    # Compare against minimum
    if ($major -gt $MinMajor -or ($major -eq $MinMajor -and $minor -ge $MinMinor)) {
        return [PSCustomObject]@{
            Status = 'Supported'
            Version = $version
            ExitCode = $exitCode
            Message = "Node.js $version meets minimum requirement (>= $MinMajor.$MinMinor)"
        }
    } else {
        return [PSCustomObject]@{
            Status = 'Outdated'
            Version = $version
            ExitCode = $exitCode
            Message = "Node.js $version is below minimum requirement (>= $MinMajor.$MinMinor)"
        }
    }
}

function Test-FlujoNodeVersion {
    param(
        [string]$CommandName = 'node',
        [scriptblock]$CommandResolver,
        [scriptblock]$VersionResolver
    )
    # Preserve the generic minimum-version helper and its injected probe contract.
    $probeArgs = @{ CommandName = $CommandName; MinMajor = 22; MinMinor = 17 }
    foreach ($name in @('CommandResolver', 'VersionResolver')) {
        if ($PSBoundParameters.ContainsKey($name)) { $probeArgs[$name] = $PSBoundParameters[$name] }
    }
    $result = Test-NodeVersion @probeArgs
    if ($result.Status -notin @('Supported', 'Outdated')) { return $result }
    if ($result.Version -notmatch '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$') {
        $result.Status = 'Malformed'
        $result.Message = 'Node.js version must contain three canonical numeric components.'
        return $result
    }
    $parts = $result.Version.Split('.')
    $major = [int]$parts[0]
    $minor = [int]$parts[1]
    $patch = [int]$parts[2]
    $supported = ($major -eq 22 -and ($minor -gt 23 -or ($minor -eq 23 -and $patch -ge 4))) -or ($major -eq 24 -and ($minor -gt 22 -or ($minor -eq 22 -and $patch -ge 1)))
    $result.Status = if ($supported) { 'Supported' } else { 'Outdated' }
    $result.Message = 'FLUJO requires Node.js 22.23.4+ within 22.x, or 24.22.1+ within 24.x; use a current patched release on either line.'
    return $result
}

function Get-UninstallPrerequisiteDecisions {
    param(
        [AllowNull()] [object]$Manifest,
        [object[]]$KnownPrerequisites = (Get-KnownInstallerPrerequisites),
        [scriptblock]$CommandResolver = { param($Name) Get-Command $Name -ErrorAction SilentlyContinue },
        [scriptblock]$AnswerResolver = { param($Candidate) $Candidate.DefaultRemove }
    )

    $hasManifestRecords = $null -ne $Manifest -and `
        (@($Manifest.PSObject.Properties.Name) -contains 'prerequisites')
    $prerequisites = if ($hasManifestRecords) { @($Manifest.prerequisites) } else { @($KnownPrerequisites) }

    $decisions = foreach ($prerequisite in $prerequisites) {
        $present = Test-CommandAvailable -CommandName ([string]$prerequisite.command) -CommandResolver $CommandResolver
        $preexisting = if ($hasManifestRecords) { [bool]$prerequisite.preexisting } else { $true }
        $defaultRemove = $present -and -not $preexisting
        $candidate = [PSCustomObject]@{
            Command       = [string]$prerequisite.command
            WingetId      = [string]$prerequisite.wingetId
            DisplayName   = [string]$prerequisite.displayName
            Present       = $present
            Preexisting   = $preexisting
            DefaultRemove = $defaultRemove
            HasManifest   = $hasManifestRecords
        }
        $remove = if ($present) { [bool](& $AnswerResolver $candidate) } else { $false }
        [PSCustomObject]@{
            Command       = $candidate.Command
            WingetId      = $candidate.WingetId
            DisplayName   = $candidate.DisplayName
            Present       = $present
            Preexisting   = $preexisting
            DefaultRemove = $defaultRemove
            HasManifest   = $hasManifestRecords
            Remove        = $remove
        }
    }

    return @($decisions)
}


# Corporate-network configuration is deliberately installer-scoped. These helpers
# validate and translate FLUJO_* aliases without changing npm, Git, the OS trust
# store, or persistent user/machine environment settings.
function Test-InstallerProxyUri {
    param([AllowEmptyString()] [string]$Value)

    if ([string]::IsNullOrWhiteSpace($Value)) { return $true }

    $uri = $null
    if (-not [Uri]::TryCreate($Value.Trim(), [UriKind]::Absolute, [ref]$uri)) {
        return $false
    }

    return $uri.Scheme -in @('http', 'https') -and -not [string]::IsNullOrWhiteSpace($uri.Host)
}

function Test-InstallerPemCertificateFile {
    param(
        [AllowEmptyString()] [string]$Path,
        [scriptblock]$FileReader = { param($FilePath) Get-Content -LiteralPath $FilePath -Raw -ErrorAction Stop },
        [scriptblock]$CertificateValidator = {
            param([byte[]]$CertificateBytes)
            $certificate = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2 -ArgumentList @(,$CertificateBytes)
            try { return $certificate.Handle -ne [IntPtr]::Zero } finally { $certificate.Dispose() }
        }
    )

    if ([string]::IsNullOrWhiteSpace($Path)) { return $true }
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }

    try {
        $content = [string](& $FileReader $Path)
        $matches = [regex]::Matches(
            $content,
            '-----BEGIN CERTIFICATE-----\s*([A-Za-z0-9+/=\r\n]+?)\s*-----END CERTIFICATE-----'
        )
        if ($matches.Count -eq 0) { return $false }

        foreach ($match in $matches) {
            $base64 = $match.Groups[1].Value -replace '\s', ''
            $bytes = [Convert]::FromBase64String($base64)
            if ($bytes.Length -eq 0 -or -not [bool](& $CertificateValidator $bytes)) { return $false }
        }
        return $true
    } catch {
        return $false
    }
}

function Add-InstallerNodeOption {
    param(
        [AllowEmptyString()] [string]$Existing,
        [Parameter(Mandatory)] [string]$Option
    )

    if (($Existing -split '\s+') -contains $Option) { return $Existing }
    return (@($Existing, $Option) | Where-Object { -not [string]::IsNullOrWhiteSpace($_) }) -join ' '
}

function Get-FlujoInstallerEnvironment {
    param(
        [System.Collections.IDictionary]$ProcessEnvironment = ([Environment]::GetEnvironmentVariables()),
        [bool]$SupportsSystemCa = $false,
        [scriptblock]$CertificateValidator = $null
    )

    $result = @{}
    $proxyMappings = @(
        @{ Alias = 'FLUJO_HTTP_PROXY'; Standard = 'HTTP_PROXY' },
        @{ Alias = 'FLUJO_HTTPS_PROXY'; Standard = 'HTTPS_PROXY' },
        @{ Alias = 'FLUJO_NO_PROXY'; Standard = 'NO_PROXY' }
    )

    foreach ($mapping in $proxyMappings) {
        $aliasValue = [string]$ProcessEnvironment[$mapping.Alias]
        $standardValue = [string]$ProcessEnvironment[$mapping.Standard]
        $value = if (-not [string]::IsNullOrWhiteSpace($aliasValue)) { $aliasValue.Trim() } else { $standardValue }
        if ([string]::IsNullOrWhiteSpace($value)) { continue }
        if ($mapping.Standard -ne 'NO_PROXY' -and -not (Test-InstallerProxyUri $value)) {
            throw "$($mapping.Alias) must be an absolute http:// or https:// URI."
        }
        $result[$mapping.Standard] = $value
    }

    $caPath = [string]$ProcessEnvironment['FLUJO_EXTRA_CA_CERTS']
    if ([string]::IsNullOrWhiteSpace($caPath)) {
        $caPath = [string]$ProcessEnvironment['NODE_EXTRA_CA_CERTS']
    }
    if (-not [string]::IsNullOrWhiteSpace($caPath)) {
        $caPath = [Environment]::ExpandEnvironmentVariables($caPath.Trim())
        $validCa = if ($CertificateValidator) {
            Test-InstallerPemCertificateFile -Path $caPath -CertificateValidator $CertificateValidator
        } else {
            Test-InstallerPemCertificateFile -Path $caPath
        }
        if (-not $validCa) {
            throw 'FLUJO_EXTRA_CA_CERTS/NODE_EXTRA_CA_CERTS must point to a readable, parseable PEM certificate file.'
        }
        $result['NODE_EXTRA_CA_CERTS'] = $caPath
        $npmCaFile = [string]$ProcessEnvironment['npm_config_cafile']
        $result['npm_config_cafile'] = if ([string]::IsNullOrWhiteSpace($npmCaFile)) { $caPath } else { $npmCaFile }
    }

    $downloadHost = [string]$ProcessEnvironment['FLUJO_PLAYWRIGHT_DOWNLOAD_HOST']
    if ([string]::IsNullOrWhiteSpace($downloadHost)) {
        $downloadHost = [string]$ProcessEnvironment['PLAYWRIGHT_DOWNLOAD_HOST']
    }
    if (-not [string]::IsNullOrWhiteSpace($downloadHost)) {
        if (-not (Test-InstallerProxyUri $downloadHost)) {
            throw 'FLUJO_PLAYWRIGHT_DOWNLOAD_HOST must be an absolute http:// or https:// URI.'
        }
        $result['PLAYWRIGHT_DOWNLOAD_HOST'] = $downloadHost.TrimEnd('/')
    }

    $timeout = [string]$ProcessEnvironment['FLUJO_PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT']
    if ([string]::IsNullOrWhiteSpace($timeout)) {
        $timeout = [string]$ProcessEnvironment['PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT']
    }
    $timeoutValue = 0
    if (-not [string]::IsNullOrWhiteSpace($timeout)) {
        if (-not [int]::TryParse($timeout, [ref]$timeoutValue) -or $timeoutValue -le 0) {
            throw 'FLUJO_PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT must be a positive number of milliseconds.'
        }
        $result['PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT'] = [string]$timeoutValue
    }

    if ($SupportsSystemCa) {
        $result['NODE_OPTIONS'] = Add-InstallerNodeOption -Existing ([string]$ProcessEnvironment['NODE_OPTIONS']) -Option '--use-system-ca'
    }

    return $result
}

function Protect-InstallerDiagnostic {
    param(
        [AllowEmptyString()] [string]$Text,
        [string[]]$SensitiveValues = @(),
        [int]$MaximumLength = 4000
    )

    if ($null -eq $Text) { return '' }
    $safe = [string]$Text
    $safe = [regex]::Replace($safe, '(?i)(https?://)[^/@\s]+@', '$1[REDACTED]@')
    $safe = [regex]::Replace($safe, '(?i)(authorization\s*:\s*(?:bearer|basic)\s+)\S+', '$1[REDACTED]')
    $safe = [regex]::Replace($safe, '(?i)(//[^\s:=]+(?::\d+)?/:_authToken=)[^\s]+', '$1[REDACTED]')
    $safe = [regex]::Replace($safe, '(?i)([?&](?:access_token|auth|key|password|secret|token)=)[^&\s]+', '$1[REDACTED]')
    $safe = [regex]::Replace($safe, '(?i)\b([A-Z0-9_]*(?:TOKEN|SECRET|PASSWORD|KEY))=([^\s]+)', '$1=[REDACTED]')

    foreach ($value in $SensitiveValues) {
        if (-not [string]::IsNullOrWhiteSpace($value)) {
            $safe = [regex]::Replace($safe, [regex]::Escape($value), '[REDACTED]')
        }
    }

    if ($safe.Length -gt $MaximumLength) {
        return $safe.Substring($safe.Length - $MaximumLength)
    }
    return $safe
}

# A Windows file lock held by a still-running FLUJO (or an antivirus scan)
# makes npm fail with EBUSY/EPERM or libuv's UNKNOWN (errno -4094) on lstat,
# unlink or rename (issue #1283). These are worth stopping FLUJO and retrying.
function Test-InstallerTransientLockFailure {
    param([AllowEmptyString()] [string]$Output)

    if ([string]::IsNullOrEmpty($Output)) { return $false }
    return [regex]::IsMatch($Output, '(?im)\b(EBUSY|EPERM|EACCES)\b|errno\s+-4094|resource busy or locked|UNKNOWN: unknown error, (lstat|unlink|rename|open|scandir)')
}

# Processes started from this install directory: the FLUJO server, its build or
# dev tooling, and the MCP servers it launched from node_modules. Matching is a
# case-insensitive prefix match on the executable path or a path inside the
# command line, so unrelated Node processes are never selected. "npm start" runs
# the launcher without its folder, so the launcher is also found by what it started.
$FlujoLauncher = '(bin[\\/]flujo|scripts[\\/]launch-next)\.mjs'
function Select-FlujoInstallProcesses {
    param(
        [object[]]$Processes = @(),
        [Parameter(Mandatory)] [string]$InstallDir,
        [int[]]$ExcludeProcessIds = @()
    )

    # The full path has no short names any more, but FLUJO may have been started with them: "C:\Users\RUNNER~1".
    $names = @([System.IO.Path]::GetFullPath($InstallDir)) + @($InstallDir | Where-Object { $_ -match '^[a-z]:[\\/]' })
    $roots = $names | ForEach-Object { $_.Replace('/', '\').TrimEnd('\') + '\' } | Select-Object -Unique
    $selected = @()
    foreach ($process in $Processes) {
        if ($null -eq $process -or $ExcludeProcessIds -contains [int]$process.ProcessId) { continue }
        $executable = [string]$process.ExecutablePath
        $commandLine = [string]$process.CommandLine
        $inside = $roots | Where-Object {
            $executable.StartsWith($_, [System.StringComparison]::OrdinalIgnoreCase) -or
            $commandLine.IndexOf($_, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
        }
        if ($inside) { $selected += $process }
    }
    $startedBy = @($selected | ForEach-Object { $_.ParentProcessId })
    $selected += @($Processes | Where-Object {
        $startedBy -contains $_.ProcessId -and $_.CommandLine -match $FlujoLauncher -and
        $selected -notcontains $_ -and $ExcludeProcessIds -notcontains $_.ProcessId
    })
    return ,$selected
}

# Asks the FLUJO that this process started to end, the way Ctrl+C does, and
# returns once it is gone. While something is not saved yet, FLUJO says what it
# is (bin/server-stop.mjs) and this waits. A FLUJO from before that, and one
# that says nothing for longer than it gives itself to end, is left to the caller.
function Stop-FlujoOnceSaved {
    param([Parameter(Mandatory)] [int]$ProcessId)

    $pipe = New-Object System.IO.Pipes.NamedPipeClientStream '.', "flujo-stop-$ProcessId", InOut, Asynchronous
    try {
        try { $pipe.Connect(1000) } catch { return }
        $pipe.WriteByte(10)
        $reader = New-Object System.IO.StreamReader $pipe, ([System.Text.Encoding]::UTF8)
        $notSaved = ''
        while ($true) {
            $line = $reader.ReadLineAsync()
            # In short steps, so that Ctrl+C ends the setup meanwhile.
            $asked = [System.Diagnostics.Stopwatch]::StartNew()
            while (-not $line.Wait(500)) {
                if (-not $notSaved -and $asked.Elapsed.TotalSeconds -gt 45) { return }
            }
            if ($null -eq $line.Result) { return }
            if ($line.Result -and $line.Result -ne $notSaved) {
                Write-Host "    $($line.Result)" -ForegroundColor Yellow
                Write-Host '    This goes on as soon as it is saved. To go on now and lose it, close the FLUJO window.' -ForegroundColor Yellow
            }
            $notSaved = $line.Result
        }
    } catch {
        return
    } finally {
        $pipe.Dispose()
    }
}

# A running FLUJO and the MCP servers it started hold files in node_modules and
# .next open; Windows then refuses to replace or delete them (issue #1283).
function Stop-FlujoInstallProcesses {
    param([Parameter(Mandatory)] [string]$InstallDir)

    if (-not (Test-Path -LiteralPath $InstallDir)) { return }
    try {
        $own = @($PID)
        $parent = (Get-CimInstance Win32_Process -Filter "ProcessId = $PID" -ErrorAction Stop).ParentProcessId
        if ($parent) { $own += [int]$parent }
        $running = Select-FlujoInstallProcesses -InstallDir $InstallDir -ExcludeProcessIds $own `
            -Processes @(Get-CimInstance Win32_Process -ErrorAction Stop | Select-Object ProcessId, ParentProcessId, ExecutablePath, CommandLine)
    } catch {
        Write-Warn2 "Could not list running FLUJO processes: $($_.Exception.Message)"
        return
    }
    if ($running.Count -eq 0) { return }
    Write-Step "Closing the running FLUJO"
    foreach ($process in $running) {
        if ($process.CommandLine -match $FlujoLauncher) { Stop-FlujoOnceSaved -ProcessId $process.ProcessId }
    }
    foreach ($process in $running) {
        Stop-Process -Id $process.ProcessId -Force -ErrorAction SilentlyContinue
    }
    $deadline = (Get-Date).AddSeconds(15)
    while ((Get-Date) -lt $deadline -and @($running | Where-Object { Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue }).Count -gt 0) {
        Start-Sleep -Milliseconds 250
    }
}

# Removes a folder and gives a virus scanner or a program that is just closing time to let go of its files.
# Returns nothing once the folder is gone, otherwise why it is still there.
function Remove-FolderUntilGone {
    param([AllowEmptyString()] [string]$Path, [int]$Tries = 10)

    if (-not $Path) { return }
    $reason = $null
    for ($try = 1; $try -le $Tries; $try++) {
        if (-not (Test-Path -LiteralPath $Path)) { return }
        if ($try -gt 1) { Start-Sleep -Seconds 1 }
        try { Remove-Item -LiteralPath $Path -Recurse -Force -ErrorAction Stop } catch { $reason = $_.Exception.Message }
    }
    if (-not (Test-Path -LiteralPath $Path)) { return }
    if ($reason) { return $reason }
    return 'Windows has not removed it yet.'
}
