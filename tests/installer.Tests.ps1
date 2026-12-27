BeforeAll {
    . (Join-Path $PSScriptRoot '..\scripts\installer-functions.ps1')

    $script:CorePrerequisites = @(
        [PSCustomObject]@{ Command = 'git';  WingetId = 'Git.Git';       DisplayName = 'Git' }
        [PSCustomObject]@{ Command = 'node'; WingetId = 'OpenJS.NodeJS'; DisplayName = 'Node.js' }
    )
}

Describe 'Windows installer prerequisite planning' {
    It 'finds newly installed tools without replacing the explicitly selected Node runtime' {
        $selectedNode = 'C:\selected node'
        $wingetLinks = 'C:\Users\tester\AppData\Local\Microsoft\WinGet\Links'
        $merged = Merge-InstallerPath -ProcessPath "$selectedNode;C:\Windows\System32" `
            -MachinePath 'C:\Program Files\nodejs;C:\WINDOWS\system32' -UserPath " ;$wingetLinks;"
        $merged.Split(';') | Should -HaveCount 4
        $merged.Split(';')[0] | Should -Be $selectedNode
        $merged.Split(';')[-1] | Should -Be $wingetLinks
    }

    It 'refreshes inherited PATH before the first prerequisite probe on rerun' {
        $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\scripts\install.ps1') -Raw
        $start = $source.IndexOf("Write-InstallerStage -Name 'prerequisites'")
        $refresh = $source.IndexOf('Update-SessionEnvironment', $start)
        $probe = $source.IndexOf('$nodeResult = Test-FlujoNodeVersion', $start)
        $refresh | Should -BeGreaterThan $start
        $refresh | Should -BeLessThan $probe
    }

    It 'includes the ripgrep search accelerator in the managed prerequisite catalog' {
        $ripgrep = Get-KnownInstallerPrerequisites | Where-Object Command -eq 'rg'
        $ripgrep | Should -Not -BeNullOrEmpty
        $ripgrep.WingetId | Should -Be 'BurntSushi.ripgrep.MSVC'
        $ripgrep.DisplayName | Should -Be 'ripgrep'
    }

    It 'marks installed prerequisites as preexisting and does not reinstall them' {
        $available = @('winget', 'git', 'node')
        $plan = Get-PrerequisitePlan -Prerequisites $script:CorePrerequisites -CommandResolver {
            param($Name)
            if ($available -contains $Name) { [PSCustomObject]@{ Name = $Name } }
        }

        $plan.CanInstall | Should -BeTrue
        $plan.Prerequisites | Should -HaveCount 2
        $plan.Prerequisites[0].Preexisting | Should -BeTrue
        $plan.Prerequisites[0].Action | Should -Be 'Keep'
        $plan.Prerequisites[1].Action | Should -Be 'Keep'
    }

    It 'blocks missing prerequisites when winget is unavailable' {
        $plan = Get-PrerequisitePlan -Prerequisites $script:CorePrerequisites -CommandResolver {
            param($Name)
            if ($Name -eq 'git') { [PSCustomObject]@{ Name = $Name } }
        }

        $plan.WingetAvailable | Should -BeFalse
        $plan.CanInstall | Should -BeFalse
        ($plan.Prerequisites | Where-Object Command -eq 'git').Action | Should -Be 'Keep'
        ($plan.Prerequisites | Where-Object Command -eq 'node').Action | Should -Be 'Blocked'
    }

    It 'plans the correct winget package for a missing prerequisite' {
        $plan = Get-PrerequisitePlan -Prerequisites $script:CorePrerequisites -CommandResolver {
            param($Name)
            if ($Name -in @('winget', 'git')) { [PSCustomObject]@{ Name = $Name } }
        }

        $node = $plan.Prerequisites | Where-Object Command -eq 'node'
        $node.Action | Should -Be 'Install'
        $node.WingetId | Should -Be 'OpenJS.NodeJS'
        $node.Preexisting | Should -BeFalse
    }
}

Describe 'Windows installer target selection' {
    It 'uses LOCALAPPDATA for the default install directory' {
        $result = Get-DefaultInstallDirectory -LocalAppData 'C:\Users\tester\AppData\Local' -HomeDirectory 'C:\Users\tester'
        $result | Should -Be 'C:\Users\tester\AppData\Local\FLUJO'
    }

    It 'expands environment variables in a custom path' {
        $result = Resolve-InstallDirectory -RequestedPath '%TEMP%\Flujo Custom' -DefaultPath 'C:\fallback'
        $result | Should -Be (Join-Path $env:TEMP 'Flujo Custom')
    }

    It 'classifies an absent target as a clean install' {
        $intent = Get-InstallIntent -InstallDirectory 'C:\Apps\FLUJO' -PathExists $false -GitDirectoryExists $false
        $intent.Action | Should -Be 'Install'
        $intent.CanProceed | Should -BeTrue
    }

    It 'allows an existing empty target as a clean install' {
        $intent = Get-InstallIntent -InstallDirectory 'C:\Apps\FLUJO' -PathExists $true `
            -GitDirectoryExists $false -DirectoryIsEmpty $true
        $intent.Action | Should -Be 'Install'
        $intent.CanProceed | Should -BeTrue
    }

    It 'takes over only an official FLUJO source checkout from an earlier setup (#1777)' {
        (Get-InstallIntent -InstallDirectory 'C:\Apps\FLUJO' -PathExists $true -GitDirectoryExists $true).CanProceed | Should -BeFalse
        $intent = Get-InstallIntent -InstallDirectory 'C:\Apps\FLUJO' -PathExists $true -GitDirectoryExists $true -SourceCheckoutVerified $true
        $intent.Action | Should -Be 'Migrate'
        $intent.CanProceed | Should -BeTrue
    }

    It 'updates an installed package, and resumes an install that stopped before the package was complete' {
        (Get-InstallIntent -InstallDirectory 'C:\Apps\FLUJO' -PathExists $true -PackageInstalled $true).Action | Should -Be 'Update'
        (Get-InstallIntent -InstallDirectory 'C:\Apps\FLUJO' -PathExists $true -PackageInstalled $true -GitDirectoryExists $true).Action | Should -Be 'Update'
        (Get-InstallIntent -InstallDirectory 'C:\Apps\FLUJO' -PathExists $true -OnlyAppFolder $true).Action | Should -Be 'Update'
    }

    It 'rejects an existing folder with other files' {
        $intent = Get-InstallIntent -InstallDirectory 'C:\Apps\FLUJO' -PathExists $true `
            -GitDirectoryExists $false -DirectoryIsEmpty $false
        $intent.Action | Should -Be 'Reject'
        $intent.CanProceed | Should -BeFalse
    }

    It 'reads the origin of an earlier checkout from its Git config without running Git' {
        $config = "[core]`n`tbare = false`n[remote `"upstream`"]`n`turl = https://github.com/other/x.git`n[remote `"origin`"]`n`turl = git@github.com:mario-andreschak/FLUJO.git`n"
        Get-GitOriginUrl -ConfigText $config | Should -Be 'git@github.com:mario-andreschak/FLUJO.git'
        Get-GitOriginUrl -ConfigText '' | Should -Be ''
        Test-FlujoSourceCheckout -OriginUrl 'https://github.com/mario-andreschak/FLUJO/' -PackageName 'flujo-ai' | Should -BeTrue
        Test-FlujoSourceCheckout -OriginUrl 'https://github.com/someone/FLUJO.git' -PackageName 'flujo-ai' | Should -BeFalse
        Test-FlujoSourceCheckout -OriginUrl 'https://github.com/mario-andreschak/FLUJO.git' -PackageName 'my-app' | Should -BeFalse
    }
}

Describe 'Choosing the FLUJO package to install (#1777)' {
    It 'installs the latest release unless a version or release tag is named' {
        (Get-FlujoPackageRequest -Version '' -Branch '').Spec | Should -Be 'flujo-ai@latest'
        (Get-FlujoPackageRequest -Version '' -Branch 'main').Pinned | Should -BeFalse
        (Get-FlujoPackageRequest -Version '' -Branch 'v3.49.8').Spec | Should -Be 'flujo-ai@3.49.8'
        (Get-FlujoPackageRequest -Version 'v3.50.0' -Branch 'v3.49.8').Version | Should -Be '3.50.0'
        (Get-FlujoPackageRequest -Version '3.50.0-rc.1' -Branch '').Pinned | Should -BeTrue
    }

    It 'refuses branches and malformed versions' {
        { Get-FlujoPackageRequest -Version '' -Branch 'feature/x' } | Should -Throw '*build it from source*'
        { Get-FlujoPackageRequest -Version '3.4' -Branch '' } | Should -Throw '*exact version*'
        { Get-FlujoPackageRequest -Version 'latest; rm' -Branch '' } | Should -Throw '*exact version*'
    }

    It 'orders versions so an older setup never replaces a newer FLUJO' {
        Compare-FlujoVersion -First '3.49.8' -Second '3.49.10' | Should -Be -1
        Compare-FlujoVersion -First '3.50.0' -Second '3.49.10' | Should -Be 1
        Compare-FlujoVersion -First '3.50.0-rc.1' -Second '3.50.0' | Should -Be -1
        Compare-FlujoVersion -First '3.50.0' -Second '3.50.0' | Should -Be 0
    }

    It 'reads release candidate files and refuses unexpected names' {
        $folder = Join-Path $TestDrive 'candidate'
        New-Item -ItemType Directory -Path $folder | Out-Null
        foreach ($name in @('flujo-ai-3.50.0.tgz', 'mario.andreschak-mcp-bash-3.50.0.tgz')) { Set-Content -LiteralPath (Join-Path $folder $name) -Value 'x' }
        $manifest = @{ version = '3.50.0'; packages = @(@{ name = 'flujo-ai'; filename = 'flujo-ai-3.50.0.tgz' }, @{ name = '@mario.andreschak/mcp-bash'; filename = 'mario.andreschak-mcp-bash-3.50.0.tgz' }) }
        Set-Content -LiteralPath (Join-Path $folder 'manifest.json') -Value ($manifest | ConvertTo-Json -Depth 4)
        $files = Get-FlujoPackageFiles -Directory $folder
        $files.Version | Should -Be '3.50.0'
        $files.Files | Should -HaveCount 2
        $manifest.packages[1].filename = '..\outside.tgz'
        Set-Content -LiteralPath (Join-Path $folder 'manifest.json') -Value ($manifest | ConvertTo-Json -Depth 4)
        { Get-FlujoPackageFiles -Directory $folder } | Should -Throw '*unexpected file*'
        { Get-FlujoPackageFiles -Directory 'relative' } | Should -Throw '*absolute*'
    }

    It 'recognizes an installed package by its own manifest' {
        $install = Join-Path $TestDrive 'FLUJO install'
        Get-InstalledFlujoPackage -InstallDirectory $install | Should -BeNullOrEmpty
        $package = Join-Path $install 'app\node_modules\flujo-ai'
        New-Item -ItemType Directory -Force -Path $package | Out-Null
        Set-Content -LiteralPath (Join-Path $package 'package.json') -Value '{"name":"other","version":"1.0.0"}'
        Get-InstalledFlujoPackage -InstallDirectory $install | Should -BeNullOrEmpty
        Set-Content -LiteralPath (Join-Path $package 'package.json') -Value '{"name":"flujo-ai","version":"3.49.8"}'
        (Get-InstalledFlujoPackage -InstallDirectory $install).Version | Should -Be '3.49.8'
    }
}

Describe 'Installer checkout safety decisions' {
    It 'allows a clean official repository on the requested development branch' {
        $decision = Get-RepositoryUpdateDecision -OriginUrl 'https://github.com/mario-andreschak/FLUJO.git' `
            -PackageName 'flujo-ai' -WorkingTreeStatus '' -CurrentBranch 'main' -RequestedRef 'main'
        $decision.CanProceed | Should -BeTrue
    }

    It 'rejects dirty or untracked work even in the official repository' {
        foreach ($status in @(' M package.json', '?? new-work.ts', 'A  source.ts')) {
            $decision = Get-RepositoryUpdateDecision -OriginUrl 'git@github.com:mario-andreschak/FLUJO.git' `
                -PackageName 'flujo-ai' -WorkingTreeStatus $status -CurrentBranch 'main' -RequestedRef 'main'
            $decision.CanProceed | Should -BeFalse
            $decision.Reason | Should -Match 'never discards'
        }
    }

    It 'rejects unrelated repository origins and different packages' {
        foreach ($url in @('https://github.com/other/FLUJO', 'https://github.com.evil.test/mario-andreschak/FLUJO', 'C:\some-repository')) {
            (Get-RepositoryUpdateDecision -OriginUrl $url -PackageName 'flujo-ai' -WorkingTreeStatus '' -CurrentBranch 'main' -RequestedRef 'main').CanProceed | Should -BeFalse
        }
        (Get-RepositoryUpdateDecision -OriginUrl 'https://github.com/mario-andreschak/FLUJO/' -PackageName 'unrelated' -WorkingTreeStatus '' -CurrentBranch 'main' -RequestedRef 'main').CanProceed | Should -BeFalse
    }

    It 'does not switch development branches but permits a clean pinned release target' {
        (Get-RepositoryUpdateDecision -OriginUrl 'https://github.com/mario-andreschak/FLUJO/' -PackageName 'flujo-ai' -WorkingTreeStatus '' -CurrentBranch 'feature' -RequestedRef 'main').CanProceed | Should -BeFalse
        (Get-RepositoryUpdateDecision -OriginUrl 'https://github.com/mario-andreschak/FLUJO/' -PackageName 'flujo-ai' -WorkingTreeStatus '' -CurrentBranch '' -RequestedRef 'v3.45.2').CanProceed | Should -BeTrue
    }
}

Describe 'Updating over a running FLUJO (#1283)' {
    It 'recognizes Windows file-lock failures from npm' {
        Test-InstallerTransientLockFailure -Output 'npm error errno -4094' | Should -BeTrue
        Test-InstallerTransientLockFailure -Output "npm error UNKNOWN: unknown error, lstat 'C:\x\node_modules\@mario.andreschak\mcp-bash\dist\index.js'" | Should -BeTrue
        Test-InstallerTransientLockFailure -Output 'npm error code EBUSY' | Should -BeTrue
        Test-InstallerTransientLockFailure -Output 'npm error code EPERM' | Should -BeTrue
        Test-InstallerTransientLockFailure -Output 'npm error 404 Not Found - GET https://registry.npmjs.org/x' | Should -BeFalse
        Test-InstallerTransientLockFailure -Output '' | Should -BeFalse
    }

    It 'selects only processes running from the install directory, and the launcher that started them' {
        $processes = @(
            [PSCustomObject]@{ ProcessId = 10; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = '"node" "C:\Users\a\AppData\Local\FLUJO\node_modules\next\dist\bin\next" start'; ParentProcessId = 16 }
            [PSCustomObject]@{ ProcessId = 11; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = 'node C:\Users\a\AppData\Local\flujo\node_modules\@mario.andreschak\mcp-bash\dist\index.js' }
            [PSCustomObject]@{ ProcessId = 12; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = 'node C:\Users\a\AppData\Local\FLUJO-cli\other.js' }
            [PSCustomObject]@{ ProcessId = 13; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = 'node C:\work\unrelated\server.js' }
            [PSCustomObject]@{ ProcessId = 14; ExecutablePath = 'C:\Users\a\AppData\Local\FLUJO\node_modules\.bin\esbuild.exe'; CommandLine = $null }
            [PSCustomObject]@{ ProcessId = 15; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = 'node C:\Users\a\AppData\Local\FLUJO\scripts\launch-next.mjs' }
            [PSCustomObject]@{ ProcessId = 16; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = 'node scripts/launch-next.mjs start' }
            [PSCustomObject]@{ ProcessId = 17; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = 'node scripts/launch-next.mjs start' }
        )
        $selected = Select-FlujoInstallProcesses -Processes $processes -InstallDir 'C:\Users\a\AppData\Local\FLUJO\' -ExcludeProcessIds @(15)
        @($selected | ForEach-Object { $_.ProcessId }) | Should -Be @(10, 11, 14, 16)
    }

    It 'finds a FLUJO that was started with the short names of its folder' {
        $folder = New-Item -ItemType Directory -Path (Join-Path $TestDrive 'A FLUJO folder with a long name')
        $short = (New-Object -ComObject Scripting.FileSystemObject).GetFolder($folder.FullName).ShortPath
        $processes = @([PSCustomObject]@{ ProcessId = 20; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = "node $short\server.js" })
        $selected = Select-FlujoInstallProcesses -Processes $processes -InstallDir $short
        @($selected | ForEach-Object { $_.ProcessId }) | Should -Be @(20)
        $elsewhere = @([PSCustomObject]@{ ProcessId = 21; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = 'node .\server.js' })
        (Select-FlujoInstallProcesses -Processes $elsewhere -InstallDir '.').Count | Should -Be 0
    }

    It 'removes npm folder links before reinstalling and keeps what they point at' {
        $nodeModules = Join-Path $TestDrive 'app\node_modules'
        $target = Join-Path $nodeModules 'flujo-ai\packages\avatar-sdk'
        New-Item -ItemType Directory -Force -Path $target, (Join-Path $nodeModules '@flujo-ai'), (Join-Path $nodeModules 'left-pad') | Out-Null
        Set-Content -LiteralPath (Join-Path $target 'package.json') -Value '{}'
        $link = Join-Path $nodeModules '@flujo-ai\avatar-sdk'
        New-Item -ItemType Junction -Path $link -Target $target | Out-Null

        $removed = @(Remove-NpmFolderLinks -NodeModules $nodeModules)

        $removed | Should -Be @($link)
        Test-Path -LiteralPath $link | Should -BeFalse
        Test-Path -LiteralPath (Join-Path $target 'package.json') | Should -BeTrue
        Test-Path -LiteralPath (Join-Path $nodeModules 'left-pad') | Should -BeTrue
        @(Remove-NpmFolderLinks -NodeModules (Join-Path $TestDrive 'missing')).Count | Should -Be 0
    }

    It 'removes npm folder links before the package stage' {
        $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\scripts\install.ps1') -Raw
        $body = $source.Substring($source.IndexOf('function Install-FlujoPackage'))
        $body.IndexOf('Remove-NpmFolderLinks') | Should -BeGreaterThan 0
        $body.IndexOf('Remove-NpmFolderLinks') | Should -BeLessThan $body.IndexOf("-Stage 'package'")
    }

    It 'stops a running FLUJO before installing the package and retries a locked npm install' {
        $source = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\scripts\install.ps1') -Raw
        $stop = $source.IndexOf('Stop-FlujoInstallProcesses -InstallDir $InstallDir', $source.IndexOf('# 4. Install the ready-made package'))
        $install = $source.IndexOf('Install-FlujoPackage -AppDir', $source.IndexOf('# 4. Install the ready-made package'))
        $stop | Should -BeGreaterThan 0
        $stop | Should -BeLessThan $install
        $source | Should -Match "-Stage 'package' -Command 'npm'[^\r\n]+-LockRetries 2"
    }
}

Describe 'Windows installer generated payloads' {
    It 'builds the complete uninstall manifest in memory' {
        $prerequisite = New-PrerequisiteRecord -CommandName 'git' -WingetId 'Git.Git' -DisplayName 'Git' -Preexisting $false
        $claude = [PSCustomObject]@{ Installed = $true; Preexisting = $false; NpmPackage = '@anthropic-ai/claude-code' }

        $manifest = ConvertTo-InstallManifest -InstallDir 'C:\Apps\FLUJO' -BinDir 'C:\Users\tester\FLUJO-cli' `
            -PackageVersion '3.49.8' -PackageSource 'npm' `
            -Prerequisites @($prerequisite) -DesktopShortcut $true `
            -ExecutionPolicyChanged $true -ClaudeCli $claude

        $manifest.schema | Should -Be 2
        $manifest.installDir | Should -Be 'C:\Apps\FLUJO'
        $manifest.appDir | Should -Be 'C:\Apps\FLUJO\app'
        $manifest.binDir | Should -Be 'C:\Users\tester\FLUJO-cli'
        $manifest.package | Should -Be 'flujo-ai'
        $manifest.packageVersion | Should -Be '3.49.8'
        $manifest.packageSource | Should -Be 'npm'
        $manifest.channel | Should -Be 'stable'
        $manifest.desktopShortcut | Should -BeTrue
        $manifest.executionPolicyChanged | Should -BeTrue
        $manifest.claudeCli.installed | Should -BeTrue
        $manifest.claudeCli.npmPackage | Should -Be '@anthropic-ai/claude-code'
        $manifest.prerequisites | Should -HaveCount 1
        $manifest.prerequisites[0].preexisting | Should -BeFalse
    }

    It 'generates a launcher that starts the installed package with its data in the install folder' {
        $launcher = Get-LauncherContent -InstallDir 'D:\Tools\FLUJO'

        $launcher | Should -Match 'set "FLUJO_HOME=D:\\Tools\\FLUJO"'
        $launcher | Should -Match ([regex]::Escape('set "FLUJO_ENTRY=%FLUJO_HOME%\app\node_modules\flujo-ai\bin\flujo.mjs"'))
        $launcher | Should -Match 'set "FLUJO_DEFAULT_DATA_DIR=%FLUJO_HOME%"'
        $launcher | Should -Match 'if not defined FLUJO_BOOTSTRAP_DIR set "FLUJO_BOOTSTRAP_DIR=%FLUJO_HOME%"'
        $launcher | Should -Match 'node "%FLUJO_ENTRY%" %\*'
        $launcher | Should -Not -Match 'FLUJO_DATA_DIR='
        $launcher | Should -Not -Match 'npm start'
    }

    It 'activates the private runtime in a new launcher without changing the global Node installation' {
        $launcher = Get-LauncherContent -InstallDir 'D:\Tools\FLUJO' -NodeDirectory 'C:\User Files\FLUJO-cli\runtime\node'
        $launcher | Should -Match 'set "PATH=C:\\User Files\\FLUJO-cli\\runtime\\node;%PATH%"'
        $launcher.IndexOf('set "PATH=') | Should -BeLessThan $launcher.IndexOf('node "%FLUJO_ENTRY%"')
    }
}

Describe 'Private Node runtime selection and bootstrap integrity' {
    BeforeAll {
        $tokens = $null
        $errors = $null
        $installerAst = [System.Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot '..\scripts\install.ps1'), [ref]$tokens, [ref]$errors)
        foreach ($functionName in @('Get-ManagedNodeSpec', 'Install-ManagedNode', 'Initialize-InstallerNodeRuntime', 'Write-Step', 'Write-Ok')) {
            $definition = $installerAst.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $functionName }, $true)
            Invoke-Expression $definition.Extent.Text
        }
        $installerEnvironment = @{}
    }

    BeforeEach { $script:OriginalNodeTestPath = $env:Path }
    AfterEach { $env:Path = $script:OriginalNodeTestPath }

    It 'uses a private patched runtime when Node is <Status>' -ForEach @(
        @{ Status = 'Missing'; Version = $null },
        @{ Status = 'Outdated'; Version = 'v20.19.0' },
        @{ Status = 'Outdated'; Version = 'v22.23.3' },
        @{ Status = 'Outdated'; Version = 'v24.20.0' }
    ) {
        Mock Test-FlujoNodeVersion { [PSCustomObject]@{ Status = $Status; Version = $Version } }
        Mock Install-ManagedNode { Join-Path $TestDrive 'private node' }
        Initialize-InstallerNodeRuntime -RuntimeRoot (Join-Path $TestDrive 'runtime')
        Should -Invoke Install-ManagedNode -Times 1 -Exactly
        $script:ManagedNodeDirectory | Should -Be (Join-Path $TestDrive 'private node')
        $env:Path | Should -Be "$script:ManagedNodeDirectory;$script:OriginalNodeTestPath"
    }

    It 'keeps a supported global runtime without installing or changing PATH' {
        Mock Test-FlujoNodeVersion { [PSCustomObject]@{ Status = 'Supported'; Version = 'v24.22.1' } }
        Mock Install-ManagedNode { throw 'A supported runtime must remain selected' }
        Initialize-InstallerNodeRuntime -RuntimeRoot (Join-Path $TestDrive 'runtime')
        Should -Invoke Install-ManagedNode -Times 0 -Exactly
        $script:ManagedNodeDirectory | Should -Be ''
        $env:Path | Should -Be $script:OriginalNodeTestPath
    }

    It 'reuses the managed runtime on subsequent setup runs' {
        $runtimeRoot = Join-Path $TestDrive 'runtime'
        $managed = Join-Path $runtimeRoot (Get-ManagedNodeSpec).Folder
        New-Item -ItemType Directory -Path $managed -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $managed 'node.exe') -Value 'fixture only'
        Mock Test-FlujoNodeVersion { [PSCustomObject]@{ Status = 'Supported'; Version = 'v22.23.4' } }
        Mock Install-ManagedNode { throw 'The managed runtime must be reused' }
        Initialize-InstallerNodeRuntime -RuntimeRoot $runtimeRoot
        Should -Invoke Install-ManagedNode -Times 0 -Exactly
        $script:ManagedNodeDirectory | Should -Be $managed
        $env:Path | Should -Be "$managed;$script:OriginalNodeTestPath"
    }

    It 'pins both supported architectures to the signed official release checksums' {
        # Audit packets were removed from the shipped tree; retain the exact
        # signed regression input from the immutable pre-cleanup revision.
        $fixture = '03e6639812191f018e485f090761a0a6c3421fe8:docs/audits/evidence/node-security-2026-10-21/v24.22.1/SHASUMS256.txt'
        $checksumLines = & git --no-replace-objects -C (Join-Path $PSScriptRoot '..') show $fixture
        if ($LASTEXITCODE -ne 0) { throw 'The pinned signed Node checksum fixture is unavailable; fetch full Git history.' }
        $checksums = $checksumLines -join "`n"
        foreach ($architecture in @('AMD64', 'ARM64')) {
            $spec = Get-ManagedNodeSpec -Architecture $architecture
            $checksums | Should -Match ([regex]::Escape("$($spec.Sha256)  $($spec.Folder).zip"))
            $spec.Url | Should -Be "https://nodejs.org/dist/v24.22.1/$($spec.Folder).zip"
        }
    }

    It 'refuses altered download bytes before extraction or execution' {
        Mock Invoke-WebRequest { param($Uri, $OutFile, $UseBasicParsing) Set-Content -LiteralPath $OutFile -Value 'tampered archive' }
        Mock Expand-Archive { throw 'Unverified archive must never be extracted' }
        $runtimeRoot = Join-Path $TestDrive 'private-runtime'
        { Install-ManagedNode -RuntimeRoot $runtimeRoot } | Should -Throw '*checksum mismatch*'
        Should -Invoke Expand-Archive -Times 0 -Exactly
        @(Get-ChildItem -LiteralPath $runtimeRoot -Force) | Should -HaveCount 0
    }
}

Describe 'Windows installer entry-point contracts' {
    BeforeAll {
        $script:InstallScriptPath = Join-Path $PSScriptRoot '..\scripts\install.ps1'
        $script:UninstallScriptPath = Join-Path $PSScriptRoot '..\scripts\uninstall.ps1'
        $script:HelperScriptPath = Join-Path $PSScriptRoot '..\scripts\installer-functions.ps1'
        $script:InnoScriptPath = Join-Path $PSScriptRoot '..\installer\flujo-setup.iss'
        $script:WorkflowPath = Join-Path $PSScriptRoot '..\.github\workflows\installer.yml'
    }

    It 'parses every PowerShell installer file with Windows PowerShell syntax' {
        foreach ($path in @($script:InstallScriptPath, $script:UninstallScriptPath, $script:HelperScriptPath, $PSCommandPath)) {
            $tokens = $null
            $errors = $null
            [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors) | Out-Null
            $errors | Should -HaveCount 0
        }
    }

    It 'keeps the one-line installer routed through the helper from the same branch' {
        $source = Get-Content -LiteralPath $script:InstallScriptPath -Raw
        $source | Should -Match "'https://raw\.githubusercontent\.com/mario-andreschak/FLUJO/main/scripts/installer-functions\.ps1'"
    }

    It 'stops when a winget prerequisite installation fails' {
        $source = Get-Content -LiteralPath $script:InstallScriptPath -Raw
        $source | Should -Match "Invoke-InstallerCommand -Stage 'prerequisites' -Command 'winget'"
        $source | Should -Match "'--accept-source-agreements', '--accept-package-agreements', '--silent', '--disable-interactivity'"
    }

    It 'requires every Inno wizard choice to reach the PowerShell environment' {
        $source = Get-Content -LiteralPath $script:InnoScriptPath -Raw
        $source | Should -Match 'procedure SetRequiredEnvironmentVariable'
        foreach ($name in @('FLUJO_DIR', 'FLUJO_VERSION', 'FLUJO_SHORTCUT', 'FLUJO_OLLAMA', 'FLUJO_START', 'FLUJO_SET_POLICY')) {
            $source | Should -Match "SetRequiredEnvironmentVariable\('$name'"
        }
    }

    It 'gates tag publishing on Pester and package version consistency' {
        $source = Get-Content -LiteralPath $script:WorkflowPath -Raw
        $source | Should -Match 'installer-build:[\s\S]+needs: \[powershell-tests, unix-installer-tests\]'
        $source | Should -Match 'installer-attest:[\s\S]+needs: \[installer-build, installer-acceptance\]'
        $source | Should -Match '/DMyPackageVersion=\$packageVersionToInstall'
        $source | Should -Match '\$expectedTag = "v\$packageVersion"'
        $source | Should -Match "if: startsWith\(github\.ref, 'refs/tags/v'\)"
    }

    It 'installs the ready-made package and never builds or clones FLUJO (#1777)' {
        $source = Get-Content -LiteralPath $script:InstallScriptPath -Raw
        $source | Should -Not -Match "'clone'"
        $source | Should -Not -Match "@\('run', 'build'\)"
        $source | Should -Not -Match "@\('ci',"
        $source | Should -Match '@\(''install'', ''--prefix'', \$AppDir'
        $source | Should -Match 'Resolve-FlujoPackageVersion -Spec'
        # Releases before the install-folder data location are refused before anything is stopped.
        $source.IndexOf('-Second $MinimumPackageVersion') | Should -BeLessThan $source.IndexOf('Stop-FlujoInstallProcesses -InstallDir $InstallDir', $source.IndexOf('# 4. Install the ready-made package'))
        $source | Should -Match "-SimpleMatch 'FLUJO_DEFAULT_DATA_DIR'"
        $bootstrap = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\scripts\bootstrap-directory.mjs') -Raw
        $bootstrap | Should -Match 'FLUJO_DEFAULT_DATA_DIR'
        $source | Should -Match 'Compare-FlujoVersion -First \$targetVersion -Second \$previousPackage\.Version'
    }

    It 'leaves removing an earlier checkout to the package, after the new FLUJO is registered' {
        $source = Get-Content -LiteralPath $script:InstallScriptPath -Raw
        $source | Should -Match "'--keep', 'app'"
        $source.IndexOf('Invoke-SourceCheckoutRetirement -PackageDirectory') | Should -BeGreaterThan $source.IndexOf("Write-InstallerStage -Name 'registration' -State completed")
        $package = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\package.json') -Raw | ConvertFrom-Json
        $package.files | Should -Contain 'scripts/retire-source-checkout.mjs'
    }
}

Describe 'Windows uninstaller folder removal' {
    BeforeEach {
        $script:Folder = Join-Path $TestDrive ([guid]::NewGuid())
        New-Item -ItemType Directory -Path (Join-Path $script:Folder 'app') -Force | Out-Null
        $script:Held = Join-Path $script:Folder 'app\held.txt'
        Set-Content -LiteralPath $script:Held -Value 'x'
    }

    It 'says nothing once the folder is gone, or was never there' {
        Remove-FolderUntilGone -Path $script:Folder | Should -BeNullOrEmpty
        Test-Path -LiteralPath $script:Folder | Should -BeFalse
        Remove-FolderUntilGone -Path $script:Folder | Should -BeNullOrEmpty
    }

    It 'says why the folder is still there while a program holds a file in it' {
        $file = [IO.File]::Open($script:Held, 'Open', 'Read', 'None')
        try { Remove-FolderUntilGone -Path $script:Folder -Tries 2 | Should -Not -BeNullOrEmpty } finally { $file.Dispose() }
        Test-Path -LiteralPath $script:Folder | Should -BeTrue
        Remove-FolderUntilGone -Path $script:Folder | Should -BeNullOrEmpty
    }
}

Describe 'Windows uninstaller prerequisite decisions' {
    It 'defaults to removing FLUJO-installed prerequisites and keeping preexisting ones' {
        $manifest = [PSCustomObject]@{
            prerequisites = @(
                [PSCustomObject]@{ command = 'git'; wingetId = 'Git.Git'; displayName = 'Git'; preexisting = $true }
                [PSCustomObject]@{ command = 'node'; wingetId = 'OpenJS.NodeJS'; displayName = 'Node.js'; preexisting = $false }
                [PSCustomObject]@{ command = 'ollama'; wingetId = 'Ollama.Ollama'; displayName = 'Ollama'; preexisting = $false }
            )
        }
        $decisions = Get-UninstallPrerequisiteDecisions -Manifest $manifest -CommandResolver {
            param($Name)
            [PSCustomObject]@{ Name = $Name }
        }

        ($decisions | Where-Object Command -eq 'git').Remove | Should -BeFalse
        ($decisions | Where-Object Command -eq 'node').Remove | Should -BeTrue
        ($decisions | Where-Object Command -eq 'ollama').Remove | Should -BeTrue
    }

    It 'allows optional prerequisite removal answers to override defaults' {
        $manifest = [PSCustomObject]@{
            prerequisites = @(
                [PSCustomObject]@{ command = 'node'; wingetId = 'OpenJS.NodeJS'; displayName = 'Node.js'; preexisting = $false }
            )
        }
        $decisions = Get-UninstallPrerequisiteDecisions -Manifest $manifest `
            -CommandResolver { param($Name) [PSCustomObject]@{ Name = $Name } } `
            -AnswerResolver { param($Candidate) $false }

        $decisions[0].DefaultRemove | Should -BeTrue
        $decisions[0].Remove | Should -BeFalse
    }

    It 'keeps detected prerequisites by default when no manifest exists' {
        $known = @([PSCustomObject]@{ command = 'git'; wingetId = 'Git.Git'; displayName = 'Git' })
        $decisions = Get-UninstallPrerequisiteDecisions -Manifest $null -KnownPrerequisites $known `
            -CommandResolver { param($Name) [PSCustomObject]@{ Name = $Name } }

        $decisions[0].HasManifest | Should -BeFalse
        $decisions[0].DefaultRemove | Should -BeFalse
        $decisions[0].Remove | Should -BeFalse
    }

    It 'does not ask to remove commands that are absent' {
        $script:answerCalls = 0
        $manifest = [PSCustomObject]@{
            prerequisites = @(
                [PSCustomObject]@{ command = 'uv'; wingetId = 'astral-sh.uv'; displayName = 'uv'; preexisting = $false }
            )
        }
        $decisions = Get-UninstallPrerequisiteDecisions -Manifest $manifest `
            -CommandResolver { param($Name) $null } `
            -AnswerResolver { param($Candidate) $script:answerCalls += 1; $true }

        $script:answerCalls | Should -Be 0
        $decisions[0].Present | Should -BeFalse
        $decisions[0].Remove | Should -BeFalse
    }
}

Describe 'Windows installer Node.js version validation' {
    BeforeAll {
        # Mock command resolver that returns a fake command object
        $script:mockCommand = [PSCustomObject]@{ Source = 'C:\\Program Files\\nodejs\\node.exe' }
    }

    It 'returns Supported for v22.0.0' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) 'v22.0.0' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Supported'
        $result.Version | Should -Be '22.0.0'
    }

    It 'returns Supported for 22.0.0 (no leading v)' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '22.0.0' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Supported'
        $result.Version | Should -Be '22.0.0'
    }

    It 'returns Supported for later 22.x releases' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '22.14.0' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Supported'
        $result.Version | Should -Be '22.14.0'
    }

    It 'returns Supported for higher major versions' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '23.0.0' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Supported'
        $result.Version | Should -Be '23.0.0'
    }

    It 'returns Outdated for Node 18.x' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '18.20.0' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Outdated'
        $result.Version | Should -Be '18.20.0'
    }

    It 'returns Outdated for Node 20.x' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '20.18.0' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Outdated'
        $result.Version | Should -Be '20.18.0'
    }

    It 'returns Missing when command not found' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $null } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Missing'
        $result.Version | Should -BeNullOrEmpty
    }

    It 'returns Malformed for empty stdout' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Malformed'
    }

    It 'returns Malformed for partial version' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '22' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Malformed'
    }

    It 'returns Malformed for non-numeric components' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '22.0.x' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Malformed'
    }

    It 'returns Malformed for output with extra text' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) 'Node.js v22.0.0' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'Malformed'
    }

    It 'returns ProbeFailed for non-zero exit with empty output' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) [PSCustomObject]@{ Output = ''; ExitCode = 1 } } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'ProbeFailed'
    }

    It 'returns ProbeFailed for non-zero exit with apparently valid output' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) [PSCustomObject]@{ Output = '22.0.0'; ExitCode = 1 } } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Be 'ProbeFailed'
    }

    It 'never classifies unsupported Node as Keep' {
        $result = Test-NodeVersion -CommandResolver { param($Name) $script:mockCommand } -VersionResolver { param($Cmd) '18.20.0' } -MinMajor 22 -MinMinor 0
        $result.Status | Should -Not -Be 'Keep'
    }
}


Describe 'Corporate-network installer helpers' {
    It 'accepts only absolute HTTP(S) proxy URIs' {
        Test-InstallerProxyUri 'https://proxy.example.test:8443' | Should -BeTrue
        Test-InstallerProxyUri 'http://user:password@proxy.example.test' | Should -BeTrue
        Test-InstallerProxyUri '' | Should -BeTrue
        Test-InstallerProxyUri 'proxy.example.test:8443' | Should -BeFalse
        Test-InstallerProxyUri 'socks5://proxy.example.test' | Should -BeFalse
    }

    It 'maps FLUJO aliases into a process-only child environment' {
        $inputEnvironment = @{
            FLUJO_HTTP_PROXY = 'http://proxy.example.test:8080'
            FLUJO_HTTPS_PROXY = 'https://proxy.example.test:8443'
            FLUJO_NO_PROXY = 'localhost,.example.test'
            FLUJO_PLAYWRIGHT_DOWNLOAD_HOST = 'https://browser-mirror.example.test'
            FLUJO_PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT = '45000'
            NODE_OPTIONS = '--trace-warnings'
            NODE_TLS_REJECT_UNAUTHORIZED = '0'
        }
        $before = $inputEnvironment | ConvertTo-Json -Compress

        $mapped = Get-FlujoInstallerEnvironment -ProcessEnvironment $inputEnvironment -SupportsSystemCa $true

        $mapped.HTTP_PROXY | Should -Be 'http://proxy.example.test:8080'
        $mapped.HTTPS_PROXY | Should -Be 'https://proxy.example.test:8443'
        $mapped.NO_PROXY | Should -Be 'localhost,.example.test'
        $mapped.PLAYWRIGHT_DOWNLOAD_HOST | Should -Be 'https://browser-mirror.example.test'
        $mapped.PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT | Should -Be '45000'
        $mapped.NODE_OPTIONS | Should -Match '--trace-warnings'
        $mapped.NODE_OPTIONS | Should -Match '--use-system-ca'
        $mapped.ContainsKey('NODE_TLS_REJECT_UNAUTHORIZED') | Should -BeFalse
        ($inputEnvironment | ConvertTo-Json -Compress) | Should -Be $before
    }

    It 'preserves explicitly supplied standard proxy settings when aliases are absent' {
        $mapped = Get-FlujoInstallerEnvironment -ProcessEnvironment @{
            HTTP_PROXY = 'http://standard-proxy.example.test:8080'
            HTTPS_PROXY = 'https://standard-proxy.example.test:8443'
        }

        $mapped.HTTP_PROXY | Should -Be 'http://standard-proxy.example.test:8080'
        $mapped.HTTPS_PROXY | Should -Be 'https://standard-proxy.example.test:8443'
    }

    It 'rejects missing and non-PEM custom CA files' {
        Test-InstallerPemCertificateFile (Join-Path $TestDrive 'missing.pem') | Should -BeFalse
        $invalidPath = Join-Path $TestDrive 'invalid.pem'
        Set-Content -LiteralPath $invalidPath -Value 'not a certificate'
        Test-InstallerPemCertificateFile $invalidPath | Should -BeFalse
    }

    It 'accepts a readable PEM envelope with decodable certificate bytes' {
        $pemPath = Join-Path $TestDrive 'corporate-ca.pem'
        Set-Content -LiteralPath $pemPath -Value @'
-----BEGIN CERTIFICATE-----
AQID
-----END CERTIFICATE-----
'@
        Test-InstallerPemCertificateFile $pemPath -CertificateValidator { param($Bytes) $Bytes.Length -gt 0 } | Should -BeTrue
        $mapped = Get-FlujoInstallerEnvironment -ProcessEnvironment @{
            FLUJO_EXTRA_CA_CERTS = $pemPath
        } -CertificateValidator { param($Bytes) $Bytes.Length -gt 0 }
        $mapped.NODE_EXTRA_CA_CERTS | Should -Be $pemPath
        $mapped.npm_config_cafile | Should -Be $pemPath
    }

    It 'redacts proxy credentials, authorization, npm tokens, query secrets, and CA paths' {
        $caPath = 'C:\private\sentinel-corporate-ca.pem'
        $diagnostic = @(
            'https://sentinel-user:sentinel-password@proxy.example.test:8443'
            'Authorization: Bearer sentinel-bearer'
            '//registry.example.test/:_authToken=sentinel-npm-token'
            'https://download.example.test/file?token=sentinel-query'
            'API_SECRET=sentinel-env-secret'
            $caPath
        ) -join "`n"

        $safe = Protect-InstallerDiagnostic -Text $diagnostic -SensitiveValues @($caPath)

        foreach ($secret in @(
            'sentinel-user',
            'sentinel-password',
            'sentinel-bearer',
            'sentinel-npm-token',
            'sentinel-query',
            'sentinel-env-secret',
            $caPath
        )) {
            $safe | Should -Not -Match ([regex]::Escape($secret))
        }
        $safe | Should -Match '\[REDACTED\]'
    }
}

Describe 'Corporate-network installer source contracts' {
    BeforeAll {
        $script:InstallSource = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\scripts\install.ps1') -Raw
        $script:UnixInstallSource = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\scripts\install.sh') -Raw
        $script:InnoSource = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\installer\flujo-setup.iss') -Raw
        $script:ReleaseValidatorSource = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\scripts\validate-mcp-release.mjs') -Raw
        $script:BrowserPackage = Get-Content -LiteralPath (Join-Path $PSScriptRoot '..\mcp-servers\browser\package.json') -Raw | ConvertFrom-Json
    }

    It 'keeps dependency lifecycles enabled and provisions managed Chromium explicitly' {
        $script:InstallSource | Should -Match "FLUJO_SKIP_PATCHRIGHT_DOWNLOAD"
        $script:InstallSource | Should -Match "patchright-chromium"
        $script:UnixInstallSource | Should -Match "patchright-chromium"
        $script:InstallSource | Should -Not -Match "npm ci --ignore-scripts"
        $script:UnixInstallSource | Should -Not -Match "npm ci --ignore-scripts"
        $script:BrowserPackage.scripts.PSObject.Properties.Name | Should -Not -Contain 'install'
        $script:BrowserPackage.dependencies.patchright | Should -Match '^\d+\.\d+\.\d+$'
        $script:InstallSource | Should -Match "-Stage 'patchright-chromium' -Command 'node' -Arguments @\('mcp-servers/browser/scripts/install-browser\.mjs'\)"
        $script:UnixInstallSource | Should -Match 'run_stage patchright-chromium node mcp-servers/browser/scripts/install-browser\.mjs'
        $script:InstallSource | Should -Not -Match "-Stage 'patchright-chromium' -Command 'npm'"
        $script:UnixInstallSource | Should -Not -Match 'run_stage patchright-chromium npm run'
    }

    It 'validates and packages the browser lifecycle wrapper' {
        $script:ReleaseValidatorSource | Should -Match "packageJson\.scripts\?\.install"
        $script:ReleaseValidatorSource | Should -Match "childFiles\.has\('scripts/install-browser\.mjs'\)"
    }

    It 'preserves failed stage exit codes through script and Inno process boundaries' {
        $script:InstallSource | Should -Match 'Stop-Installer[\s\S]+exit \$ExitCode'
        $script:UnixInstallSource | Should -Match 'Sanitized log: \$INSTALL_LOG" "\$code"'
        $script:InnoSource | Should -Match 'ResultCode <> 0[\s\S]+IntToStr\(ResultCode\)'
        $script:InnoSource | Should -Match 'app\\node_modules\\flujo-ai\\mcp-servers\\browser\\scripts\\install-browser\.mjs'
    }

    It 'returns a fake child exit 37 from the PowerShell process boundary' {
        $tokens = $null
        $errors = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseInput(
            $script:InstallSource,
            [ref]$tokens,
            [ref]$errors
        )
        $errors | Should -HaveCount 0

        $definitions = foreach ($name in @('Stop-Installer', 'Invoke-InstallerCommand', 'Invoke-InstallerCommandOnce')) {
            $definition = $ast.Find({
                param($node)
                $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
                    $node.Name -eq $name
            }, $true)
            $definition | Should -Not -BeNullOrEmpty
            $definition.Extent.Text
        }

        $probePath = Join-Path $TestDrive 'installer-exit-probe.ps1'
        $logPath = Join-Path $TestDrive 'installer-exit-probe.log'
        $probeSource = @(
            'function Write-InstallerStage { param([string]$Name, [string]$State = ''started'', [int]$ExitCode = 0) }'
            'function Protect-InstallerDiagnostic { param([string]$Text, [string[]]$SensitiveValues = @()); $Text }'
            'function Test-InstallerTransientLockFailure { param([string]$Output) $false }'
            $definitions
            '$script:InstallerSensitiveValues = @()'
            "`$script:InstallerLogPath = '$($logPath.Replace("'", "''"))'"
            "Invoke-InstallerCommand -Stage 'patchright-chromium' -Command `$env:ComSpec -Arguments @('/d', '/c', 'exit 37')"
        ) -join "`r`n"
        Set-Content -LiteralPath $probePath -Value $probeSource -Encoding UTF8

        & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $probePath *> $null
        $LASTEXITCODE | Should -Be 37
    }

    It 'propagates corporate-network inputs and diagnostic paths through Inno Setup' {
        foreach ($name in @(
            'FLUJO_HTTP_PROXY',
            'FLUJO_HTTPS_PROXY',
            'FLUJO_NO_PROXY',
            'FLUJO_EXTRA_CA_CERTS',
            'FLUJO_PLAYWRIGHT_DOWNLOAD_HOST',
            'FLUJO_PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT',
            'FLUJO_INSTALL_LOG',
            'FLUJO_INSTALL_STAGE_FILE'
        )) {
            $script:InnoSource | Should -Match ([regex]::Escape($name))
        }
        $script:InnoSource | Should -Match 'LoadStringFromFile'
        $script:InnoSource | Should -Match 'sanitized diagnostic log'
    }

    It 'reports bootstrap failures before completing setup and supports unattended failure paths' {
        $script:InnoSource | Should -Match 'function PrepareToInstall\(var NeedsRestart: Boolean\): String'
        $script:InnoSource | Should -Not -Match 'procedure CurStepChanged'
        $script:InnoSource | Should -Match "Result := 'The FLUJO installer failed during stage"
        $script:InnoSource | Should -Match 'SuppressibleMsgBox'
        $script:InnoSource | Should -Match "WizardSilent then[\s\S]+FLUJO_SET_POLICY', '0'"
        $script:InnoSource | Should -Match "SetRequiredEnvironmentVariable\('PSModulePath', ''\)"
        $script:InnoSource | Should -Match ([regex]::Escape('{sys}\WindowsPowerShell\v1.0\powershell.exe'))
    }

    It 'honors a declined persistent policy change without probing or loading the policy module' {
        $tokens = $null
        $errors = $null
        $ast = [System.Management.Automation.Language.Parser]::ParseInput($script:InstallSource, [ref]$tokens, [ref]$errors)
        $definition = $ast.Find({ param($node)
            $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Set-PersistentExecutionPolicy'
        }, $true)
        . ([scriptblock]::Create($definition.Extent.Text))
        function Get-FutureExecutionPolicy { throw 'Declined policy must not be inspected' }
        $savedPolicy = $env:FLUJO_SET_POLICY
        try {
            foreach ($choice in @('0', 'false', 'no')) {
                $env:FLUJO_SET_POLICY = $choice
                Set-PersistentExecutionPolicy | Should -BeFalse
            }
        } finally { $env:FLUJO_SET_POLICY = $savedPolicy }
    }

    It 'warns about inherited TLS bypasses without forwarding them to installer commands' {
        $script:InstallSource | Should -Match 'Security warning: NODE_TLS_REJECT_UNAUTHORIZED'
        $script:UnixInstallSource | Should -Match 'unset NODE_TLS_REJECT_UNAUTHORIZED'
        $script:InstallSource | Should -Match "Remove-Item -LiteralPath 'Env:\\NODE_TLS_REJECT_UNAUTHORIZED'"
    }
}
