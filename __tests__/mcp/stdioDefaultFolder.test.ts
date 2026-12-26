import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveStdioLaunch } from '@/backend/services/mcp/connection';
import { getWorkspaceDataDir, runWithWorkspace } from '@/utils/workspace';
import type { MCPStdioConfig } from '@/shared/types/mcp';

const environmentNames = ['FLUJO_DATA_DIR', 'FLUJO_PARENT_DATA_DIR', 'FLUJO_OWNER_AUTH_FILE', 'FLUJO_MCP_TRUSTED_HOST_FILE',
  'FLUJO_MCP_ISOLATION_FILE', 'FLUJO_WORKER_MODE', 'FLUJO_EXPOSURE_MODE'];
let previous: Record<string, string | undefined>;
let dataRoot: string;

beforeEach(async () => {
  previous = Object.fromEntries(environmentNames.map(name => [name, process.env[name]]));
  for (const name of environmentNames) delete process.env[name];
  dataRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-stdio-folder-')));
  process.env.FLUJO_DATA_DIR = dataRoot;
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
});

afterEach(async () => {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const config = (overrides: Partial<MCPStdioConfig> = {}): MCPStdioConfig => ({
  name: 'Local echo', transport: 'stdio', command: 'node', args: ['-e', 'process.stdout.write("started")'],
  env: {}, disabled: false, rootPath: '', _buildCommand: '', _installCommand: '', ...overrides,
});

function run(launch: { command: string; args: string[]; cwd: string }): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(launch.command, launch.args, { cwd: launch.cwd, stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.once('error', reject);
    child.once('exit', () => resolve(output));
  });
}

it('a local program saved without a folder starts in its own server folder', async () => {
  const launch = await runWithWorkspace('default-workspace', () => resolveStdioLaunch(config()));
  const expected = path.join(getWorkspaceDataDir('default-workspace'), 'mcp-servers', 'Local echo');
  expect(launch.cwd).toBe(expected);
  expect((await fs.stat(expected)).isDirectory()).toBe(true);
  await expect(run(launch)).resolves.toBe('started');
});

it('a configured folder is used as it is and never created', async () => {
  const configured = path.join(dataRoot, 'chosen-by-the-user');
  const launch = await runWithWorkspace('default-workspace', () => resolveStdioLaunch(config({ rootPath: configured })));
  expect(launch.cwd).toBe(configured);
  await expect(fs.stat(configured)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('a value the person entered reaches the arguments that name it', async () => {
  const { args } = await runWithWorkspace('default-workspace', () => resolveStdioLaunch(config({
    args: ['--repository', '${env:MY_REPOSITORY}', '${env:NOT_THERE}'], env: { MY_REPOSITORY: '/projects/a b' },
  })));
  expect(args).toEqual(['--repository', '/projects/a b', '${env:NOT_THERE}']);
});
