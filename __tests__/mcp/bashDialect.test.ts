/**
 * Shell-dialect trap detection, output caps and stream decoding for the built-in
 * `bash` MCP server (issue #364). These are pure helpers: no process is spawned.
 */
import {
  detectDialectMismatch,
  detectInteractiveHangRisk,
  commandUsesPosixChaining,
  createStreamDecoder,
  encodePowerShellCommand,
  normalizePowerShellSource,
  wrapPowerShellCommand,
  wrapCmdCommand,
} from '@/backend/services/mcp/internal/bashTools';

const noneAvailable = () => false;
const allAvailable = () => true;

describe('detectDialectMismatch', () => {
  it('flags && / || under Windows PowerShell 5.1 only', () => {
    const warnings = detectDialectMismatch('git fetch && git status', 'powershell', allAvailable);
    expect(warnings.join(' ')).toMatch(/not statement separators in Windows PowerShell 5\.1/);
    expect(detectDialectMismatch('git fetch && git status', 'pwsh', allAvailable)).toEqual([]);
    expect(detectDialectMismatch('git fetch && git status', 'bash', allAvailable)).toEqual([]);
  });

  it('does not flag operators that only appear inside quoted strings', () => {
    expect(detectDialectMismatch('Write-Output "a && b"', 'powershell', allAvailable)).toEqual([]);
    expect(detectDialectMismatch("echo 'x || y'", 'bash', allAvailable)).toEqual([]);
  });

  it('flags POSIX utilities that are not installed, and stays silent when they are', () => {
    const missing = detectDialectMismatch('ffmpeg -version | head -2', 'powershell', noneAvailable);
    expect(missing.join(' ')).toMatch(/"head" is a POSIX utility/);
    expect(detectDialectMismatch('ffmpeg -version | head -2', 'powershell', allAvailable)).toEqual([]);
  });

  it('warns about missing rg and arbitrary command heads, including pipeline stages', () => {
    const warnings = detectDialectMismatch('rg -n needle . | head -1; custom-tool --version', 'cmd', noneAvailable);
    expect(warnings.join(' ')).toMatch(/"rg" is a POSIX utility/);
    expect(warnings.join(' ')).toMatch(/"head" is a POSIX utility/);
    expect(warnings.join(' ')).toMatch(/"custom-tool" was not found on PATH/);
  });

  it('checks Windows PATHEXT command names without their explicit suffix', () => {
    const available = (name: string) => name === 'gcloud';
    expect(detectDialectMismatch('gcloud.cmd compute instances list', 'cmd', available)).toEqual([]);
    expect(detectDialectMismatch('gcloud.cmd compute instances list', 'powershell', available)).toEqual([]);
  });

  it('does not mistake builtins, assignments, paths, or PowerShell cmdlets for executables', () => {
    expect(detectDialectMismatch('$p="x"; Get-ChildItem .; dir', 'powershell', noneAvailable)).toEqual([]);
  });

  it.each([
    ['& mytool --version', 'mytool'],
    ['& "mytool" --version', 'mytool'],
    ["cd x; &'my tool' --version", 'my tool'],
    ['. mytool one', 'mytool'],
    ['. "mytool" one', 'mytool'],
    ['& { mytool one }', 'mytool'],
  ])('looks at the program PowerShell calls with %s', (command, program) => {
    const looked: string[] = [];
    const has = (name: string) => { looked.push(name); return true; };
    expect(detectDialectMismatch(command, 'pwsh', has)).toEqual([]);
    expect(looked).toEqual([program]);
    expect(detectDialectMismatch(command, 'powershell', noneAvailable)).toEqual([expect.stringContaining(`"${program}" was not found on PATH`)]);
  });

  it.each(['& "C:\\Program Files\\App\\app.exe" one', '. .\\setup.ps1', '& $program one', '& "$folder\\app.exe"', '& { Get-ChildItem }'])(
    'knows nothing against %s', (command) => {
      expect(detectDialectMismatch(command, 'pwsh', noneAvailable)).toEqual([]);
    });

  it('flags backtick substitution and redundant 2>&1 under PowerShell', () => {
    expect(detectDialectMismatch('echo `date`', 'pwsh', allAvailable).join(' '))
      .toMatch(/Backticks are the line-continuation/);
    expect(detectDialectMismatch('ffmpeg -i in.mp4 2>&1', 'pwsh', allAvailable).join(' '))
      .toMatch(/already merges stdout and stderr/);
  });

  it('flags single quotes and command substitution under cmd', () => {
    const warnings = detectDialectMismatch("echo 'hi' && echo $(date)", 'cmd', allAvailable);
    expect(warnings.join(' ')).toMatch(/single quotes/);
    expect(warnings.join(' ')).toMatch(/Command substitution/);
  });

  it('flags PowerShell cmdlets running under a POSIX shell', () => {
    expect(detectDialectMismatch('Get-ChildItem -Recurse', 'bash', allAvailable).join(' '))
      .toMatch(/PowerShell cmdlet/);
  });

  it('produces no warnings for ordinary bash commands', () => {
    for (const command of ['ls -la', 'grep -rn foo src | wc -l', 'node -e "console.log(1)"']) {
      expect(detectDialectMismatch(command, 'bash', allAvailable)).toEqual([]);
    }
  });
});

describe('commandUsesPosixChaining', () => {
  it('ignores chaining inside quotes', () => {
    expect(commandUsesPosixChaining('a && b')).toBe(true);
    expect(commandUsesPosixChaining('echo "a && b"')).toBe(false);
  });

  it('ignores escaped double quotes and preserves operators outside complete spans', () => {
    expect(commandUsesPosixChaining(String.raw`echo "a \" && b"`)).toBe(false);
    expect(commandUsesPosixChaining(String.raw`echo "a \" && b" && next`)).toBe(true);
    expect(commandUsesPosixChaining(`echo 'a || b'\nnext`)).toBe(false);
    expect(commandUsesPosixChaining('echo "unfinished && next')).toBe(true);
    expect(detectDialectMismatch(`echo "it's a literal"`, 'cmd', allAvailable)).toEqual([]);
    expect(detectDialectMismatch(`echo "literal" 'argument'`, 'cmd', allAvailable).join(' '))
      .toMatch(/single quotes/);
  });
});

describe('detectInteractiveHangRisk', () => {
  it('hints at pagers and interactive prompts', () => {
    expect(detectInteractiveHangRisk('git log -5').join(' ')).toMatch(/--no-pager/);
    expect(detectInteractiveHangRisk('git --no-pager log -5')).toEqual([]);
    expect(detectInteractiveHangRisk('cat file | less').join(' ')).toMatch(/interactive pagers/);
    expect(detectInteractiveHangRisk('Get-Process | Format-Table').join(' ')).toMatch(/Out-String/);
  });
});

describe('createStreamDecoder', () => {
  it('decodes UTF-16LE with a BOM under "auto"', () => {
    const decode = createStreamDecoder('auto');
    const buf = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('hello wörld', 'utf16le')]);
    expect(decode(buf)).toBe('hello wörld');
  });

  it('detects BOM-less UTF-16LE from its NUL ratio', () => {
    const decode = createStreamDecoder('auto');
    expect(decode(Buffer.from('ffmpeg version', 'utf16le'))).toBe('ffmpeg version');
  });

  it('keeps plain UTF-8 intact and strips a UTF-8 BOM', () => {
    expect(createStreamDecoder('auto')(Buffer.from('grüße', 'utf8'))).toBe('grüße');
    expect(createStreamDecoder('auto')(Buffer.from('﻿plain', 'utf8'))).toBe('plain');
  });

  it('honours an explicit encoding', () => {
    expect(createStreamDecoder('utf8')(Buffer.from('abc'))).toBe('abc');
  });
});

describe('shell command wrapping', () => {
  it('removes exactly one leading PowerShell source BOM without trimming other characters', () => {
    expect(normalizePowerShellSource('\uFEFF\uFEFF  Write-Output ok')).toBe('\uFEFF  Write-Output ok');
    expect(normalizePowerShellSource('  \uFEFFWrite-Output ok')).toBe('  \uFEFFWrite-Output ok');
  });

  it('encodes the complete PowerShell program as BOM-free UTF-16LE', () => {
    const source = '\uFEFF$value = \'héllo \uFEFF "nested" -c\'; Write-Output $value';
    const bytes = Buffer.from(encodePowerShellCommand(source), 'base64');
    expect([...bytes.subarray(0, 2)]).not.toEqual([0xff, 0xfe]);

    const decoded = bytes.toString('utf16le');
    expect(decoded).toContain("$ErrorActionPreference='Continue'");
    expect(decoded).toContain('$value = \'héllo \uFEFF "nested" -c\'');
    expect(decoded).toContain('Write-Output $value');
    expect(decoded).toContain('exit $(if ($null -ne $LASTEXITCODE)');
    expect(decoded).not.toContain('\n\uFEFF$value');
  });

  it('forces UTF-8, invariant culture and native exit codes for PowerShell', () => {
    const wrapped = wrapPowerShellCommand('ffmpeg -version');
    expect(wrapped).toContain("$ErrorActionPreference='Continue'");
    expect(wrapped).toContain('OutputEncoding');
    expect(wrapped).toContain('InvariantCulture');
    expect(wrapped).toContain('ffmpeg -version');
    expect(wrapped).toContain('exit $(if ($null -ne $LASTEXITCODE)');
  });

  it('forces the UTF-8 code page for cmd', () => {
    expect(wrapCmdCommand('dir')).toBe('chcp 65001>nul & dir');
  });
});
