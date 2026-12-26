import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { createStdioTransport, localLaunchFingerprint, resolveStdioLaunch } from '@/backend/services/mcp/connection';
import type { MCPProgramHttpEndpoint, MCPStdioConfig } from '@/shared/types/mcp';
import { runWithWorkspace } from '@/utils/workspace';
import { waitUntil } from '../helpers/waitFor';

const FIXTURE = path.resolve('__tests__/mcp/fixtures/httpToolServer.mjs');
const environmentNames = ['FLUJO_DATA_DIR', 'FLUJO_PARENT_DATA_DIR', 'FLUJO_OWNER_AUTH_FILE', 'FLUJO_MCP_TRUSTED_HOST_FILE',
  'FLUJO_MCP_ISOLATION_FILE', 'FLUJO_WORKER_MODE', 'FLUJO_EXPOSURE_MODE'];
let previous: Record<string, string | undefined>;
let dataRoot: string;
const started: StdioClientTransport[] = [];

beforeEach(async () => {
  previous = Object.fromEntries(environmentNames.map(name => [name, process.env[name]]));
  for (const name of environmentNames) delete process.env[name];
  dataRoot = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-http-tool-')));
  process.env.FLUJO_DATA_DIR = dataRoot;
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
});

afterEach(async () => {
  await Promise.all(started.splice(0).map(transport => transport.close()));
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  await fs.rm(dataRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const OWN_PORT: MCPProgramHttpEndpoint = { url: 'http://localhost:${port}/mcp', type: 'streamable' };

const config = (http: MCPProgramHttpEndpoint, overrides: Partial<MCPStdioConfig> = {}): MCPStdioConfig => ({
  name: 'http-tool', transport: 'stdio', command: 'node', args: [FIXTURE, '--port', '${port}'], http,
  env: {}, disabled: false, rootPath: '', _buildCommand: '', _installCommand: '', ...overrides,
});

const createTransport = (given: MCPStdioConfig) => runWithWorkspace('default-workspace', async () => {
  const transport = await createStdioTransport(given);
  started.push(transport);
  return transport;
});

async function connect(given: MCPStdioConfig) {
  const transport = await createTransport(given);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(transport);
  return { client, transport };
}

const textOf = async (client: Client) => {
  const { content } = await client.callTool({ name: 'where', arguments: {} });
  return (content as Array<{ text: string }>)[0].text;
};

const isRunning = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function occupy(): Promise<{ port: number; free: () => Promise<void> }> {
  const server = createServer(socket => socket.destroy());
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  return { port: (server.address() as AddressInfo).port, free: () => new Promise(resolve => { server.close(() => resolve()); }) };
}

describe('a program FLUJO starts that answers over HTTP', () => {
  it('starts on a port of its own, waits until it answers, and passes calls and notifications on', async () => {
    const given = config(OWN_PORT, { env: { START_DELAY_MS: '1500' } });
    const [first, second] = await Promise.all([connect(given), connect({ ...given, name: 'http-tool-2' })]);
    const changed = jest.fn();
    first.client.setNotificationHandler(ToolListChangedNotificationSchema, changed);

    expect((await first.client.listTools()).tools.map(tool => tool.name)).toEqual(['where', 'quit', 'drop']);
    const [one, two] = await Promise.all([textOf(first.client), textOf(second.client)]);
    expect(one).toMatch(/^port \d+$/);
    expect(one).not.toBe(two);
    // The app says so at every call. What it says before its client listens is lost.
    await waitUntil(async () => { await textOf(first.client); return changed.mock.calls.length > 0; });
  }, 60_000);

  it('speaks the older HTTP kind and takes its port from the environment', async () => {
    const { client } = await connect(config({ url: 'http://127.0.0.1:${env:PORT}/sse', type: 'sse' },
      { args: [FIXTURE, '--sse'], env: { PORT: '${port}' } }));
    await expect(textOf(client)).resolves.toMatch(/^port \d+$/);
  }, 60_000);

  it('sends a key as a header without putting it on the command line', async () => {
    const given = config({ ...OWN_PORT, headers: { Authorization: 'Bearer ${env:NEEDED_HEADER_KEY}' } }, { env: { NEEDED_HEADER_KEY: 'key-1234' } });
    const { client } = await connect(given);
    await expect(textOf(client)).resolves.toMatch(/^port/);
    const launch = await runWithWorkspace('default-workspace', () => resolveStdioLaunch(given));
    expect(JSON.stringify(launch.args)).not.toContain('key-1234');
  }, 60_000);

  it('ends the program and everything it started when the app is stopped, also when FLUJO itself disappears', async () => {
    const pids = async (file: string) => (await fs.readFile(file, 'utf8')).trim().split('\n').map(Number);
    const stoppedFile = path.join(dataRoot, 'stopped');
    const orphanFile = path.join(dataRoot, 'orphan');
    const stopped = await connect(config(OWN_PORT, { env: { PID_FILE: stoppedFile } }));
    await stopped.client.close();
    for (const pid of await pids(stoppedFile)) await waitUntil(() => !isRunning(pid));

    const orphan = await connect(config(OWN_PORT, { env: { PID_FILE: orphanFile } }));
    (orphan.transport as unknown as { _process: { stdin: { destroy(): void } } })._process.stdin.destroy();
    for (const pid of await pids(orphanFile)) await waitUntil(() => !isRunning(pid));
  }, 60_000);

  it('answers a call the program did not survive and closes the connection, so FLUJO starts it again', async () => {
    const { client, transport } = await connect(config(OWN_PORT));
    const closed = new Promise<void>(resolve => { client.onclose = resolve; });
    await expect(client.callTool({ name: 'quit', arguments: {} })).rejects.toThrow();
    await closed;
    expect(transport).toBeDefined();
    const again = await connect(config(OWN_PORT));
    await expect(textOf(again.client)).resolves.toMatch(/^port/);
  }, 60_000);

  it('ends when the stream of the older HTTP kind breaks, so no call waits for a session that is gone', async () => {
    const pidFile = path.join(dataRoot, 'dropped');
    const { client } = await connect(config({ url: 'http://127.0.0.1:${env:PORT}/sse', type: 'sse' },
      { args: [FIXTURE, '--sse'], env: { PORT: '${port}', PID_FILE: pidFile } }));
    const closed = new Promise<void>(resolve => { client.onclose = resolve; });
    await expect(client.callTool({ name: 'drop', arguments: {} })).rejects.toThrow();
    await closed;
    for (const pid of (await fs.readFile(pidFile, 'utf8')).trim().split('\n').map(Number)) await waitUntil(() => !isRunning(pid));
  }, 60_000);

  it('waits for a fixed address another program uses, instead of talking to that program', async () => {
    const other = await occupy();
    const transport = await createTransport(config({ url: `http://127.0.0.1:${other.port}/mcp`, type: 'streamable' }, { args: [FIXTURE, '--port', String(other.port)] }));
    let messages = '';
    transport.stderr?.on('data', chunk => { messages += chunk; });
    const client = new Client({ name: 'test', version: '1.0.0' });
    const connected = client.connect(transport);
    await waitUntil(() => messages.includes(`Another program uses the address 127.0.0.1:${other.port}`));
    await other.free();
    await connected;
    await expect(textOf(client)).resolves.toBe(`port ${other.port}`);
  }, 60_000);

  it('never connects to another computer', async () => {
    const transport = await createTransport(config({ url: 'http://${env:TARGET}:${port}/mcp', type: 'streamable' }, { env: { TARGET: 'example.com' } }));
    let messages = '';
    transport.stderr?.on('data', chunk => { messages += chunk; });
    await expect(new Client({ name: 'test', version: '1.0.0' }).connect(transport)).rejects.toThrow();
    expect(messages).toMatch(/The address example\.com:\d+ is not on this computer\./);
  }, 60_000);

  it('counts the address as part of what the owner approves', () => {
    const elsewhere = config({ ...OWN_PORT, url: 'http://localhost:${port}/other' });
    expect(localLaunchFingerprint(config(OWN_PORT), false)).not.toBe(localLaunchFingerprint(elsewhere, false));
  });
});

it('gives a container a name, so it can be removed when the app stops', () => {
  const script = `import { withContainerName } from ${JSON.stringify(`file://${path.resolve('bin/http-tool-server.mjs').replaceAll('\\', '/').replace(/^(?=[A-Za-z]:)/, '/')}`)};
    console.log(JSON.stringify([withContainerName('/usr/bin/docker', ['run', '-i', '--rm', 'image']), withContainerName('docker.exe', ['run', '--name=mine', 'image']), withContainerName('npx', ['run'])]));`;
  const { stdout } = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  const [named, own, other] = JSON.parse(stdout) as Array<{ args: string[]; container?: string }>;
  expect(named.args).toEqual(['run', '--name', named.container, '-i', '--rm', 'image']);
  expect(named.container).toMatch(/^flujo-[0-9a-f]{12}$/);
  expect(own).toEqual({ args: ['run', '--name=mine', 'image'], container: 'mine' });
  expect(other).toEqual({ args: ['run'] });
});
