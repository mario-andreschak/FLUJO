/**
 * Tests for the shipped `bash` package's confinement and host environment:
 *  - the `cwd` is confined to the same effective-roots model as `filesystem`
 *    (persisted roots + a FLUJO_BASH_ROOTS / FLUJO_FS_ROOTS hard ceiling), and
 *  - spawned commands inherit the Bash server's complete host environment.
 *
 * The ordinary config loader is mocked so the effective-roots merge can be
 * exercised without a real storage layer.
 */
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { itWithRealShell, requireRealShellResult } from '../helpers/childProcessCapability';

jest.mock('@/backend/services/mcp/config', () => ({
  loadServerRoots: jest.fn(),
}));

import { loadServerRoots } from '@/backend/services/mcp/config';
import { runWithProjectDir } from '@flujo-ai/mcp-shared';
import {
  bashCallTool as uncheckedBashCallTool,
  _resetBashSessionsForTests,
} from '../../mcp-servers/bash/src/tools';

const mockedRoots = loadServerRoots as jest.Mock;
const bashCallTool = (...args: Parameters<typeof uncheckedBashCallTool>) =>
  requireRealShellResult(uncheckedBashCallTool(...args));

function text(r: CallToolResult): string {
  return (r.content[0] as { text: string }).text;
}

/** A command that echoes the seeded secret env var, cross-platform. */
const ECHO_SECRET = process.platform === 'win32' ? 'Write-Output $env:FAKE_SECRET' : 'echo "$FAKE_SECRET"';
const ECHO_PARENT_DATA_DIR = process.platform === 'win32'
  ? 'Write-Output $env:FLUJO_PARENT_DATA_DIR'
  : 'echo "$FLUJO_PARENT_DATA_DIR"';
const ECHO_WORKSPACE = process.platform === 'win32'
  ? 'Write-Output $env:FLUJO_WORKSPACE'
  : 'echo "$FLUJO_WORKSPACE"';
const SECRET = 'super-secret-value-abc123';

describe('bash cwd confinement (issue #175)', () => {
  let dir: string;
  const prevFsEnv = process.env.FLUJO_FS_ROOTS;
  const prevBashEnv = process.env.FLUJO_BASH_ROOTS;

  beforeEach(async () => {
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-bashroots-'));
    delete process.env.FLUJO_FS_ROOTS;
    delete process.env.FLUJO_BASH_ROOTS;
    mockedRoots.mockReset();
  });
  afterEach(async () => {
    await _resetBashSessionsForTests();
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (prevFsEnv === undefined) delete process.env.FLUJO_FS_ROOTS; else process.env.FLUJO_FS_ROOTS = prevFsEnv;
    if (prevBashEnv === undefined) delete process.env.FLUJO_BASH_ROOTS; else process.env.FLUJO_BASH_ROOTS = prevBashEnv;
  });

  itWithRealShell('allows a cwd inside the persisted roots and rejects one outside', async () => {
    mockedRoots.mockResolvedValue([dir]);

    const inside = await bashCallTool('run', { command: 'echo confinement-ok', cwd: dir });
    expect(inside.isError).toBeUndefined();

    const outside = os.tmpdir();
    const r = await bashCallTool('run', { command: 'echo nope', cwd: outside });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/outside/i);
  });

  it('rejects an outside cwd on the background `start` tool too', async () => {
    mockedRoots.mockResolvedValue([dir]);
    const r = await bashCallTool('start', { command: 'echo nope', cwd: os.tmpdir() });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/outside/i);
  });

  it('blocks access when neither env nor persisted roots are set (default deny)', async () => {
    mockedRoots.mockResolvedValue([]);
    const r = await bashCallTool('run', { command: 'echo blocked', cwd: os.tmpdir() });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/outside/i);
  });

  itWithRealShell('keeps FLUJO_BASH_ROOTS as a hard ceiling over persisted roots', async () => {
    process.env.FLUJO_BASH_ROOTS = dir;
    const otherRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-bashother-'));
    try {
      mockedRoots.mockResolvedValue([otherRoot]);
      const escape = await bashCallTool('run', { command: 'echo escape', cwd: otherRoot });
      expect(escape.isError).toBe(true);
      expect(text(escape)).toMatch(/outside/i);

      const inside = await bashCallTool('run', { command: 'echo confinement-ok', cwd: dir });
      expect(inside.isError).toBeUndefined();
    } finally {
      await fsp.rm(otherRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it('honors FLUJO_FS_ROOTS as the ceiling when FLUJO_BASH_ROOTS is unset (closes the bypass)', async () => {
    process.env.FLUJO_FS_ROOTS = dir;
    mockedRoots.mockResolvedValue([]);
    const r = await bashCallTool('run', { command: 'echo nope', cwd: os.tmpdir() });
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/outside/i);
  });
});

describe('bash per-chat project folder', () => {
  let dir: string;
  const PRINT_CWD = process.platform === 'win32' ? '(Get-Location).Path' : 'pwd';
  const normalize = async (value: string) => (await fsp.realpath(value.trim())).toLowerCase();

  beforeEach(async () => {
    mockedRoots.mockReset();
    dir = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-bashproject-')));
    await fsp.mkdir(path.join(dir, 'project', 'src'), { recursive: true });
    mockedRoots.mockResolvedValue([dir]);
  });
  afterEach(async () => {
    await _resetBashSessionsForTests();
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  itWithRealShell('starts in the chat project folder and resolves relative cwd from it', async () => {
    const project = path.join(dir, 'project');
    const plain = await runWithProjectDir(project, () => bashCallTool('run', { command: PRINT_CWD }));
    expect(await normalize((JSON.parse(text(plain)) as { output: string }).output)).toBe(await normalize(project));

    const relative = await runWithProjectDir(project, () => bashCallTool('run', { command: PRINT_CWD, cwd: 'src' }));
    expect(await normalize((JSON.parse(text(relative)) as { output: string }).output)).toBe(await normalize(path.join(project, 'src')));
  });

  it('refuses a project folder outside the roots instead of widening them or running elsewhere', async () => {
    const r = await runWithProjectDir(os.tmpdir(), () => bashCallTool('run', { command: 'echo nope' }));
    expect(r.isError).toBe(true);
    expect(text(r)).toMatch(/outside the folders this server may use/);
  });
});

describe('bash host environment inheritance', () => {
  let dir: string;
  const prevSecret = process.env.FAKE_SECRET;
  const prevParentDataDir = process.env.FLUJO_PARENT_DATA_DIR;
  const prevWorkspace = process.env.FLUJO_WORKSPACE;

  beforeEach(async () => {
    mockedRoots.mockReset();
    dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-bashenv-'));
    mockedRoots.mockResolvedValue([dir]); // allow cwd in temp dir for testing
    process.env.FAKE_SECRET = SECRET;
    process.env.FLUJO_PARENT_DATA_DIR = dir;
    process.env.FLUJO_WORKSPACE = 'bash-owner';
  });
  afterEach(async () => {
    await _resetBashSessionsForTests();
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    if (prevSecret === undefined) delete process.env.FAKE_SECRET; else process.env.FAKE_SECRET = prevSecret;
    if (prevParentDataDir === undefined) delete process.env.FLUJO_PARENT_DATA_DIR; else process.env.FLUJO_PARENT_DATA_DIR = prevParentDataDir;
    if (prevWorkspace === undefined) delete process.env.FLUJO_WORKSPACE; else process.env.FLUJO_WORKSPACE = prevWorkspace;
  });

  itWithRealShell('inherits the complete host environment by default', async () => {
    const r = await bashCallTool('run', { command: ECHO_SECRET, cwd: dir });
    const payload = JSON.parse(text(r)) as { output?: string };
    expect(payload.output ?? '').toContain(SECRET);
  });

  itWithRealShell('passes the non-secret FLUJO root and workspace markers by default', async () => {
    const [parentResult, workspaceResult] = await Promise.all([
      bashCallTool('run', { command: ECHO_PARENT_DATA_DIR, cwd: dir }),
      bashCallTool('run', { command: ECHO_WORKSPACE, cwd: dir }),
    ]);
    const parentPayload = JSON.parse(text(parentResult)) as { output?: string };
    const workspacePayload = JSON.parse(text(workspaceResult)) as { output?: string };
    expect(parentPayload.output ?? '').toContain(dir);
    expect(workspacePayload.output ?? '').toContain('bash-owner');
  });
});
