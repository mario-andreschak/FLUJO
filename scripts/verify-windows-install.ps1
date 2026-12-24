# Destructive installation effects are confined to an ephemeral hosted runner.
# This deliberately runs the compiled wizard, its embedded PowerShell 5.1
# installer, the real package install and browser download, and the launcher.
# EXPECTED_FLUJO_VERSION, when set, is the release the setup must install;
# FLUJO_PACKAGE_DIR, when set, is passed through to install those files.
[CmdletBinding()]
param([switch]$BootstrapNode, [switch]$ExistingOutdatedNode)
$ErrorActionPreference = 'Stop'
if ($BootstrapNode -and $ExistingOutdatedNode) { throw 'Select one initial Node runtime scenario.' }
$requiresPrivateNode = $BootstrapNode -or $ExistingOutdatedNode
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or -not $env:RUNNER_TEMP) {
    throw 'Run this acceptance check only on a fresh GitHub-hosted Windows worker.'
}
$evidence = Join-Path $env:RUNNER_TEMP 'flujo-install-evidence'
$target = Join-Path $env:RUNNER_TEMP 'FLUJO fresh install'
$cli = Join-Path $env:LOCALAPPDATA 'FLUJO-cli'
if ((Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath $cli)) {
    throw 'Acceptance requires an empty installation and no prior FLUJO registration.'
}
New-Item -ItemType Directory -Path $evidence | Out-Null
$started = Get-Date
$savedProcessPath = $env:Path
$savedUserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
$savedMachinePath = [Environment]::GetEnvironmentVariable('Path', 'Machine')
$installer = (Resolve-Path installer/Output/flujo-setup.exe).Path
$result = [ordered]@{
    sourceRevision = $env:GITHUB_SHA
    sourceRef = $env:GITHUB_REF_NAME
    installerSha256 = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
    os = [Environment]::OSVersion.VersionString
    runnerImage = $env:ImageVersion
    prerequisitesBefore = @(foreach ($name in @('git', 'node', 'python', 'uv', 'rg', 'winget')) {
        $command = Get-Command $name -ErrorAction SilentlyContinue
        [ordered]@{ name = $name; present = [bool]$command; path = $command.Source }
    })
    installPassed = $false
    rerunPassed = $false
    userDataPreserved = $false
    unrelatedDirectoryRefused = $false
    missingWingetRefused = $false
    launchPassed = $false
    nodeBootstrapRequested = [bool]$requiresPrivateNode
    nodeBootstrapPassed = $false
    existingOutdatedNodeRequested = [bool]$ExistingOutdatedNode
    existingOutdatedNodePreserved = $false
    earlierSetupMigrated = $false
}
$packageDir = Join-Path $target 'app\node_modules\flujo-ai'
# A release tag's setup installs exactly that release.
# Package files from FLUJO_PACKAGE_DIR install the version their manifest names.
$expectedVersion = if ($env:EXPECTED_FLUJO_VERSION) { $env:EXPECTED_FLUJO_VERSION }
    elseif ($env:FLUJO_PACKAGE_DIR) { [string](Get-Content -LiteralPath (Join-Path $env:FLUJO_PACKAGE_DIR 'manifest.json') -Raw | ConvertFrom-Json).version }
    elseif ($env:GITHUB_REF -like 'refs/tags/v*') { $env:GITHUB_REF_NAME.Substring(1) }
    else { '' }
function Read-InstalledVersion([string]$PackageDirectory) {
    return [string](Get-Content -LiteralPath (Join-Path $PackageDirectory 'package.json') -Raw | ConvertFrom-Json).version
}
function Invoke-Setup([string]$Directory, [string]$LogName, [string[]]$Extra = @()) {
    $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-') + $Extra + @("/DIR=`"$Directory`"", "/LOG=`"$evidence\$LogName`"")
    return Start-Process -FilePath $installer -ArgumentList $arguments -WindowStyle Hidden -Wait -PassThru
}
if ($env:EXPECTED_INSTALLER_SHA256 -and $result.installerSha256 -cne $env:EXPECTED_INSTALLER_SHA256) {
    throw 'Downloaded installer differs from the compiler artifact digest.'
}
try {
    # Verify the missing-App-Installer path with no winget on the child's PATH.
    # This uses the real executable and must stop before creating app files.
    $originalPath = $env:PATH
    try {
        $env:PATH = "$env:SystemRoot\System32;$env:SystemRoot"
        $missingWinget = Start-Process -FilePath $installer -ArgumentList @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-', "/DIR=`"$target`"", "/LOG=`"$evidence\missing-winget-setup.log`"") -WindowStyle Hidden -Wait -PassThru
        if ($missingWinget.ExitCode -eq 0 -or (Test-Path -LiteralPath $target) -or (Test-Path -LiteralPath (Join-Path $cli 'flujo.cmd'))) {
            throw 'Missing WinGet did not stop setup before registration.'
        }
        $result.missingWingetRefused = $true
    } finally {
        $env:PATH = $originalPath
    }
    if ($requiresPrivateNode) {
        # Hosted images contain Node already. Hide every Node directory from
        # process AND registry PATH, which the production installer refreshes.
        # Leave those installations untouched and restore the registry below.
        foreach ($scope in @('Process', 'User', 'Machine')) {
            $visiblePath = [Environment]::GetEnvironmentVariable('Path', $scope)
            $withoutNode = @($visiblePath -split ';' | Where-Object {
                $_ -and -not (Test-Path -LiteralPath (Join-Path ([Environment]::ExpandEnvironmentVariables($_.Trim('"'))) 'node.exe'))
            }) -join ';'
            [Environment]::SetEnvironmentVariable('Path', $withoutNode, $scope)
        }
        if (Get-Command node -ErrorAction SilentlyContinue) { throw 'Fresh dependency acceptance still has Node on PATH.' }
    }
    if ($ExistingOutdatedNode) {
        # A genuine pre-security runtime reproduces an earlier setup's installed
        # prerequisite. Execute only --version: all app builds and startup must
        # use the new verified private runtime, never this obsolete fixture.
        $oldNodeDirectory = Join-Path $env:RUNNER_TEMP 'existing older Node'
        New-Item -ItemType Directory -Path $oldNodeDirectory | Out-Null
        $oldNodeExecutable = Join-Path $oldNodeDirectory 'node.exe'
        $oldNodeSha256 = '9c9245166b4a8e182e0b797da9c20136117ff24368eaff1fec8343a123c8db0e'
        Invoke-WebRequest 'https://nodejs.org/dist/v22.23.3/win-x64/node.exe' -OutFile $oldNodeExecutable
        if ((Get-FileHash -LiteralPath $oldNodeExecutable -Algorithm SHA256).Hash.ToLowerInvariant() -cne $oldNodeSha256) {
            throw 'Older Node fixture differs from the signed official executable receipt.'
        }
        $result.previousNodeVersion = & $oldNodeExecutable --version
        if ($LASTEXITCODE -ne 0 -or $result.previousNodeVersion -cne 'v22.23.3') { throw 'Older Node fixture version mismatch.' }
        foreach ($scope in @('Process', 'User', 'Machine')) {
            [Environment]::SetEnvironmentVariable('Path', "$oldNodeDirectory;$([Environment]::GetEnvironmentVariable('Path', $scope))", $scope)
        }
        if ((Get-Command node -CommandType Application).Source -ine $oldNodeExecutable) { throw 'Older Node was not selected before setup.' }
    }
    $setup = Invoke-Setup -Directory $target -LogName 'setup.log' -Extra @('/TASKS=desktopicon')
    $result.installerExitCode = $setup.ExitCode
    if ($setup.ExitCode -ne 0) { throw "Compiled installer exited $($setup.ExitCode)." }
    $manifest = Get-Content -LiteralPath (Join-Path $cli 'install-manifest.json') -Raw | ConvertFrom-Json
    $installedVersion = Read-InstalledVersion $packageDir
    if ($manifest.schema -ne 2 -or $manifest.packageVersion -cne $installedVersion -or $manifest.installDir -cne $target) {
        throw "The install manifest does not describe the installed package (manifest $($manifest.packageVersion), installed $installedVersion)."
    }
    if ($expectedVersion -and $installedVersion -cne $expectedVersion) {
        throw "Setup installed FLUJO $installedVersion instead of $expectedVersion."
    }
    # The ready-made package is installed; nothing is cloned or built here (#1777).
    foreach ($built in @('.git', 'node_modules', '.next', 'src')) {
        if (Test-Path -LiteralPath (Join-Path $target $built)) { throw "Setup left $built in the install folder: it cloned or built instead of installing the package." }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $packageDir '.next\BUILD_ID'))) { throw 'The installed package has no finished build.' }
    $log = Get-Content -LiteralPath (Join-Path $cli 'install.log') -Raw
    foreach ($stage in @('package', 'patchright-chromium', 'registration')) {
        if ($log -notmatch "\[FLUJO_INSTALL_STAGE\] name=$stage state=completed exit=0") { throw "Incomplete installer stage: $stage" }
    }
    $shortcut = Join-Path ([Environment]::GetFolderPath('Desktop')) 'FLUJO.lnk'
    if (-not (Test-Path -LiteralPath $shortcut)) { throw 'Desktop shortcut was not created.' }
    $launcher = Join-Path $cli 'flujo.cmd'
    if (-not (Test-Path -LiteralPath $launcher)) { throw 'Global launcher was not created.' }
    $browserNode = 'node'
    if ($requiresPrivateNode) {
        $browserNode = Join-Path $cli 'runtime\node-v24.22.1-win-x64\node.exe'
        $result.bootstrappedNodeVersion = & $browserNode --version
        if ($LASTEXITCODE -ne 0 -or $result.bootstrappedNodeVersion -cne 'v24.22.1') { throw 'Private Node bootstrap did not install the qualified runtime.' }
        if ($manifest.prerequisites | Where-Object command -eq 'node') { throw 'Private Node runtime was incorrectly registered for shared WinGet removal.' }
        $result.nodeBootstrapPassed = $true
    }
    $result.installPassed = $true
    $result.installedVersion = $installedVersion
    $result.installSeconds = [Math]::Round(((Get-Date) - $started).TotalSeconds, 1)
    Copy-Item -LiteralPath (Join-Path $cli 'install.log') -Destination (Join-Path $evidence 'first-install.log')
    $userData = Join-Path $target 'workspaces\default-workspace\userdata'
    New-Item -ItemType Directory -Force -Path $userData | Out-Null
    $sentinel = Join-Path $userData 'installer-acceptance.txt'
    Set-Content -LiteralPath $sentinel -Value 'Keep existing user data' -Encoding utf8
    # A second execution must safely update the actual installed package.
    $rerun = Invoke-Setup -Directory $target -LogName 'rerun-setup.log' -Extra @('/TASKS=desktopicon')
    $result.rerunExitCode = $rerun.ExitCode
    if ($rerun.ExitCode -ne 0) {
        $installError = Join-Path $cli 'install-error.txt'
        $reason = if (Test-Path -LiteralPath $installError) { (Get-Content -LiteralPath $installError -Raw).Trim() } else { 'no install-error.txt was written' }
        throw "Rerunning the installed version failed: setup exited $($rerun.ExitCode). $reason"
    }
    $rerunVersion = Read-InstalledVersion $packageDir
    if ($rerunVersion -cne $installedVersion) {
        throw "Rerunning the installed version changed it from $installedVersion to $rerunVersion."
    }
    $result.rerunPassed = $true
    if ((Get-Content -LiteralPath $sentinel -Raw).Trim() -cne 'Keep existing user data') {
        throw 'Rerunning setup did not preserve existing user data.'
    }
    $result.userDataPreserved = $true
    if ($ExistingOutdatedNode) {
        if ((Get-FileHash -LiteralPath $oldNodeExecutable -Algorithm SHA256).Hash.ToLowerInvariant() -cne $oldNodeSha256 -or
            (& $oldNodeExecutable --version) -cne 'v22.23.3' -or
            (Get-Command node -CommandType Application).Source -ine $oldNodeExecutable) {
            throw 'Setup or rerun changed the existing global Node runtime.'
        }
        $result.existingOutdatedNodePreserved = $true
    }
    Copy-Item -LiteralPath (Join-Path $cli 'install.log') -Destination (Join-Path $evidence 'rerun-install.log')
    # The same binary must refuse a directory containing unrelated user files.
    $unrelated = Join-Path $env:RUNNER_TEMP 'FLUJO unrelated directory'
    New-Item -ItemType Directory -Path $unrelated | Out-Null
    $unrelatedFile = Join-Path $unrelated 'keep.txt'
    Set-Content -LiteralPath $unrelatedFile -Value 'Do not change this file' -Encoding utf8
    $refusal = Invoke-Setup -Directory $unrelated -LogName 'refused-directory-setup.log'
    if ($refusal.ExitCode -eq 0 -or (Get-Content -LiteralPath $unrelatedFile -Raw).Trim() -cne 'Do not change this file' -or (Test-Path -LiteralPath (Join-Path $unrelated 'app'))) {
        throw 'Setup did not safely refuse unrelated user files.'
    }
    $result.unrelatedDirectoryRefused = $true
    $env:FLUJO_TELEMETRY_URL = 'http://127.0.0.1:9/disabled-telemetry'
    # Starting the real generated launcher also verifies its path quoting.
    $server = Start-Process -FilePath $env:ComSpec -ArgumentList @('/d', '/c', "`"$launcher`"") -WorkingDirectory $env:RUNNER_TEMP -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $evidence 'server.stdout.log') -RedirectStandardError (Join-Path $evidence 'server.stderr.log')
    $result.launcherPid = $server.Id
    $deadline = (Get-Date).AddMinutes(3)
    do {
        try {
            $response = Invoke-WebRequest 'http://localhost:4200' -TimeoutSec 5
            if ($response.StatusCode -eq 200) { break }
        } catch {}
        if ($server.HasExited) { throw "Installed launcher exited $($server.ExitCode)." }
        Start-Sleep -Seconds 2
    } while ((Get-Date) -lt $deadline)
    if (-not $response -or $response.StatusCode -ne 200) { throw 'Installed application did not become ready.' }
    & $browserNode scripts/verify-windows-install-browser.mjs $packageDir $evidence
    if ($LASTEXITCODE) { throw 'Installed browser startup acceptance failed.' }
    $result.launchPassed = $true
    & taskkill /PID $server.Id /T /F | Out-Null

    # An install folder from an earlier setup is a FLUJO source checkout that
    # also holds the owner's data. Setup switches it to the package, keeps the
    # data and removes the old program files (#1777).
    $earlier = Join-Path $env:RUNNER_TEMP 'FLUJO earlier setup'
    $repository = 'https://github.com/mario-andreschak/FLUJO.git'
    $tags = @(git ls-remote --tags --refs --sort=-v:refname $repository 'v*')
    if ($LASTEXITCODE -or -not $tags) { throw 'Could not find the newest FLUJO release tag.' }
    $tag = ($tags[0] -split 'refs/tags/')[1]
    $template = Join-Path $env:RUNNER_TEMP 'earlier-setup-template'
    New-Item -ItemType Directory -Force -Path (Join-Path $template 'info') | Out-Null
    [IO.File]::WriteAllText((Join-Path $template 'info\sparse-checkout'), "/*`n!/githubpages/`n/githubpages/oauth/client-metadata.json`n", (New-Object System.Text.UTF8Encoding $false))
    # The same clone earlier setups made, so the folder looks exactly like theirs.
    git clone --filter=blob:none "--template=$template" -c core.sparseCheckout=true -c core.sparseCheckoutCone=false -b $tag $repository $earlier
    if ($LASTEXITCODE) { throw "Could not clone FLUJO $tag as an earlier setup did." }
    $earlierData = Join-Path $earlier 'workspaces\default-workspace\db\installer-acceptance.json'
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $earlierData) | Out-Null
    Set-Content -LiteralPath $earlierData -Value '{"keep":"the earlier data"}' -Encoding utf8
    Set-Content -LiteralPath (Join-Path $earlier '.env.local') -Value 'FLUJO_ACCEPTANCE_SETTING=kept' -Encoding utf8
    foreach ($output in @('node_modules\next\package.json', '.next\BUILD_ID')) {
        $file = Join-Path $earlier $output
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $file) | Out-Null
        Set-Content -LiteralPath $file -Value 'build output of the earlier setup' -Encoding utf8
    }
    $migration = Invoke-Setup -Directory $earlier -LogName 'earlier-setup.log'
    Copy-Item -LiteralPath (Join-Path $cli 'install.log') -Destination (Join-Path $evidence 'earlier-setup-install.log')
    if ($migration.ExitCode -ne 0) { throw "Setup over the folder of an earlier setup ($tag) exited $($migration.ExitCode)." }
    if ((Get-Content -LiteralPath $earlierData -Raw).Trim() -cne '{"keep":"the earlier data"}' -or
        (Get-Content -LiteralPath (Join-Path $earlier '.env.local') -Raw).Trim() -cne 'FLUJO_ACCEPTANCE_SETTING=kept') {
        throw 'Switching an earlier setup to the package lost its data or settings.'
    }
    if ((Read-InstalledVersion (Join-Path $earlier 'app\node_modules\flujo-ai')) -cne $installedVersion) { throw 'The folder of the earlier setup did not get the package.' }
    foreach ($program in @('.git', 'src', 'package.json', 'node_modules', '.next', 'mcp-servers\bash')) {
        if (Test-Path -LiteralPath (Join-Path $earlier $program)) { throw "The program files of the earlier setup were not removed: $program" }
    }
    if ((Get-Content -LiteralPath (Join-Path $cli 'install.log') -Raw) -notmatch 'RETIRE_RESULT \{"state":"retired"') {
        throw 'Setup did not report removing the program files of the earlier setup.'
    }
    $result.earlierSetupTag = $tag
    $result.earlierSetupMigrated = $true
} finally {
    if ($requiresPrivateNode) {
        [Environment]::SetEnvironmentVariable('Path', $savedMachinePath, 'Machine')
        [Environment]::SetEnvironmentVariable('Path', $savedUserPath, 'User')
        $env:Path = $savedProcessPath
    }
    foreach ($name in @('install.log', 'install-error.txt', 'install-stage.txt', 'install-manifest.json', 'browser-install-result.json')) {
        $source = Join-Path $cli $name
        if (Test-Path -LiteralPath $source) { Copy-Item -LiteralPath $source -Destination $evidence }
    }
    $result.totalSeconds = [Math]::Round(((Get-Date) - $started).TotalSeconds, 1)
    $result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $evidence 'result.json') -Encoding utf8
}
$result | ConvertTo-Json -Depth 6
