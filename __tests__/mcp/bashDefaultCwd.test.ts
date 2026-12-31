/**
 * Where a bash call starts when it omits `cwd` (#1494), and how the folders
 * FLUJO sends with one call limit it (#1492). `spawn` is mocked, so no real
 * shell runs: the tests read the folder each command was started in.
 */
import { promises as fsp } from 'fs';
import os from 'os';
import path from 'path';
import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { spawn, type ChildProcess } from 'node:child_process';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

jest.mock('node:child_process', () => {
  const actual = jest.requireActual<typeof import('node:child_process')>('node:child_process');
  return { ...actual, spawn: jest.fn(actual.spawn) };
});

jest.mock('@/backend/services/mcp/config', () => ({
  loadServerRoots: jest.fn(),
}));

import { loadServerRoots } from '@/backend/services/mcp/config';
import { getDataDir } from '@/utils/paths';
import { runWithCallFolders } from '@flujo-ai/mcp-shared';
import {
  bashCallTool,
  _resetBashSessionsForTests,
  _resetBashShellCacheForTests,
} from '../../mcp-servers/bash/src/tools';

const mockedRoots = loadServerRoots as jest.Mock;
const mockedSpawn = spawn as jest.MockedFunction<typeof spawn>;

function payload(result: CallToolResult): Record<string, unknown> {
  return JSON.parse((result.content[0] as { text: string }).text);
}

/** A child that exits at once; the next spawn is answered by it. */
function mockExitingChild(): void {
  mockedSpawn.mockImplementationOnce((() => {
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const child = Object.assign(new EventEmitter(), {
      stdout, stderr, stdin: new PassThrough(), pid: undefined, killed: false,
    }) as unknown as ChildProcess;
    setImmediate(() => {
      stdout.end();
      stderr.end();
      setImmediate(() => child.emit('close', 0));
    });
    return child;
  }) as typeof spawn);
}

function startedIn(): string {
  const options = mockedSpawn.mock.calls.at(-1)?.[2] as { cwd?: string } | undefined;
  return path.resolve(String(options?.cwd));
}

let root: string;

beforeEach(async () => {
  root = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'flujo-bash-default-cwd-')));
  await fsp.mkdir(path.join(root, 'app', 'src'), { recursive: true });
  await fsp.mkdir(path.join(root, 'other'), { recursive: true });
});

afterEach(async () => {
  await _resetBashSessionsForTests();
  _resetBashShellCacheForTests();
  mockedSpawn.mockClear();
  mockedRoots.mockReset();
  await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('no cwd, data dir outside roots (#1494)', () => {
  beforeEach(() => {
    const appRoot = path.join(root, 'app');
    expect(path.relative(appRoot, getDataDir()).startsWith('..')).toBe(true);
    mockedRoots.mockResolvedValue([appRoot]);
  });

  it('runs in the first root instead of failing', async () => {
    mockExitingChild();
    const result = await bashCallTool('run', { command: 'echo hi' });
    expect(payload(result).error).toBeUndefined();
    expect(result.isError).not.toBe(true);
    expect(startedIn()).toBe(path.join(root, 'app'));
  });

  it('resolves a relative cwd from the first root', async () => {
    mockExitingChild();
    const result = await bashCallTool('run', { command: 'echo hi', cwd: 'src' });
    expect(result.isError).not.toBe(true);
    expect(startedIn()).toBe(path.join(root, 'app', 'src'));
  });

  it('starts a background command in the first root too', async () => {
    mockExitingChild();
    const result = await bashCallTool('start', { command: 'echo hi' });
    expect(payload(result).error).toBeUndefined();
    expect(startedIn()).toBe(path.join(root, 'app'));
  });

  it('names the allowed folders when an explicit cwd is outside them', async () => {
    const result = await bashCallTool('run', { command: 'echo hi', cwd: path.join(root, 'other') });
    expect(result.isError).toBe(true);
    expect(String(payload(result).error)).toContain(`Allowed folders: ${path.join(root, 'app')}`);
  });
});

describe('folders sent with one call (#1492)', () => {
  it('limits the call to the folders FLUJO sent', async () => {
    mockedRoots.mockResolvedValue([root]);
    const app = path.join(root, 'app');
    const result = await runWithCallFolders({ projectDir: app, roots: [app] },
      () => bashCallTool('run', { command: 'echo hi', cwd: path.join(root, 'other') }));
    expect(result.isError).toBe(true);
    expect(String(payload(result).error)).toMatch(/outside the configured bash roots/);

    mockExitingChild();
    const inside = await runWithCallFolders({ projectDir: app, roots: [app] },
      () => bashCallTool('run', { command: 'echo hi' }));
    expect(inside.isError).not.toBe(true);
    expect(startedIn()).toBe(app);
  });

  it('keeps a server root that lies inside a folder FLUJO sent', async () => {
    const src = path.join(root, 'app', 'src');
    mockedRoots.mockResolvedValue([src]);
    mockExitingChild();
    const result = await runWithCallFolders({ roots: [path.join(root, 'app')] },
      () => bashCallTool('run', { command: 'echo hi' }));
    expect(result.isError).not.toBe(true);
    expect(startedIn()).toBe(src);
  });

  it('never lets the folders FLUJO sent widen the server roots', async () => {
    const app = path.join(root, 'app');
    mockedRoots.mockResolvedValue([app]);
    const result = await runWithCallFolders({ roots: [path.join(root, 'other')] },
      () => bashCallTool('run', { command: 'echo hi', cwd: path.join(root, 'other') }));
    expect(result.isError).toBe(true);
    expect(String(payload(result).error)).toMatch(/outside the configured bash roots/);
  });
});
