; flujo-setup.iss - builds flujo-setup.exe, a graphical wizard around
; scripts\install.ps1.
;
; The exe is a BOOTSTRAPPER, not a classic file-copying installer: the wizard
; collects the same answers install.ps1 would ask interactively (install
; folder, desktop shortcut, Ollama, execution policy), then runs install.ps1
; unattended by passing those answers through the FLUJO_* environment
; variables. All the real work - checking for Git / Node.js / Python / uv / ripgrep,
; installing what is missing via winget, installing the ready-made FLUJO
; package (flujo-ai from npm, the release MyPackageVersion names) into the app\
; subfolder of the install folder, and registering the global 'flujo' command -
; lives in install.ps1, so the one-liner installer and this exe can never drift
; apart. Nothing is built on the user's computer.
;
; Re-running the exe on an existing install updates it and keeps the data in the
; install folder (same as re-running the one-liner). Uninstalling is handled by
; scripts\uninstall.ps1 (see readme), not by Inno Setup's own uninstaller - no
; uninstaller is registered here.
;
; Compile:  ISCC.exe flujo-setup.iss            (Inno Setup 6)
;           ISCC.exe /DMyAppVersion=1.2.3 /DMyPackageVersion=1.2.3 flujo-setup.iss
; CI builds this automatically - see .github/workflows/installer.yml.

#ifndef MyAppVersion
  #define MyAppVersion "0.1.0"
#endif
; The flujo-ai release this setup installs: its own version for a release, or
; "latest" for a build that is not a release.
#ifndef MyPackageVersion
  #define MyPackageVersion "latest"
#endif
#define MyAppName "FLUJO"
#define MyAppURL "https://github.com/mario-andreschak/FLUJO"

[Setup]
AppId={{B37F6D1D-6C0E-4A0A-9F2A-6E2C2E3E6C4F}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher=flujo-app
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}/issues
DefaultDirName={localappdata}\FLUJO
DirExistsWarning=no
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
WizardStyle=modern
OutputDir=Output
OutputBaseFilename=flujo-setup
Uninstallable=no
SetupLogging=yes

[Files]
; Carried inside the exe, extracted to {tmp} at install time and run from
; there. Deliberately NOT placed into {app}: install.ps1 alone decides what goes
; into the install folder, which is also FLUJO's data folder.
Source: "..\scripts\install.ps1"; Flags: dontcopy
Source: "..\scripts\installer-functions.ps1"; Flags: dontcopy

[Tasks]
Name: "desktopicon"; Description: "Create a &desktop shortcut"
Name: "ollama"; Description: "Install Ollama for local models (large download, optional)"; Flags: unchecked

[Run]
; Finish-page checkbox. The 'flujo' launcher is written by install.ps1; it
; starts the installed package and opens the browser.
Filename: "{localappdata}\FLUJO-cli\flujo.cmd"; Description: "Start FLUJO now"; \
  Flags: postinstall nowait shellexec skipifsilent; Check: FlujoLauncherExists

[Messages]
WelcomeLabel2=This will install [name] {#MyPackageVersion}, ready to run, plus Git, Node.js, Python, uv and ripgrep where they are missing. Nothing is built on this computer.%n%nChoosing the folder of an existing FLUJO updates it and keeps your data, also for a FLUJO installed by an earlier setup.

[Code]
function SetEnvironmentVariable(lpName: string; lpValue: string): Boolean;
  external 'SetEnvironmentVariableW@kernel32.dll stdcall';

function FlujoLauncherExists: Boolean;
begin
  Result := FileExists(ExpandConstant('{localappdata}\FLUJO-cli\flujo.cmd'));
end;

procedure SetRequiredEnvironmentVariable(Name: string; Value: string);
begin
  if not SetEnvironmentVariable(Name, Value) then
    RaiseException('Could not prepare the installer environment variable ' + Name + '. Setup has stopped before running PowerShell.');
end;

procedure PropagateOptionalEnvironmentVariable(Name: string);
var
  Value: string;
begin
  Value := GetEnv(Name);
  if Value <> '' then
    SetRequiredEnvironmentVariable(Name, Value);
end;

// install.ps1 bootstraps every prerequisite through winget, so winget itself
// is the only thing setup must insist on up front.
function InitializeSetup(): Boolean;
var
  ResultCode: Integer;
begin
  Result := True;
  if not Exec('cmd.exe', '/c where winget >nul 2>nul', '', SW_HIDE,
              ewWaitUntilTerminated, ResultCode) or (ResultCode <> 0) then
  begin
    SuppressibleMsgBox('winget (App Installer) was not found.' + #13#10#13#10 +
           'FLUJO uses winget to install its prerequisites (Git, Node.js, Python, uv, ripgrep).' + #13#10 +
           'Install "App Installer" from the Microsoft Store, then run this setup again.',
           mbCriticalError, MB_OK, IDOK);
    Result := False;
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
  LogPath: string;
  StagePath: string;
  StageName: AnsiString;
  ErrorLines: TArrayOfString;
  ErrorDetail: string;
  ErrorIndex: Integer;
begin
  // A bootstrap failure is a setup preparation error. Returning it here gives
  // the wizard a normal error page and a nonzero unattended exit, before any
  // finish-page launch can run.
  Result := '';

  // Hand the wizard's answers to install.ps1 via its unattended-install
  // environment variables (inherited by the Exec'd process below).
  SetRequiredEnvironmentVariable('FLUJO_DIR', ExpandConstant('{app}'));
  SetRequiredEnvironmentVariable('FLUJO_VERSION', '{#MyPackageVersion}');
  if WizardIsTaskSelected('desktopicon') then
    SetRequiredEnvironmentVariable('FLUJO_SHORTCUT', '1')
  else
    SetRequiredEnvironmentVariable('FLUJO_SHORTCUT', '0');
  if WizardIsTaskSelected('ollama') then
    SetRequiredEnvironmentVariable('FLUJO_OLLAMA', '1')
  else
    SetRequiredEnvironmentVariable('FLUJO_OLLAMA', '0');
  // Never start from inside install.ps1 (it would block this wizard forever);
  // the finish page's "Start FLUJO now" checkbox launches it detached instead.
  SetRequiredEnvironmentVariable('FLUJO_START', '0');

  // Corporate-network settings are inherited from the setup process and remain
  // scoped to this run. The bootstrapper never persists proxy credentials or CA
  // configuration and never disables TLS certificate verification.
  PropagateOptionalEnvironmentVariable('FLUJO_HTTP_PROXY');
  PropagateOptionalEnvironmentVariable('FLUJO_HTTPS_PROXY');
  PropagateOptionalEnvironmentVariable('FLUJO_NO_PROXY');
  PropagateOptionalEnvironmentVariable('FLUJO_EXTRA_CA_CERTS');
  PropagateOptionalEnvironmentVariable('FLUJO_PLAYWRIGHT_DOWNLOAD_HOST');
  PropagateOptionalEnvironmentVariable('FLUJO_PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT');
  // Release checks install the build under test from its package files.
  PropagateOptionalEnvironmentVariable('FLUJO_PACKAGE_DIR');

  LogPath := ExpandConstant('{localappdata}\FLUJO-cli\install.log');
  StagePath := ExpandConstant('{localappdata}\FLUJO-cli\install-stage.txt');
  SetRequiredEnvironmentVariable('FLUJO_INSTALL_LOG', LogPath);
  SetRequiredEnvironmentVariable('FLUJO_INSTALL_STAGE_FILE', StagePath);

  // FLUJO runs npm/npx (PowerShell shims) on every start and when building MCP
  // servers on demand, so persisting the execution policy is worthwhile here.
  // Same consent question install.ps1 would ask on a terminal.
  // Unattended installs never grant persistent policy consent implicitly.
  if WizardSilent then
    SetRequiredEnvironmentVariable('FLUJO_SET_POLICY', '0')
  else if MsgBox('Windows blocks running PowerShell scripts by default, and FLUJO needs to run npm/npx (PowerShell shims) for this install and later when building MCP servers.' + #13#10#13#10 +
            'Set the execution policy to RemoteSigned for your user account? (recommended)',
            mbConfirmation, MB_YESNO) = IDYES then
    SetRequiredEnvironmentVariable('FLUJO_SET_POLICY', '1')
  else
    SetRequiredEnvironmentVariable('FLUJO_SET_POLICY', '0');

  ExtractTemporaryFile('installer-functions.ps1');
  ExtractTemporaryFile('install.ps1');
  WizardForm.StatusLabel.Caption :=
    'Running the FLUJO installer - a console window shows its progress ...';

  // A wizard started from PowerShell 7 inherits its incompatible module search
  // path. Let Windows PowerShell construct its own defaults before loading the
  // built-in Security module (Get/Set-ExecutionPolicy).
  SetRequiredEnvironmentVariable('PSModulePath', '');
  if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
              '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{tmp}') + '\install.ps1"',
              '', SW_SHOW, ewWaitUntilTerminated, ResultCode) then
  begin
    Result := 'Could not start PowerShell to run the installer.';
    exit;
  end;

  if ResultCode <> 0 then
  begin
    if not LoadStringFromFile(StagePath, StageName) then
      StageName := 'unknown';
    WizardForm.StatusLabel.Caption :=
      'FLUJO installation failed during stage "' + Trim(StageName) + '".';
    ErrorDetail := '';
    if LoadStringsFromFile(ExpandConstant('{localappdata}\FLUJO-cli\install-error.txt'), ErrorLines) then
      for ErrorIndex := 0 to GetArrayLength(ErrorLines) - 1 do
        ErrorDetail := ErrorDetail + ErrorLines[ErrorIndex] + #13#10;
    if ErrorDetail = '' then
      ErrorDetail := 'Open the diagnostic log below for the reported cause.';
    if Trim(StageName) = 'patchright-chromium' then
      ErrorDetail := ErrorDetail + #13#10 +
        'Run this setup again, or retry only the browser download with:' + #13#10 +
        'node "' + ExpandConstant('{app}') + '\app\node_modules\flujo-ai\mcp-servers\browser\scripts\install-browser.mjs"';
    Result := 'The FLUJO installer failed during stage "' + Trim(StageName) +
                   '" (exit code ' + IntToStr(ResultCode) + ').' + #13#10#13#10 +
                   ErrorDetail + #13#10 +
                   'A sanitized diagnostic log was saved to:' + #13#10 + LogPath + #13#10#13#10 +
                   'Copy this message or share that log when reporting the installation failure.';
  end;
end;
