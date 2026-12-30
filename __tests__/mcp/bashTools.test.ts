/**
 * Tests for the shipped `bash` MCP package (issue #170): foreground run
 * (output/exit code, non-zero exit, timeout kill) and background sessions
 * (start → wait → result, kill a long runner, unknown-session errors).
 */
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { spawn as spawnPty, type IPty } from '@lydell/node-pty';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { itWithRealShell, requireRealShellResult } from '../helpers/childProcessCapability';
import { waitForCalls, waitUntil } from '../helpers/waitFor';

jest.mock('node:child_process', () => {
  const actual = jest.requireActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, spawn: jest.fn(actual.spawn), spawnSync: jest.fn(actual.spawnSync) };
});

jest.mock('@lydell/node-pty', () => ({ spawn: jest.fn() }));

jest.mock('@/backend/services/mcp/config', () => ({
  loadServerRoots: jest.fn(),
}));

import { loadServerRoots } from '@/backend/services/mcp/config';
import {
  bashToolDefinitions,
  bashCallTool as uncheckedBashCallTool,
  _resetBashSessionsForTests,
  _resetBashShellCacheForTests,
  _resolveCommandTimeoutMsForTests,
  _resolveShellPlanForTests,
  encodePowerShellCommand,
  wrapCmdCommand,
} from '../../mcp-servers/bash/src/tools';

const mockedRoots = loadServerRoots as jest.Mock;
const bashCallTool = (...args: Parameters<typeof uncheckedBashCallTool>) =>
  requireRealShellResult(uncheckedBashCallTool(...args));

function text(r: CallToolResult): string {
  const first = r.content[0] as { text: string };
  return first.text;
}
function parse(r: CallToolResult): Record<string, unknown> {
  return JSON.parse(text(r));
}

const isWin = process.platform === 'win32';
const mockedSpawn = spawn as jest.MockedFunction<typeof spawn>;
const mockedSpawnSync = spawnSync as jest.MockedFunction<typeof spawnSync>;
const mockedSpawnPty = spawnPty as jest.MockedFunction<typeof spawnPty>;

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function mockCompletedChild(output: string): void {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    stdin: new PassThrough(),
    pid: 12345,
    killed: false,
  }) as unknown as ChildProcess;

  mockedSpawn.mockImplementationOnce((() => {
    setImmediate(() => {
      stdout.end(output);
      stderr.end();
      child.emit('close', 0);
    });
    return child;
  }) as typeof spawn);
}

/** A child the test drives itself: it writes to stdout/stderr and emits close when it wants. */
type DrivenChild = ChildProcess & { stdout: PassThrough; stderr: PassThrough };

function mockNeverClosingChild(): DrivenChild {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    stdin: new PassThrough(),
    pid: undefined,
    killed: false,
  }) as unknown as DrivenChild;
  mockedSpawn.mockImplementationOnce((() => child) as typeof spawn);
  return child;
}

async function withResolvedPowerShell(
  commandName: 'pwsh' | 'powershell',
  run: (executable: string) => Promise<void>,
): Promise<void> {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), `flujo-${commandName}-`));
  const executable = path.join(tempDir, isWin ? `${commandName}.EXE` : commandName);
  const originalPath = process.env.PATH;
  const originalWinPath = process.env.Path;
  const originalPathExt = process.env.PATHEXT;
  await fsp.writeFile(executable, 'test executable placeholder');
  process.env.PATH = tempDir;
  process.env.Path = tempDir;
  if (isWin) process.env.PATHEXT = '.EXE';
  _resetBashShellCacheForTests();

  try {
    await run(executable);
  } finally {
    restoreEnv('PATH', originalPath);
    restoreEnv('Path', originalWinPath);
    restoreEnv('PATHEXT', originalPathExt);
    _resetBashShellCacheForTests();
    await fsp.rm(tempDir, {
      recursive: true,
      force: true,
      // Windows antivirus/indexing can briefly retain an executable handle.
      maxRetries: 5,
      retryDelay: 100,
    });
  }
}

async function withResolvedPwsh(run: (executable: string) => Promise<void>): Promise<void> {
  return withResolvedPowerShell('pwsh', run);
}

beforeEach(async () => {
  const { getDataDir } = await import('@/utils/paths');
  mockedRoots.mockResolvedValue([getDataDir()]);
});

afterEach(async () => {
  await _resetBashSessionsForTests();
  _resetBashShellCacheForTests();
  mockedSpawn.mockClear();
  mockedSpawnSync.mockClear();
  mockedSpawnPty.mockReset();
  mockedRoots.mockReset();
});

describe('bash tool definitions', () => {
  it('exposes foreground, background, and PTY terminal tools with correct app visibility', () => {
    const tools = bashToolDefinitions();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'run', 'start', 'status', 'wait', 'sleep', 'write_stdin', 'kill', 'list_sessions',
        'open_terminal', 'terminal_read', 'terminal_write', 'terminal_resize', 'terminal_close', 'terminal_list',
      ])
    );
    expect(tools.find((tool) => tool.name === 'open_terminal')?._meta).toEqual({
      ui: { resourceUri: 'ui://bash/terminal', visibility: ['model', 'app'] },
    });
    for (const name of ['terminal_read', 'terminal_write', 'terminal_resize', 'terminal_close', 'terminal_list']) {
      expect(tools.find((tool) => tool.name === name)?._meta).toEqual({
        ui: { resourceUri: 'ui://bash/terminal', visibility: ['app'] },
      });
    }
    expect(tools.find((tool) => tool.name === 'start')?._meta).toBeUndefined();
    const run = tools.find((tool) => tool.name === 'run');
    expect(run?.description).toContain('keeps running in the background and the call returns its sessionId');
    expect(run?.inputSchema.properties?.yieldAfter).toEqual(expect.objectContaining({
      description: expect.stringContaining('-1 waits until it ends'),
    }));
    expect(run?.inputSchema.properties?.shell).toEqual(expect.objectContaining({
      enum: ['default', 'pwsh', 'powershell', 'bash', 'cmd'],
    }));
    expect(run?.inputSchema.properties?.timeout).toEqual(expect.objectContaining({
      description: expect.stringContaining('-1 disables it'),
    }));
    const wait = tools.find((tool) => tool.name === 'wait');
    expect(wait?.inputSchema.properties?.output).toEqual(expect.objectContaining({
      enum: ['delta', 'full', 'none'],
    }));
    expect(tools.find((tool) => tool.name === 'sleep')?.inputSchema).toEqual(expect.objectContaining({
      required: ['seconds'],
    }));
    expect(tools.find((tool) => tool.name === 'write_stdin')?.inputSchema.properties?.bomPolicy)
      .toEqual(expect.objectContaining({
        enum: ['preserve', 'strip-leading'],
      }));
  });

  it('allows multi-hour and explicitly unbounded foreground timeouts', () => {
    expect(_resolveCommandTimeoutMsForTests(301)).toBe(301_000);
    expect(_resolveCommandTimeoutMsForTests(3_600)).toBe(3_600_000);
    expect(_resolveCommandTimeoutMsForTests(-1)).toBeUndefined();
  });
});

describe('bash run (foreground)', () => {
  itWithRealShell('runs a command and returns its output + exit code', async () => {
    const r = await bashCallTool('run', { command: 'echo hello-bash' });
    expect(r.isError).toBeUndefined();
    const out = parse(r);
    expect(out.output as string).toContain('hello-bash');
    expect(out.exitCode).toBe(0);
  });

  itWithRealShell('reports a non-zero exit as an error result', async () => {
    const r = await bashCallTool('run', { command: 'exit 3' });
    expect(r.isError).toBe(true);
    expect(parse(r).exitCode).toBe(3);
  });

  it('requires a command', async () => {
    const r = await bashCallTool('run', {});
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('command');
  });

  itWithRealShell('kills a command that exceeds the timeout', async () => {
    // NOTE: no `> NUL` here — that is cmd redirection syntax and fails instantly
    // under PowerShell (exactly the dialect trap issue #364 is about).
    const command = isWin ? 'ping -n 6 127.0.0.1' : 'sleep 5';
    const r = await bashCallTool('run', { command, timeout: 1 });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain('timedOut');
  }, 20000);

  (isWin ? it.skip : itWithRealShell)('also ends a program that ignores the stop signal and outlives the shell', async () => {
    const command = `trap '' TERM; sleep 60 </dev/null >/dev/null 2>&1 & trap - TERM; echo "left $!"; sleep 60`;
    const r = await bashCallTool('run', { command, timeout: 1 });
    const left = /left (\d+)/.exec(parse(r).output as string)?.[1];
    expect(left).toBeDefined();
    const state = () => spawnSync('ps', ['-o', 'stat=', '-p', left!], { encoding: 'utf8' }).stdout.trim();
    await waitUntil(() => !state() || state().startsWith('Z'), { waitingFor: 'the program the shell left behind to end' });
  }, 20000);

  itWithRealShell('normalizes CRLF to LF when requested', async () => {
    const r = await bashCallTool('run', { command: 'echo hi', normalizeNewlines: true });
    expect(text(r)).not.toContain('\r');
  });

  itWithRealShell('makes the ripgrep bundled with the Codex dependency available on PATH', async () => {
    const r = await bashCallTool('run', { command: 'rg --version' });
    expect(r.isError).toBeUndefined();
    expect(parse(r).output as string).toMatch(/^ripgrep \d+/);
  });

});

describe('bash shell selection (issues #225, #327)', () => {
  it('runs an explicit Windows PowerShell request directly', async () => {
    await withResolvedPowerShell('powershell', async (executable) => {
      mockCompletedChild('powershell-foreground-marker');
      const command = "Write-Output 'powershell-foreground-marker'";
      const r = await bashCallTool('run', { command, shell: 'powershell' });

      expect(r.isError).toBeUndefined();
      expect(parse(r)).toEqual(expect.objectContaining({
        shell: 'powershell',
        exitCode: 0,
        output: 'powershell-foreground-marker',
      }));
      expect(mockedSpawn).toHaveBeenCalledWith(
        executable,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(command)],
        expect.objectContaining({ shell: false })
      );
    });
  });

  it('runs an explicit foreground pwsh request directly with PowerShell arguments', async () => {
    await withResolvedPwsh(async (executable) => {
      mockCompletedChild('pwsh-foreground-marker');
      const command = "$value = 'a|b&c;d \"quoted\"'; Write-Output $value";
      const r = await bashCallTool('run', { command, shell: 'pwsh' });

      expect(r.isError).toBeUndefined();
      expect(parse(r)).toEqual(expect.objectContaining({
        shell: 'pwsh',
        exitCode: 0,
        output: 'pwsh-foreground-marker',
      }));
      expect(mockedSpawn).toHaveBeenCalledWith(
        executable,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(command)],
        expect.objectContaining({ shell: false })
      );
    });
  });

  it('retains an explicit pwsh request when starting a background session', async () => {
    await withResolvedPwsh(async (executable) => {
      mockCompletedChild('pwsh-background-marker');
      const command = "Write-Output 'pwsh-background-marker'";
      const startedResult = await bashCallTool('start', { command, shell: 'pwsh' });
      const started = parse(startedResult);

      expect(startedResult.isError).toBeUndefined();
      expect(started.shell).toBe('pwsh');
      expect(started.sessionId).toBeTruthy();
      expect(mockedSpawn).toHaveBeenCalledWith(
        executable,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(command)],
        expect.objectContaining({ shell: false })
      );

      const waited = parse(await bashCallTool('wait', {
        sessionId: started.sessionId as string,
        timeout: 10,
      }));
      expect(waited.running).toBe(false);
      expect(waited.output).toBe('pwsh-background-marker');
    });
  });

  it('says with each answer whether a command of the caller goes on', async () => {
    const goesOn = (answer: Awaited<ReturnType<typeof bashCallTool>>) => (answer._meta?.flujo as { running?: boolean } | undefined)?.running;
    const started = await bashCallTool('start', { command: 'node -e "setInterval(() => {}, 1000)"' }, undefined, 'run:one');
    expect(goesOn(started)).toBe(true);
    expect(goesOn(await bashCallTool('list_sessions', {}, undefined, 'run:one'))).toBe(true);
    expect(goesOn(await bashCallTool('list_sessions', {}, undefined, 'run:other'))).toBeUndefined();
    expect(goesOn(await bashCallTool('release_owner', {}, undefined, 'run:one'))).toBeUndefined();
  });

  it('rejects a noncanonical foreground shell before starting a child process', async () => {
    const r = await bashCallTool('run', {
      command: 'echo must-not-run',
      shell: 'PWSH',
    });

    expect(r.isError).toBe(true);
    expect(parse(r)).toEqual(expect.objectContaining({
      error: expect.stringContaining('Invalid shell request'),
      requestedShell: 'PWSH',
    }));
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  it('rejects a non-string background shell before starting a child process', async () => {
    const r = await bashCallTool('start', {
      command: 'echo must-not-run',
      shell: 42,
    });

    expect(r.isError).toBe(true);
    expect(parse(r)).toEqual(expect.objectContaining({
      error: expect.stringContaining('Invalid shell request'),
      requestedShell: 42,
    }));
    expect(parse(r).sessionId).toBeUndefined();
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  itWithRealShell('resolves "bash" to a real bash executable exposing unix utilities, when one is installed', async () => {
    const r = await bashCallTool('run', { command: 'echo bash-test | grep -q bash-test && echo found', shell: 'bash' });
    const out = parse(r);
    if (r.isError) return; // No bash install found on this machine at all — nothing to assert.
    expect(out.shell).toBe('bash');
    expect(out.output as string).toContain('found');
  });

  it('prefers Git Bash over the Windows WSL bash launcher', async () => {
    if (!isWin) return;
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-git-bash-'));
    const gitBash = path.join(tempDir, 'Git', 'bin', 'bash.exe');
    const fakeSystemRoot = path.join(tempDir, 'Windows');
    const wslBash = path.join(fakeSystemRoot, 'System32', 'bash.exe');
    const originalPath = process.env.PATH;
    const originalProgramFiles = process.env.ProgramFiles;
    const originalSystemRoot = process.env.SystemRoot;
    const originalPathExt = process.env.PATHEXT;
    await fsp.mkdir(path.dirname(gitBash), { recursive: true });
    await fsp.mkdir(path.dirname(wslBash), { recursive: true });
    await Promise.all([
      fsp.writeFile(gitBash, 'git bash placeholder'),
      fsp.writeFile(wslBash, 'wsl launcher placeholder'),
    ]);
    process.env.ProgramFiles = tempDir;
    process.env.SystemRoot = fakeSystemRoot;
    process.env.PATH = path.dirname(wslBash);
    process.env.PATHEXT = '.EXE';
    try {
      _resetBashShellCacheForTests();
      const info = parse(await bashCallTool('shell_info', {}));
      const reportedBash = (info.shells as Array<{ shell: string; path: string | null }>)
        .find((entry) => entry.shell === 'bash');

      mockCompletedChild('git-bash-marker');
      const r = await bashCallTool('run', { command: 'printf git-bash-marker', shell: 'bash' });
      const foreground = parse(r);
      expect(r.isError).toBeUndefined();
      expect(foreground).toEqual(expect.objectContaining({
        shell: 'bash',
        shellPath: gitBash,
      }));
      expect(reportedBash?.path).toBe(gitBash);
      expect(_resolveShellPlanForTests('', 'bash', 'pty')).toEqual(expect.objectContaining({
        effectiveShell: 'bash',
        file: gitBash,
      }));

      mockCompletedChild('git-bash-background-marker');
      const background = parse(await bashCallTool('start', {
        command: 'printf git-bash-background-marker',
        shell: 'bash',
      }));
      expect(background.shellPath).toBe(gitBash);
      expect(mockedSpawn).toHaveBeenNthCalledWith(
        1,
        gitBash,
        ['-c', 'printf git-bash-marker'],
        expect.objectContaining({ shell: false }),
      );
      expect(mockedSpawn).toHaveBeenNthCalledWith(
        2,
        gitBash,
        ['-c', 'printf git-bash-background-marker'],
        expect.objectContaining({ shell: false }),
      );
    } finally {
      restoreEnv('PATH', originalPath);
      restoreEnv('ProgramFiles', originalProgramFiles);
      restoreEnv('SystemRoot', originalSystemRoot);
      restoreEnv('PATHEXT', originalPathExt);
      _resetBashShellCacheForTests();
      await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('finds a WindowsApps pwsh alias even when it is absent from PATH', async () => {
    if (!isWin) return;
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-windowsapps-pwsh-'));
    const executable = path.join(tempDir, 'Microsoft', 'WindowsApps', 'pwsh.exe');
    const originalPath = process.env.PATH;
    const originalLocalAppData = process.env.LocalAppData;
    const originalProgramFiles = process.env.ProgramFiles;
    const originalSystemRoot = process.env.SystemRoot;
    const originalWindir = process.env.windir;
    await fsp.mkdir(path.dirname(executable), { recursive: true });
    process.env.PATH = '';
    process.env.LocalAppData = tempDir;
    // Windows PowerShell 5.1 would otherwise be substituted for the missing
    // pwsh (issue #314); hide it so "no PowerShell at all" is really tested.
    process.env.ProgramFiles = tempDir;
    delete process.env.SystemRoot;
    delete process.env.windir;
    try {
      _resetBashShellCacheForTests();
      const unavailable = await bashCallTool('run', {
        command: 'Write-Output must-not-run',
        shell: 'pwsh',
      });
      expect(unavailable.isError).toBe(true);

      await fsp.writeFile(executable, 'pwsh app execution alias placeholder');
      mockCompletedChild('windowsapps-pwsh-marker');
      const r = await bashCallTool('run', { command: 'Write-Output windowsapps-pwsh-marker', shell: 'pwsh' });
      expect(r.isError).toBeUndefined();
      expect(mockedSpawn).toHaveBeenCalledWith(
        executable,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand('Write-Output windowsapps-pwsh-marker')],
        expect.objectContaining({ shell: false }),
      );
    } finally {
      restoreEnv('PATH', originalPath);
      restoreEnv('LocalAppData', originalLocalAppData);
      restoreEnv('ProgramFiles', originalProgramFiles);
      restoreEnv('SystemRoot', originalSystemRoot);
      restoreEnv('windir', originalWindir);
      _resetBashShellCacheForTests();
      await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('restores executable extensions when the inherited PATHEXT is incomplete', async () => {
    if (!isWin) return;
    const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-pathext-pwsh-'));
    const executable = path.join(tempDir, 'pwsh.EXE');
    const originalPath = process.env.PATH;
    const originalPathExt = process.env.PATHEXT;
    await fsp.writeFile(executable, 'pwsh executable placeholder');
    process.env.PATH = tempDir;
    process.env.PATHEXT = '.CPL';
    try {
      _resetBashShellCacheForTests();
      mockCompletedChild('pathext-marker');
      const r = await bashCallTool('run', { command: 'Write-Output pathext-marker', shell: 'pwsh' });
      expect(r.isError).toBeUndefined();
      expect(mockedSpawn.mock.calls[0]?.[0]).toBe(executable);
      const childPathExt = mockedSpawn.mock.calls[0]?.[2]?.env?.PATHEXT;
      expect(childPathExt?.split(';')).toEqual(expect.arrayContaining(['.COM', '.EXE', '.BAT', '.CMD', '.CPL']));
    } finally {
      restoreEnv('PATH', originalPath);
      restoreEnv('PATHEXT', originalPathExt);
      _resetBashShellCacheForTests();
      await fsp.rm(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('uses PowerShell for the Windows default and reports the effective parser', async () => {
    if (!isWin) return;
    await withResolvedPwsh(async (executable) => {
      mockCompletedChild('default-pwsh-marker');
      const command = "Get-Process | Select-Object -First 1 ProcessName";
      const r = await bashCallTool('run', { command });
      expect(parse(r)).toEqual(expect.objectContaining({
        requestedShell: 'default',
        shell: 'pwsh',
      }));
      expect(mockedSpawn).toHaveBeenCalledWith(
        executable,
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encodePowerShellCommand(command)],
        expect.objectContaining({ shell: false }),
      );
    });
  });

  it('passes cmd metacharacters verbatim instead of re-quoting the command', async () => {
    if (!isWin) return;
    mockCompletedChild('cmd-special-marker');
    const command = 'rg -n -i "alpha|beta & gamma" src __tests__';
    const r = await bashCallTool('run', { command, shell: 'cmd' });
    expect(r.isError).toBeUndefined();
    expect(parse(r).shell).toBe('cmd');
    expect(mockedSpawn).toHaveBeenCalledWith(
      expect.stringMatching(/cmd\.exe$/i),
      ['/d', '/s', '/c', wrapCmdCommand(command)],
      expect.objectContaining({
        shell: false,
        windowsVerbatimArguments: true,
      }),
    );
  });

  it('passes explicit command environment variables without shell interpolation', async () => {
    await withResolvedPwsh(async () => {
      mockCompletedChild('env-marker');
      const r = await bashCallTool('run', {
        command: 'Write-Output $env:FLUJO_TEST_MARKER',
        shell: 'pwsh',
        env: { FLUJO_TEST_MARKER: 'value with spaces & | ; "quotes"' },
      });
      expect(r.isError).toBeUndefined();
      const options = mockedSpawn.mock.calls[0]?.[2];
      expect(options?.env).toEqual(expect.objectContaining({
        FLUJO_TEST_MARKER: 'value with spaces & | ; "quotes"',
      }));
    });
  });

  it('preserves essential inherited environment variables case-insensitively', async () => {
    if (!isWin) return;
    const originalLocalAppData = process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA = 'C:\\Flujo Case Sensitive Env Test';
    try {
      await withResolvedPwsh(async () => {
        mockCompletedChild('inherited-env-marker');
        const r = await bashCallTool('run', {
          command: 'Write-Output $env:LOCALAPPDATA',
          shell: 'pwsh',
        });
        expect(r.isError).toBeUndefined();
        const env = mockedSpawn.mock.calls[0]?.[2]?.env ?? {};
        const inherited = Object.entries(env).find(([key]) => key.toLowerCase() === 'localappdata');
        expect(inherited?.[1]).toBe('C:\\Flujo Case Sensitive Env Test');
      });
    } finally {
      restoreEnv('LOCALAPPDATA', originalLocalAppData);
    }
  });

  it('rejects malformed command environment variables before spawning', async () => {
    const r = await bashCallTool('run', {
      command: 'echo must-not-run',
      env: { VALID: 42 },
    });
    expect(r.isError).toBe(true);
    expect(parse(r).error).toContain('must be a string');
    expect(mockedSpawn).not.toHaveBeenCalled();
  });

  it('settles at the timeout even when the child never emits close', async () => {
    await withResolvedPwsh(async () => {
      mockNeverClosingChild();
      const r = await bashCallTool('run', {
        command: 'never-closes',
        shell: 'pwsh',
        timeout: 0.01,
      });
      expect(r.isError).toBe(true);
      expect(parse(r)).toEqual(expect.objectContaining({
        timedOut: true,
        exitCode: null,
      }));
    });
  });

  it('forwards output chunks as progress and settles promptly on cancellation', async () => {
    await withResolvedPwsh(async () => {
      const progress = jest.fn();
      mockCompletedChild('streamed-marker');
      const completed = await bashCallTool(
        'run',
        { command: 'stream-output', shell: 'pwsh' },
        undefined,
        undefined,
        { onProgress: progress },
      );
      await Promise.resolve();
      expect(completed.isError).toBeUndefined();
      expect(progress).toHaveBeenCalledWith(expect.objectContaining({
        message: 'streamed-marker',
      }));

      mockNeverClosingChild();
      const controller = new AbortController();
      const pending = bashCallTool(
        'run',
        { command: 'cancel-me', shell: 'pwsh', timeout: 60 },
        undefined,
        undefined,
        { signal: controller.signal },
      );
      await waitForCalls(mockedSpawn, 2);
      expect(mockedSpawn.mock.calls).toHaveLength(2);
      controller.abort();
      const cancelled = await pending;
      expect(cancelled.isError).toBe(true);
      expect(parse(cancelled).cancelled).toBe(true);
    });
  });

  it('emits strictly increasing MCP progress values across a large output burst', async () => {
    await withResolvedPwsh(async () => {
      const progress = jest.fn();
      mockCompletedChild('x'.repeat(9_000));
      const completed = await bashCallTool(
        'run',
        { command: 'stream-large-output', shell: 'pwsh' },
        undefined,
        undefined,
        { onProgress: progress },
      );
      expect(completed.isError).toBeUndefined();
      const values = progress.mock.calls.map(([update]) => update.progress as number);
      expect(values.length).toBeGreaterThan(1);
      for (let i = 1; i < values.length; i += 1) {
        expect(values[i]).toBeGreaterThan(values[i - 1]);
      }
    });
  });

  it('returns an explicit error without executing when the requested shell is unavailable', async () => {
    const originalPath = process.env.PATH;
    const originalWinPath = process.env.Path;
    const originalProgramFiles = process.env.ProgramFiles;
    const originalProgramFilesX86 = process.env['ProgramFiles(x86)'];
    const originalLocalAppData = process.env.LocalAppData;
    process.env.PATH = '';
    process.env.Path = '';
    process.env.ProgramFiles = '';
    delete process.env['ProgramFiles(x86)'];
    process.env.LocalAppData = '';
    try {
      _resetBashShellCacheForTests();
      const r = await bashCallTool('run', { command: 'echo must-not-run', shell: 'bash' });
      const out = parse(r);
      expect(r.isError).toBe(true);
      expect(out.shell).toBe('bash');
      expect(out.error).toContain('could not be resolved');
      expect(out.output).toBeUndefined();
    } finally {
      process.env.PATH = originalPath;
      process.env.Path = originalWinPath;
      process.env.ProgramFiles = originalProgramFiles;
      if (originalProgramFilesX86 !== undefined) process.env['ProgramFiles(x86)'] = originalProgramFilesX86;
      process.env.LocalAppData = originalLocalAppData;
    }
  });

  it('rejects an unavailable explicit shell for background execution', async () => {
    const originalPath = process.env.PATH;
    const originalWinPath = process.env.Path;
    const originalProgramFiles = process.env.ProgramFiles;
    const originalLocalAppData = process.env.LocalAppData;
    const originalSystemRoot = process.env.SystemRoot;
    const originalWindir = process.env.windir;
    process.env.PATH = '';
    process.env.Path = '';
    process.env.ProgramFiles = '';
    process.env.LocalAppData = '';
    // No pwsh AND no Windows PowerShell 5.1: the request must fail rather than
    // be substituted (issue #314).
    delete process.env.SystemRoot;
    delete process.env.windir;
    try {
      _resetBashShellCacheForTests();
      const r = await bashCallTool('start', { command: 'echo must-not-run', shell: 'pwsh' });
      const out = parse(r);
      expect(r.isError).toBe(true);
      expect(out.shell).toBe('pwsh');
      expect(out.sessionId).toBeUndefined();
    } finally {
      restoreEnv('PATH', originalPath);
      restoreEnv('Path', originalWinPath);
      restoreEnv('ProgramFiles', originalProgramFiles);
      restoreEnv('LocalAppData', originalLocalAppData);
      restoreEnv('SystemRoot', originalSystemRoot);
      restoreEnv('windir', originalWindir);
    }
  });

});

describe('bash sleep (fixed duration)', () => {
  it('waits for the requested fixed duration and reports elapsed time', async () => {
    const startedAt = Date.now();
    const result = parse(await bashCallTool('sleep', { seconds: 0.05 }));
    const wallElapsed = Date.now() - startedAt;

    expect(result).toEqual(expect.objectContaining({
      slept: true,
      requestedSeconds: 0.05,
    }));
    expect(result.elapsedMs as number).toBeGreaterThanOrEqual(35);
    expect(wallElapsed).toBeGreaterThanOrEqual(35);
  });

  it('rejects invalid durations instead of silently substituting a default', async () => {
    expect((await bashCallTool('sleep', { seconds: 0 })).isError).toBe(true);
    expect((await bashCallTool('sleep', { seconds: Number.NaN })).isError).toBe(true);
    expect((await bashCallTool('sleep', {})).isError).toBe(true);
  });

  it('is cancellation-aware', async () => {
    const controller = new AbortController();
    const sleeping = bashCallTool(
      'sleep',
      { seconds: 60 },
      undefined,
      undefined,
      { signal: controller.signal },
    );
    controller.abort();
    const result = await sleeping;
    expect(result.isError).toBe(true);
    expect(parse(result)).toEqual(expect.objectContaining({
      slept: false,
      cancelled: true,
      requestedSeconds: 60,
    }));
  });
});

describe('bash background sessions', () => {
  it.each(['start', 'open_terminal'])('keeps %s sessions distinct with a frozen clock and weak RNG', async (tool) => {
    await withResolvedPwsh(async () => {
      if (tool === 'start') {
        mockCompletedChild('one');
        mockCompletedChild('two');
      }
      mockedSpawnPty.mockImplementation(() => ({
        onData: jest.fn(), onExit: jest.fn(), kill: jest.fn(),
      }) as unknown as IPty);
      const clock = jest.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
      const weakRandom = jest.spyOn(Math, 'random').mockReturnValue(0.5);
      try {
        const first = parse(await bashCallTool(tool, { command: 'fixture', shell: 'pwsh' }, undefined, 'owner-a'));
        const second = parse(await bashCallTool(tool, { command: 'fixture', shell: 'pwsh' }, undefined, 'owner-a'));
        expect(first.sessionId).toEqual(expect.any(String));
        expect(second.sessionId).toEqual(expect.any(String));
        expect(first.sessionId).not.toBe(second.sessionId);
        const listTool = tool === 'start' ? 'list_sessions' : 'terminal_list';
        const controlTool = tool === 'start' ? 'status' : 'terminal_read';
        expect(parse(await bashCallTool(listTool, {}, undefined, 'owner-a')).sessions).toHaveLength(2);
        expect((await bashCallTool(controlTool, { sessionId: first.sessionId }, undefined, 'owner-b')).isError)
          .toBe(true);
      } finally {
        clock.mockRestore();
        weakRandom.mockRestore();
      }
    });
  });

  it('starts multiple independent sessions in parallel', async () => {
    mockCompletedChild('parallel-one');
    mockCompletedChild('parallel-two');
    mockCompletedChild('parallel-three');
    const started = await Promise.all(
      ['one', 'two', 'three'].map(async (marker) =>
        parse(await bashCallTool('start', { command: `echo ${marker}` }))
      ),
    );
    expect(new Set(started.map((entry) => entry.sessionId))).toHaveProperty('size', 3);
    const listed = parse(await bashCallTool('list_sessions', {}));
    expect(listed.sessions).toHaveLength(3);
  });

  it('preserves stdin BOMs by default and strips exactly one leading BOM on request', async () => {
    const child = mockNeverClosingChild();
    const chunks: Buffer[] = [];
    child.stdin?.on('data', (chunk) => chunks.push(Buffer.from(chunk)));

    const started = parse(await bashCallTool('start', { command: 'stdin-bom-fixture' }));
    const sessionId = started.sessionId as string;
    const preserved = parse(await bashCallTool('write_stdin', {
      sessionId,
      data: '\uFEFFalpha\uFEFF',
      newline: false,
    }));
    const stripped = parse(await bashCallTool('write_stdin', {
      sessionId,
      data: '\uFEFFbeta\uFEFF',
      bomPolicy: 'strip-leading',
    }));

    expect(preserved).toEqual(expect.objectContaining({
      written: Buffer.byteLength('\uFEFFalpha\uFEFF', 'utf8'),
      bomPolicy: 'preserve',
    }));
    expect(stripped).toEqual(expect.objectContaining({
      written: Buffer.byteLength('beta\uFEFF\n', 'utf8'),
      bomPolicy: 'strip-leading',
    }));
    expect(Buffer.concat(chunks).toString('utf8')).toBe('\uFEFFalpha\uFEFFbeta\uFEFF\n');

    const invalid = await bashCallTool('write_stdin', {
      sessionId,
      data: 'must-not-write',
      bomPolicy: 'automatic',
    });
    expect(invalid.isError).toBe(true);
    expect(parse(invalid).error).toContain('bomPolicy');
    expect(Buffer.concat(chunks).toString('utf8')).toBe('\uFEFFalpha\uFEFFbeta\uFEFF\n');
  });

  itWithRealShell('starts a session, waits for it, and reads the result', async () => {
    const start = parse(await bashCallTool('start', { command: 'echo bg-done' }));
    expect(start.sessionId).toBeTruthy();
    const waited = parse(await bashCallTool('wait', { sessionId: start.sessionId as string, timeout: 10 }));
    expect(waited.running).toBe(false);
    expect(waited.output as string).toContain('bg-done');
    expect(waited).toEqual(expect.objectContaining({
      timedOut: false,
      requestedTimeoutMs: 10_000,
      returnedEarly: true,
    }));
    expect(waited.waitedMs as number).toBeLessThan(10_000);
    expect(waited.remainingSeconds as number).toBeGreaterThan(0);
    expect(waited.hint as string).toContain('call sleep');

    const list = parse(await bashCallTool('list_sessions', {}));
    const ids = (list.sessions as Array<{ sessionId: string }>).map((s) => s.sessionId);
    expect(ids).toContain(start.sessionId);
  }, 20000);

  it('supports full, delta, and no-output wait results', async () => {
    mockCompletedChild('wait-output-marker');
    const started = parse(await bashCallTool('start', { command: 'wait-output' }));
    const sessionId = started.sessionId as string;

    const delta = parse(await bashCallTool('wait', { sessionId, timeout: 10, output: 'delta' }));
    expect(delta).toEqual(expect.objectContaining({
      output: 'wait-output-marker',
      outputMode: 'delta',
      deltaTruncated: false,
    }));

    const nextDelta = parse(await bashCallTool('wait', { sessionId, output: 'delta' }));
    expect(nextDelta.output).toBe('');

    const full = parse(await bashCallTool('wait', { sessionId, output: 'full' }));
    expect(full).toEqual(expect.objectContaining({
      output: 'wait-output-marker',
      outputMode: 'full',
    }));

    const none = parse(await bashCallTool('wait', { sessionId, output: 'none' }));
    expect(none.outputMode).toBe('none');
    expect(none).not.toHaveProperty('output');
  });

  it('rejects an invalid wait output mode', async () => {
    mockCompletedChild('invalid-mode-marker');
    const started = parse(await bashCallTool('start', { command: 'invalid-mode' }));
    const result = await bashCallTool('wait', {
      sessionId: started.sessionId as string,
      output: 'recent',
    });
    expect(result.isError).toBe(true);
    expect(parse(result)).toEqual(expect.objectContaining({
      error: expect.stringContaining('Invalid wait output mode'),
      requestedOutput: 'recent',
    }));
  });

  it('streams background output while wait observes the session', async () => {
    mockCompletedChild('background-progress-marker');
    const started = parse(await bashCallTool('start', { command: 'background-progress' }));
    const progress = jest.fn();
    const waited = await bashCallTool(
      'wait',
      { sessionId: started.sessionId as string, timeout: 10 },
      undefined,
      undefined,
      { onProgress: progress },
    );
    expect(waited.isError).toBeUndefined();
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({
      message: 'background-progress-marker',
    }));
  });

  it('waits without a session until nothing of this caller runs any more, whatever others do', async () => {
    mockNeverClosingChild();
    await bashCallTool('start', { command: 'of-someone-else' }, undefined, 'run:other');
    const child = mockNeverClosingChild();
    await bashCallTool('start', { command: 'mine' }, undefined, 'run:mine');
    const early = await bashCallTool('wait', { timeout: 0.02 }, undefined, 'run:mine');
    expect(parse(early)).toMatchObject({ running: true, sessionsRunning: 1 });
    expect(early._meta).toEqual({ flujo: { running: true } });
    const waited = bashCallTool('wait', { timeout: -1 }, undefined, 'run:mine');
    child.emit('close', 0);
    expect(parse(await waited)).toMatchObject({ running: false, sessionsRunning: 0 });
    expect((await waited)._meta).toBeUndefined();
  });

  it('reports when a finite wait uses its full timeout', async () => {
    mockNeverClosingChild();
    const started = parse(await bashCallTool('start', { command: 'background-keeps-running' }));
    const waited = parse(await bashCallTool('wait', {
      sessionId: started.sessionId as string,
      timeout: 0.02,
    }));
    expect(waited).toEqual(expect.objectContaining({
      running: true,
      timedOut: true,
      requestedTimeoutMs: 20,
      returnedEarly: false,
    }));
    expect(waited.waitedMs as number).toBeGreaterThanOrEqual(10);
    expect(waited.hint).toBeUndefined();
  });

  it('waits for delayed child closure before reporting kill success', async () => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdout,
      stderr,
      stdin: new PassThrough(),
      pid: 54321,
      killed: false,
    }) as unknown as ChildProcess;
    mockedSpawn.mockImplementationOnce((() => child) as typeof spawn);

    const start = parse(await bashCallTool('start', { command: 'delayed-close' }));
    if (isWin) mockedSpawnSync.mockReturnValueOnce({
      pid: 1,
      output: [null, Buffer.alloc(0), Buffer.alloc(0)],
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
      status: 0,
      signal: null,
    } as never);
    // The close-event contract applies on both platforms. Keep the synthetic
    // PID away from real POSIX process groups instead of skipping that branch:
    // the fake group stays alive until the test says its last member is gone.
    let groupAlive = true;
    const killSignal = jest.spyOn(process, 'kill').mockImplementation(((_pid: number, signal?: string | number) => {
      if (signal === 0 && !groupAlive) throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' });
      return true;
    }) as typeof process.kill);
    try {
      let settled = false;
      const killing = bashCallTool('kill', { sessionId: start.sessionId as string });
      void killing.then(() => { settled = true; });
      await Promise.resolve();

      if (isWin) {
        expect(mockedSpawnSync).toHaveBeenCalledWith(
          'taskkill',
          ['/pid', '54321', '/T', '/F'],
          expect.objectContaining({ windowsHide: true }),
        );
      } else {
        expect(killSignal).toHaveBeenCalledWith(-54321, 'SIGTERM');
      }
      expect(settled).toBe(false);
      expect(parse(await bashCallTool('status', { sessionId: start.sessionId as string })).running).toBe(true);

      child.emit('close', null);
      if (!isWin) {
        const groupProbes = () => killSignal.mock.calls.filter(([pid, signal]) => pid === -54321 && signal === 0).length;
        await waitUntil(() => groupProbes() >= 2, { waitingFor: 'the kill to look at the process group again' });
        expect(settled).toBe(false);
      }
      groupAlive = false;
      const killed = parse(await killing);
      expect(killed).toEqual(expect.objectContaining({ killed: true, running: false }));
      expect(parse(await bashCallTool('wait', {
        sessionId: start.sessionId as string,
        timeout: 0.01,
      })).running).toBe(false);
    } finally {
      child.emit('close', null);
      killSignal.mockRestore();
    }
  });

  itWithRealShell('kills a long-running background session', async () => {
    const command = isWin ? 'ping -n 30 127.0.0.1 > NUL' : 'sleep 30';
    const start = parse(await bashCallTool('start', { command }));
    const killed = parse(await bashCallTool('kill', { sessionId: start.sessionId as string }));
    expect(killed).toEqual(expect.objectContaining({ killed: true, running: false }));
    const waited = parse(await bashCallTool('wait', { sessionId: start.sessionId as string, timeout: 10 }));
    expect(waited.running).toBe(false);
  }, 25000);

  it('cancels a wait call without killing or orphaning the background session', async () => {
    mockNeverClosingChild();
    const started = parse(await bashCallTool('start', { command: 'background-stays-running' }));
    const controller = new AbortController();
    const waiting = bashCallTool(
      'wait',
      { sessionId: started.sessionId as string, timeout: 60 },
      undefined,
      undefined,
      { signal: controller.signal },
    );
    controller.abort();
    const cancelled = await waiting;
    expect(cancelled.isError).toBe(true);
    expect(parse(cancelled)).toEqual(expect.objectContaining({
      cancelled: true,
      running: true,
    }));
  });

  itWithRealShell('isolates session visibility and controls by host-derived owner scope', async () => {
    const ownerA = 'conversation:alpha';
    const ownerB = 'conversation:beta';
    const started = parse(await bashCallTool('start', { command: 'echo scoped' }, undefined, ownerA));
    const sessionId = started.sessionId as string;

    const denied = await bashCallTool('status', { sessionId }, undefined, ownerB);
    expect(denied.isError).toBe(true);
    expect(text(denied)).toContain('No background session');

    const listA = parse(await bashCallTool('list_sessions', {}, undefined, ownerA));
    const listB = parse(await bashCallTool('list_sessions', {}, undefined, ownerB));
    expect(listA.sessions).toEqual(expect.arrayContaining([expect.objectContaining({ sessionId })]));
    expect(listB.sessions).toEqual([]);

    const waited = parse(await bashCallTool('wait', { sessionId, timeout: 10 }, undefined, ownerA));
    expect(waited.output as string).toContain('scoped');
  }, 20000);

  it('errors on an unknown session id', async () => {
    const r = await bashCallTool('status', { sessionId: 'does-not-exist' });
    expect(r.isError).toBe(true);
  });
});

describe('bash run hands a long command back to its caller', () => {
  const owner = 'run:yield-test';
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  it('returns the output so far and a session the caller can wait on, while the command keeps running', async () => {
    await withResolvedPwsh(async () => {
      const child = mockNeverClosingChild();
      const pending = bashCallTool('run', { command: 'long-build', shell: 'pwsh', yieldAfter: 0.05 }, undefined, owner);
      child.stdout?.write('step 1\n');
      const handed = await pending;
      const result = parse(handed);

      expect(handed.isError).toBeUndefined();
      expect(result).toEqual(expect.objectContaining({ running: true, output: 'step 1\n' }));
      expect(String(result.sessionId)).toMatch(/^bash-/);
      expect(String(result.hint)).toContain('Call wait with this sessionId');

      child.stdout?.write('step 2\n');
      await flush();
      child.emit('close', 0);
      const waited = parse(await bashCallTool('wait', { sessionId: result.sessionId as string, output: 'delta', timeout: 5 }, undefined, owner));
      expect(waited).toEqual(expect.objectContaining({ running: false, exitCode: 0, output: 'step 2\n' }));
      expect(parse(await bashCallTool('status', { sessionId: result.sessionId as string }, undefined, owner)).output).toBe('step 1\nstep 2\n');
    });
  });

  it('only the caller that ran it can reach the session', async () => {
    await withResolvedPwsh(async () => {
      const child = mockNeverClosingChild();
      const result = parse(await bashCallTool('run', { command: 'long-build', shell: 'pwsh', yieldAfter: 0.05 }, undefined, owner));
      const other = await bashCallTool('status', { sessionId: result.sessionId as string }, undefined, 'run:someone-else');
      expect(other.isError).toBe(true);
      child.emit('close', 0);
    });
  });

  it('answers in one call when the command ends before the hand-back time', async () => {
    await withResolvedPwsh(async () => {
      mockCompletedChild('quick');
      const result = parse(await bashCallTool('run', { command: 'quick', shell: 'pwsh', yieldAfter: 30 }, undefined, owner));
      expect(result).toEqual(expect.objectContaining({ exitCode: 0, output: 'quick' }));
      expect(result.sessionId).toBeUndefined();
    });
  });

  it('waits until the end with yieldAfter -1', async () => {
    await withResolvedPwsh(async () => {
      const child = mockNeverClosingChild();
      const pending = bashCallTool('run', { command: 'long-build', shell: 'pwsh', yieldAfter: -1 }, undefined, owner);
      setTimeout(() => {
        child.stdout?.end('done');
        child.stderr?.end();
        setTimeout(() => child.emit('close', 0), 10);
      }, 150);
      const result = parse(await pending);
      expect(result).toEqual(expect.objectContaining({ exitCode: 0, output: 'done' }));
      expect(result.running).toBeUndefined();
    });
  });

  it('keeps the command\'s own timeout after handing back', async () => {
    await withResolvedPwsh(async () => {
      mockNeverClosingChild();
      const result = parse(await bashCallTool('run', { command: 'hangs', shell: 'pwsh', yieldAfter: 0.05, timeout: 0.2 }, undefined, owner));
      expect(result).toEqual(expect.objectContaining({ running: true, timeoutMs: 200 }));
      expect(String(result.hint)).toContain('still killed after its 0.2s timeout');
      const output = async () => String(parse(await bashCallTool('status', { sessionId: result.sessionId as string }, undefined, owner)).output);
      await waitUntil(async () => (await output()).includes('[killed after 0.2s timeout]'), { waitingFor: 'the timeout to kill the handed-back command' });
    });
  });

  itWithRealShell('hands back a real running command, which then finishes on its own', async () => {
    const handed = await bashCallTool('run', { command: 'echo first; sleep 2; echo second', shell: 'bash', yieldAfter: 0.5, timeout: 30 }, undefined, owner);
    if (handed.isError) return; // No bash install found on this machine at all — nothing to assert.
    const result = parse(handed);
    expect(result).toEqual(expect.objectContaining({ running: true }));
    expect(String(result.output)).toContain('first');
    const waited = parse(await bashCallTool('wait', { sessionId: result.sessionId as string, output: 'delta', timeout: 20 }, undefined, owner));
    expect(waited).toEqual(expect.objectContaining({ running: false, exitCode: 0 }));
    expect(String(waited.output)).toContain('second');
    expect(String(waited.output)).not.toContain('first');
  });

  it('never hands back when the timeout ends the command first', async () => {
    await withResolvedPwsh(async () => {
      mockNeverClosingChild();
      const r = await bashCallTool('run', { command: 'hangs', shell: 'pwsh', yieldAfter: 5, timeout: 0.05 }, undefined, owner);
      expect(r.isError).toBe(true);
      expect(parse(r)).toEqual(expect.objectContaining({ timedOut: true }));
    });
  });
});
