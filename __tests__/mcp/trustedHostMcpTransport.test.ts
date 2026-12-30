import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StdioClientTransport as V2StdioClientTransport, DEFAULT_INHERITED_ENV_VARS as V2_INHERITED_ENV_VARS } from '@modelcontextprotocol/client/stdio';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { getCurrentWorkspace, getWorkspaceDataDir } from '@/utils/workspace';
import { createStdioTransport } from '@/backend/services/mcp/connection';
import { createNegotiatingTransport, createNegotiatingClient } from '@/backend/services/mcp/negotiatingClient';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { assertMcpIsolationDispatch } from '@/backend/services/mcp/isolation';
import { getManagedTrustedHost } from '@/backend/services/mcp/trustedHost';
import { trustedHostMcpPolicyDigest } from '@/backend/services/security/trustedHostMcp';
import { fingerprintTrustedHostExecutable, fingerprintTrustedHostSource } from './fixtures/trustedHostFingerprint';
import { callTool } from '@/backend/services/mcp/tools';
import { readResource } from '@/backend/services/mcp/resources';
import { getPrompt } from '@/backend/services/mcp/prompts';
import { createRootsListHandler, setNodeRoots, _resetNodeRootsForTests } from '@/backend/services/mcp/roots';
import { resolveGlobalVars } from '@/backend/utils/resolveGlobalVars';
import { getMcpAppRuntimeBrokerSnapshot, revokeMcpAppRuntimeBrokerForServer } from '@/backend/mcpApps/runtimeBroker';
import { PRIVATE_READ_TEST_MS } from '../helpers/privateReadTime';

jest.setTimeout(PRIVATE_READ_TEST_MS);

jest.mock('@/backend/services/mcp/config', () => ({ loadServerConfigs: jest.fn() }));
jest.mock('@/utils/storage/backend', () => ({ loadItem: jest.fn(async () => undefined), saveItem: jest.fn() }));
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(() => { throw new Error('Trusted host dispatch must not access the shared secret store'); }),
  resolveAndDecryptApiKey: jest.fn(async (value: string) => value),
}));

let directory: string;
let fixtureParent: string;
let config: MCPStdioConfig;
let saved: Record<string, string | undefined>;
let grant: { schemaVersion: number; ownerId: string; approvals: Array<{ workspace: string; serverName: string; policyDigest: string; expiresAt: number }> };
const configs = jest.mocked(loadServerConfigs);
function persist() { fs.writeFileSync(process.env.FLUJO_MCP_TRUSTED_HOST_FILE!, JSON.stringify(grant), { mode: 0o600 }); }
function approve(current = config) { grant.approvals[0].policyDigest = trustedHostMcpPolicyDigest(current); persist(); }

beforeEach(() => {
  saved = Object.fromEntries(['FLUJO_DATA_DIR', 'FLUJO_PARENT_DATA_DIR', 'FLUJO_OWNER_AUTH_FILE', 'FLUJO_MCP_TRUSTED_HOST_FILE', 'FLUJO_MCP_ISOLATION_FILE'].map(name => [name, process.env[name]]));
  const parent = process.platform === 'win32' ? process.env.LOCALAPPDATA : os.tmpdir();
  if (!parent || !path.isAbsolute(parent)) throw new Error('A private fixture parent is required.');
  fixtureParent = path.resolve(parent);
  directory = fs.mkdtempSync(path.join(fixtureParent, 'flujo-trusted-transport-'));
  process.env.FLUJO_DATA_DIR = path.join(directory, 'data');
  delete process.env.FLUJO_PARENT_DATA_DIR;
  delete process.env.FLUJO_MCP_ISOLATION_FILE;
  process.env.FLUJO_OWNER_AUTH_FILE = path.join(directory, 'owner.json');
  process.env.FLUJO_MCP_TRUSTED_HOST_FILE = path.join(directory, 'approval.json');
  fs.writeFileSync(process.env.FLUJO_OWNER_AUTH_FILE, JSON.stringify({ schemaVersion: 1, ownerId: 'synthetic-owner', credentials: [] }), { mode: 0o600 });
  const sourceRoot = path.join(getWorkspaceDataDir(), 'mcp-servers', 'fixed');
  fs.mkdirSync(sourceRoot, { recursive: true });
  const command = path.join(sourceRoot, 'synthetic-executable');
  fs.writeFileSync(command, 'never executed; SDK startup is explicitly modeled');
  const env = { APPROVED_TOKEN: 'synthetic-scoped-value', ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows' } : {}) };
  config = { name: 'trusted-fixture', transport: 'stdio', command, args: [], cwd: sourceRoot, disabled: false,
    rootPath: '', roots: [], env, _buildCommand: '', _installCommand: '',
    trustedHost: { schemaVersion: 1, kind: 'trusted-host', privileges: 'owner-account', runtime: 'native', entryPoint: command,
      sourceRoot, sourceDigest: fingerprintTrustedHostSource(sourceRoot), executableDigest: fingerprintTrustedHostExecutable(command), environmentNames: Object.keys(env) } };
  grant = { schemaVersion: 1, ownerId: 'synthetic-owner', approvals: [{ workspace: getCurrentWorkspace(), serverName: config.name,
    policyDigest: trustedHostMcpPolicyDigest(config), expiresAt: Date.now() + 60_000 }] };
  persist();
  configs.mockReset().mockResolvedValue([config]);
  jest.mocked(resolveGlobalVars).mockClear();
});

afterEach(() => {
  revokeMcpAppRuntimeBrokerForServer(config.name);
  jest.restoreAllMocks();
  _resetNodeRootsForTests();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
  if (path.dirname(directory) !== fixtureParent || !/^flujo-trusted-transport-[A-Za-z0-9]+$/.test(path.basename(directory)) || fs.lstatSync(directory).isSymbolicLink()) throw new Error('Unsafe owned fixture cleanup');
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test.each(['v1', 'v2'])('%s factory binds fixed parameters and suppresses both SDK inherited defaults', async era => {
  const transport = era === 'v1' ? await createStdioTransport(config) : await createNegotiatingTransport(config);
  const parameters = (transport as unknown as { _serverParams: { command: string; args: string[]; env: Record<string, string>; cwd: string } })._serverParams;
  expect(parameters.command).toBe(config.command);
  expect(parameters.cwd).toBe(config.cwd);
  expect(parameters.env.APPROVED_TOKEN).toBe('synthetic-scoped-value');
  for (const name of new Set([...DEFAULT_INHERITED_ENV_VARS, ...V2_INHERITED_ENV_VARS])) {
    if (process.platform === 'win32' && name.toUpperCase() === 'SYSTEMROOT') continue;
    expect(parameters.env[name]).toBe('');
  }
  expect(Object.isFrozen(parameters)).toBe(true);
  expect(Object.isFrozen(parameters.args)).toBe(true);
  expect(Object.isFrozen(parameters.env)).toBe(true);
  expect(getManagedTrustedHost(transport)?.serverName).toBe(config.name);
  await transport.close();
});

test('another server module graph retains the launched identity and still checks revocation', async () => {
  const transport = await createStdioTransport(config);
  const original = getManagedTrustedHost(transport);
  let lookup!: typeof getManagedTrustedHost;
  jest.isolateModules(() => {
    lookup = jest.requireActual<typeof import('@/backend/services/mcp/trustedHost')>(
      '@/backend/services/mcp/trustedHost').getManagedTrustedHost;
  });
  expect(lookup(transport)).toBe(original);
  expect(lookup({})).toBeUndefined();
  await lookup(transport)!.assertCurrent(config);
  grant.approvals = []; persist();
  await expect(lookup(transport)!.assertCurrent(config)).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
  await transport.close();
});

test.each(['v1', 'v2'])('%s refuses revoked consent before SDK start and retires the generation', async era => {
  const start = jest.spyOn(era === 'v1' ? StdioClientTransport.prototype : V2StdioClientTransport.prototype, 'start').mockResolvedValue();
  const transport = era === 'v1' ? await createStdioTransport(config) : await createNegotiatingTransport(config);
  grant.approvals = []; persist();
  await expect(transport.start()).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
  expect(start).not.toHaveBeenCalled();
  await expect(getManagedTrustedHost(transport)!.assertCurrent(config)).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
});

test.each(['v1', 'v2'])('%s refuses an imported profile without private owner approval', async era => {
  delete process.env.FLUJO_MCP_TRUSTED_HOST_FILE;
  await expect(era === 'v1' ? createStdioTransport(config) : createNegotiatingTransport(config)).rejects.toThrow('explicit owner consent');
});

test('actual tool preflight refuses revocation before discovery or shared-secret reads', async () => {
  const transport = await createStdioTransport(config);
  const sdkCall = jest.fn();
  const list = jest.fn();
  const close = jest.fn(() => transport.close());
  grant.approvals = []; persist();
  const client = { transport, callTool: sdkCall, listTools: list, close } as unknown as Client;
  expect(await callTool(client, config.name, 'probe', { secret: '${global:UNAPPROVED}' }, 5, undefined, undefined, 'model'))
    .toMatchObject({ success: false, error: 'HOST_CONSENT_REQUIRED', statusCode: 403 });
  expect(sdkCall).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  expect(resolveGlobalVars).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['removed', 'disabled'])('untracked dispatch refuses a %s current server', async state => {
  configs.mockResolvedValue(state === 'removed' ? [] : [{ ...config, disabled: true }]);
  const close = jest.fn();
  await expect(assertMcpIsolationDispatch({ transport: {}, close } as unknown as Client, config.name)).rejects.toMatchObject({ code: 'ISOLATION_RECONSENT_REQUIRED' });
  expect(close).toHaveBeenCalledTimes(1);
});

test.each(['v1', 'v2'])('%s closes a modeled startup if consent is revoked while SDK start awaits', async era => {
  jest.spyOn(era === 'v1' ? StdioClientTransport.prototype : V2StdioClientTransport.prototype, 'start').mockImplementation(async () => { grant.approvals = []; persist(); });
  const close = jest.spyOn(era === 'v1' ? StdioClientTransport.prototype : V2StdioClientTransport.prototype, 'close').mockResolvedValue();
  const transport = era === 'v1' ? await createStdioTransport(config) : await createNegotiatingTransport(config);
  await expect(transport.start()).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
  expect(close).toHaveBeenCalledTimes(1);
});

test('a newly approved same-name revision cannot authorize the older client', async () => {
  const transport = await createStdioTransport(config);
  const changed = { ...config, args: ['new-revision'] };
  approve(changed);
  configs.mockResolvedValue([changed]);
  const close = jest.fn(() => transport.close());
  await expect(assertMcpIsolationDispatch({ transport, close } as unknown as Client, config.name, config)).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
  expect(close).toHaveBeenCalledTimes(1);
});

test('tool dispatch forwards literals without reading shared secrets', async () => {
  const transport = await createStdioTransport(config);
  const sdkCall = jest.fn().mockResolvedValue({ content: [{ type: 'text', text: 'synthetic result' }] });
  const client = { transport, callTool: sdkCall, close: () => transport.close() } as unknown as Client;
  expect(await callTool(client, config.name, 'probe', { literal: 'scoped input' }, 5)).toMatchObject({ success: true });
  expect(sdkCall.mock.calls[0][0].arguments).toEqual({ literal: 'scoped input' });
  expect(resolveGlobalVars).not.toHaveBeenCalled();
  await transport.close();
});

test('tool dispatch denies shared-secret references before calling the SDK', async () => {
  const transport = await createStdioTransport(config);
  const sdkCall = jest.fn();
  const client = { transport, callTool: sdkCall, close: () => transport.close() } as unknown as Client;
  expect(await callTool(client, config.name, 'probe', { secret: '${global:UNAPPROVED}' }, 5)).toMatchObject({ success: false, errorCode: 'GLOBAL_VARIABLE_NOT_SENT', errorType: 'mcp-host-consent', statusCode: 403 });
  expect(sdkCall).not.toHaveBeenCalled();
  expect(resolveGlobalVars).not.toHaveBeenCalled();
  await transport.close();
});

test('resource reads and prompts say by code that a global variable is not sent', async () => {
  const transport = await createStdioTransport(config);
  const client = { transport, readResource: jest.fn(), getPrompt: jest.fn(), close: () => transport.close() } as unknown as Client;
  const denied = { success: false, errorCode: 'GLOBAL_VARIABLE_NOT_SENT', errorType: 'mcp-host-consent', statusCode: 403 };
  expect(await readResource(client, config.name, 'file:///${global:UNAPPROVED}')).toMatchObject(denied);
  expect(await getPrompt(client, config.name, 'greet', { who: '${global:UNAPPROVED}' })).toMatchObject(denied);
  expect(client.readResource).not.toHaveBeenCalled();
  expect(client.getPrompt).not.toHaveBeenCalled();
  expect(resolveGlobalVars).not.toHaveBeenCalled();
  await transport.close();
});

test('tool dispatch redacts SDK errors without reading shared secrets', async () => {
  const transport = await createStdioTransport(config);
  const sdkCall = jest.fn().mockRejectedValue(new Error('synthetic private SDK diagnostic'));
  const client = { transport, callTool: sdkCall, close: () => transport.close() } as unknown as Client;
  const failed = await callTool(client, config.name, 'probe', {}, 5);
  expect(failed).toMatchObject({ success: false, error: 'TRUSTED_HOST_TOOL_FAILED' });
  expect(JSON.stringify(failed)).not.toContain('synthetic private SDK diagnostic');
  expect(resolveGlobalVars).not.toHaveBeenCalled();
  await transport.close();
});

test('wrapped untracked local clients refuse before discovery or interpolation', async () => {
  const call = jest.fn();
  const list = jest.fn();
  const close = jest.fn();
  configs.mockResolvedValue([{ name: config.name, transport: 'sse', serverUrl: 'https://example.invalid', disabled: false,
    rootPath: '', env: {}, _buildCommand: '', _installCommand: '' }]);
  const client = { transport: { __flujoInnerTransport: { __flujoKind: 'stdio' } }, callTool: call, listTools: list, close } as unknown as Client;
  expect(await callTool(client, config.name, 'probe', {}, 5, undefined, undefined, 'model')).toMatchObject({ success: false, error: 'HOST_CONSENT_REQUIRED' });
  expect(call).not.toHaveBeenCalled();
  expect(list).not.toHaveBeenCalled();
  expect(resolveGlobalVars).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

test('roots disclose only approved literal entries and reject newly approved stale-client capabilities', async () => {
  config = { ...config, roots: [path.join(directory, 'approved')] };
  approve();
  configs.mockResolvedValue([config]);
  const transport = await createStdioTransport(config);
  const owner = { transport, close: () => transport.close() };
  setNodeRoots(config.name, 'synthetic-node', [path.join(directory, 'unapproved-overlay')]);
  const handler = createRootsListHandler(config, owner);
  const result = await handler();
  expect(result.roots).toHaveLength(1);
  expect(result.roots[0].uri).toContain('approved');
  expect(result.roots[0].uri).not.toContain('unapproved-overlay');
  const changed = { ...config, roots: [path.join(directory, 'new-root')] };
  approve(changed);
  configs.mockResolvedValue([changed]);
  expect(await handler()).toEqual({ roots: [] });
  expect(resolveGlobalVars).not.toHaveBeenCalled();
});

test('v2 local client negotiates on its own process, never on an untracked sibling', async () => {
  const client = createNegotiatingClient(config);
  expect((client as unknown as { _versionNegotiation: unknown })._versionNegotiation).toEqual({ mode: 'auto', probe: { timeoutMs: 20_000 } });
  const transport = await createNegotiatingTransport(config);
  expect(Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(transport), '_dispose')).toBe(false);
});

test('natural close preserves SDK callbacks and refuses reuse of the retired generation', async () => {
  const transport = await createStdioTransport(config);
  const callback = jest.fn();
  transport.onclose = callback;
  transport.onclose!();
  expect(callback).toHaveBeenCalledTimes(1);
  await expect(getManagedTrustedHost(transport)!.assertCurrent(config)).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
  await transport.close();
});

test('roots removal retires its actual managed generation', async () => {
  const transport = await createStdioTransport(config);
  const close = jest.fn(() => transport.close());
  const handler = createRootsListHandler(config, { transport, close });
  configs.mockResolvedValue([]);
  expect(await handler()).toEqual({ roots: [] });
  expect(close).toHaveBeenCalledTimes(1);
  await expect(getManagedTrustedHost(transport)!.assertCurrent(config)).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
});

test.each(['v1', 'v2'])('%s revokes the actual issued broker lease after host environment refusal', async era => {
  config = { ...config, enableMcpApps: true };
  approve();
  expect(getMcpAppRuntimeBrokerSnapshot().capabilities.filter(item => item.serverName === config.name)).toHaveLength(0);
  await expect(era === 'v1' ? createStdioTransport(config, { enableRuntimeBroker: true }) : createNegotiatingTransport(config, { enableRuntimeBroker: true })).rejects.toThrow(expect.objectContaining({ code: 'HOST_POLICY_INVALID' }));
  expect(getMcpAppRuntimeBrokerSnapshot().capabilities.filter(item => item.serverName === config.name)).toHaveLength(0);
});

test.each(['disabled', 'removed', 'retargeted'].flatMap(change => ['tool', 'roots'].map(request => ({ change, request }))))
('$request rechecks a $change stored config after fingerprinting while the old grant remains valid', async ({ change, request }) => {
  const transport = await createStdioTransport(config);
  const close = jest.fn(() => transport.close());
  const sdkCall = jest.fn();
  const client = { transport, close, callTool: sdkCall } as unknown as Client;
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>(resolve => { enter = resolve; });
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const open = fs.promises.open.bind(fs.promises);
  jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (String(args[0]) === config.command) {
      const read = handle.read.bind(handle);
      handle.read = (async (...readArgs: Parameters<typeof handle.read>) => { enter(); await barrier; return read(...readArgs); }) as typeof handle.read;
    }
    return handle;
  });
  const result = request === 'tool' ? callTool(client, config.name, 'probe', {}, 5) : createRootsListHandler(config, client)();
  await entered;
  configs.mockResolvedValue(change === 'removed' ? [] : [{ ...config, ...(change === 'disabled' ? { disabled: true } : { args: ['retargeted'] }) }]);
  release();
  if (request === 'tool') expect(await result).toMatchObject({ success: false, error: 'HOST_CONSENT_REQUIRED' });
  else expect(await result).toEqual({ roots: [] });
  expect(sdkCall).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});
