import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, DEFAULT_INHERITED_ENV_VARS } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StdioClientTransport as V2StdioClientTransport, DEFAULT_INHERITED_ENV_VARS as V2_INHERITED_ENV_VARS } from '@modelcontextprotocol/client/stdio';
import { clientProtectedConfigFingerprint, createStdioTransport, createTransport, protectedConfigFingerprint,
  resolveConfigHeaders, stdioConfigKey, safelyCloseClient } from '@/backend/services/mcp/connection';
import { createNegotiatingTransport, createNegotiatingClient } from '@/backend/services/mcp/negotiatingClient';
import { createRootsListHandler, unrestrictedHostRoots } from '@/backend/services/mcp/roots';
import { registerExecutionExtension, type ExecutionExtensionAdapter } from '@/backend/execution/extensions';
import { installTrustedHostProfile } from './fixtures/trustedHostProfile';
import { createIsolatedMcpLaunch, isolatedMcpPolicyDigest, type IsolatedMcpLaunch } from '@/backend/services/security/isolatedMcp';
import { approvedIsolationDigest, assertMcpIsolationDispatch, getManagedMcpIsolation } from '@/backend/services/mcp/isolation';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { beginTeardown, _resetLifecycleForTests } from '@/backend/services/mcp/lifecycleCoordinator';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { getCurrentWorkspace } from '@/utils/workspace';
import { issueOwnerCredential } from '@/backend/services/security/ownerCredentials';
import { callTool } from '@/backend/services/mcp/tools';
import { readResource } from '@/backend/services/mcp/resources';
import { getPrompt } from '@/backend/services/mcp/prompts';
import { resolveGlobalVars } from '@/backend/utils/resolveGlobalVars';
import { getMcpAppRuntimeBrokerSnapshot, revokeMcpAppRuntimeBrokerForServer } from '@/backend/mcpApps/runtimeBroker';
import { PRIVATE_READ_TEST_MS } from '../helpers/privateReadTime';

jest.setTimeout(PRIVATE_READ_TEST_MS);

jest.mock('@/backend/services/security/isolatedMcp', () => ({
  ...jest.requireActual('@/backend/services/security/isolatedMcp'), createIsolatedMcpLaunch: jest.fn(),
}));
jest.mock('@/backend/services/mcp/config', () => ({ loadServerConfigs: jest.fn() }));
jest.mock('@/utils/storage/backend', () => ({ loadItem: jest.fn(async () => undefined), saveItem: jest.fn() }));
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(() => { throw new Error('Isolated dispatch must not access the host global store'); }),
  resolveAndDecryptApiKey: jest.fn(async (value: string) => value),
}));

const create = jest.mocked(createIsolatedMcpLaunch);
const configs = jest.mocked(loadServerConfigs);
const generation = '9cda7d2f-1a8d-41d2-a48d-97c6ed8614f6';
let directory: string;
let fixtureParent: string;
let config: MCPStdioConfig;
let launch: IsolatedMcpLaunch;
let close: jest.Mock;
let approvals: { schemaVersion: number; ownerId: string; approvals: Array<{ workspace: string; serverName: string; policyDigest: string; expiresAt: number }> };
let saved: Record<string, string | undefined>;

function persist() { fs.writeFileSync(path.join(directory, 'approvals.json'), JSON.stringify(approvals), { mode: 0o600 }); }
beforeEach(() => {
  const parent = process.platform === 'win32' ? process.env.LOCALAPPDATA : os.tmpdir();
  if (!parent || !path.isAbsolute(parent)) throw new Error('A private fixture parent is required.');
  fixtureParent = path.resolve(parent);
  directory = fs.mkdtempSync(path.join(fixtureParent, 'flujo-mcp-transport-test-'));
  saved = { FLUJO_MCP_ISOLATION_FILE: process.env.FLUJO_MCP_ISOLATION_FILE, FLUJO_OWNER_AUTH_FILE: process.env.FLUJO_OWNER_AUTH_FILE };
  process.env.FLUJO_MCP_ISOLATION_FILE = path.join(directory, 'approvals.json');
  process.env.FLUJO_OWNER_AUTH_FILE = path.join(directory, 'owner.json');
  fs.writeFileSync(process.env.FLUJO_OWNER_AUTH_FILE, JSON.stringify({ schemaVersion: 1, ownerId: 'approved-owner', credentials: [] }), { mode: 0o600 });
  config = { name: 'isolated-fixture', transport: 'stdio', command: 'node', args: ['server.js'], disabled: false,
    env: { ALLOWED_TOKEN: 'approved fixture token', UNRELATED_SECRET: 'not forwarded' }, rootPath: '', _buildCommand: '', _installCommand: '',
    isolation: { schemaVersion: 1, kind: 'docker-deny-egress', image: `sha256:${'a'.repeat(64)}`,
      dockerExecutable: path.join(directory, 'docker'), daemon: 'unix:///var/run/docker.sock', command: ['node', 'server.js'],
      environmentNames: ['ALLOWED_TOKEN'], mounts: [], memoryMiB: 128, cpus: 0.5, pidsLimit: 32 },
  };
  approvals = { schemaVersion: 1, ownerId: 'approved-owner', approvals: [{ workspace: getCurrentWorkspace(), serverName: config.name,
    policyDigest: isolatedMcpPolicyDigest(config.isolation), expiresAt: Date.now() + 60_000 }] };
  persist();
  close = jest.fn(async () => ({ outcome: 'removed' }));
  launch = { command: path.join(directory, 'docker'), args: ['container', 'start', '--attach', 'c'.repeat(64)],
    env: { NODE_ENV: 'production', ...(process.platform === 'win32' ? { SystemRoot: 'C:\\Windows' } : {}) }, cwd: directory, generation,
    containerId: 'c'.repeat(64), close };
  create.mockReset().mockResolvedValue(launch);
  configs.mockReset().mockResolvedValue([config]);
  jest.mocked(resolveGlobalVars).mockClear();
  global.__flujo_mcp_isolated_generations?.clear();
  _resetLifecycleForTests();
});
afterEach(() => {
  jest.restoreAllMocks();
  global.__flujo_mcp_isolated_generations?.clear();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  const relative = path.relative(fixtureParent, directory);
  if (!/^flujo-mcp-transport-test-[A-Za-z0-9]+$/.test(relative)) throw new Error('Unsafe transport test cleanup');
  fs.rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

test.each(['v1', 'v2'])('%s factory selects only the isolated attach command and clears SDK account defaults', async era => {
  const transport = era === 'v1' ? await createStdioTransport(config) : await createNegotiatingTransport(config);
  const parameters = (transport as unknown as { _serverParams: { command: string; args: string[]; env: Record<string, string> } })._serverParams;
  expect(parameters.command).toBe(launch.command);
  expect(parameters.args).toEqual(launch.args);
  expect(create.mock.calls[0][4]).toEqual({ key: expect.stringMatching(/^[a-f0-9]{64}$/) });
  for (const name of new Set([...DEFAULT_INHERITED_ENV_VARS, ...V2_INHERITED_ENV_VARS])) {
    expect(parameters.env[name]).toBe(name === 'SYSTEMROOT' ? 'C:\\Windows' : '');
  }
  expect(parameters.env).not.toHaveProperty('UNRELATED_SECRET');
  expect(parameters.env).not.toHaveProperty('ALLOWED_TOKEN');
  expect(getManagedMcpIsolation(transport)?.policyDigest).toBe(approvals.approvals[0].policyDigest);
  await transport.close();
  expect(close).toHaveBeenCalled();
});

test('v2 client probes server/discover inside the same container instead of cloning a sibling for the CID', async () => {
  const client = createNegotiatingClient(config);
  expect((client as unknown as { _versionNegotiation: unknown })._versionNegotiation).toEqual({ mode: 'auto', probe: { timeoutMs: 20_000 } });
  const transport = await createNegotiatingTransport(config);
  expect(Object.prototype.hasOwnProperty.call(Object.getPrototypeOf(transport), '_dispose')).toBe(false);
});

test.each(['v1', 'v2'])('%s valid isolated factory ignores the broker option without requiring host approval', async era => {
  const transport = era === 'v1' ? await createStdioTransport(config, { enableRuntimeBroker: true }) : await createNegotiatingTransport(config, { enableRuntimeBroker: true });
  expect(getMcpAppRuntimeBrokerSnapshot().capabilities.filter(item => item.serverName === config.name)).toHaveLength(0);
  const parameters = (transport as unknown as { _serverParams: { env: Record<string, string> } })._serverParams;
  expect(parameters.env.FLUJO_MCP_APP_RUNTIME_REGISTER_TOKEN).toBeUndefined();
  await transport.close();
  expect(getMcpAppRuntimeBrokerSnapshot().capabilities.filter(item => item.serverName === config.name)).toHaveLength(0);
  revokeMcpAppRuntimeBrokerForServer(config.name);
});

test.each(['v1', 'v2'])('%s isolated Apps remain unsupported and cannot issue a broker lease', async era => {
  const apps = { ...config, enableMcpApps: true };
  await expect(era === 'v1' ? createStdioTransport(apps, { enableRuntimeBroker: true }) : createNegotiatingTransport(apps, { enableRuntimeBroker: true })).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_POLICY_INVALID' }));
  expect(create).not.toHaveBeenCalled();
  expect(getMcpAppRuntimeBrokerSnapshot().capabilities.filter(item => item.serverName === config.name)).toHaveLength(0);
});

test.each(['v1', 'v2'])('%s start rechecks revocation before SDK spawn', async era => {
  const baseStart = jest.spyOn(era === 'v1' ? StdioClientTransport.prototype : V2StdioClientTransport.prototype, 'start').mockResolvedValue();
  const transport = era === 'v1' ? await createStdioTransport(config) : await createNegotiatingTransport(config);
  approvals.approvals = []; persist();
  await expect(transport.start()).rejects.toMatchObject({ code: 'ISOLATION_RECONSENT_REQUIRED' });
  expect(baseStart).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalled();
});

test('MCP roots do not disclose host roots or interpolate global secrets to an isolated server', async () => {
  expect(await createRootsListHandler(config)()).toEqual({ roots: [] });
});

test.each(['approved profile', 'invalid null profile'])('a host roots handler denies host reads after current config gains %s', async kind => {
  const handler = createRootsListHandler({ ...config, isolation: undefined });
  configs.mockResolvedValue([{ ...config, isolation: kind === 'approved profile' ? config.isolation : null }]);
  const storage = jest.requireMock('@/utils/storage/backend') as { loadItem: jest.Mock };
  storage.loadItem.mockClear();
  expect(await handler()).toEqual({ roots: [] });
  expect(storage.loadItem).not.toHaveBeenCalled();
  expect(resolveGlobalVars).not.toHaveBeenCalled();
});

test.each(['missing', 'service error', 'invalid transport', 'disabled', 'thrown read'])('a host roots handler denies host reads when current config is %s', async kind => {
  const handler = createRootsListHandler({ ...config, isolation: undefined });
  if (kind === 'missing') configs.mockResolvedValue([]);
  if (kind === 'service error') configs.mockResolvedValue({ success: false, error: 'synthetic private config diagnostic' });
  if (kind === 'invalid transport') configs.mockResolvedValue([{ ...config, isolation: undefined, transport: 'invalid' } as unknown as MCPStdioConfig]);
  if (kind === 'disabled') configs.mockResolvedValue([{ ...config, isolation: undefined, disabled: true }]);
  if (kind === 'thrown read') configs.mockRejectedValue(new Error('synthetic private config diagnostic'));
  const storage = jest.requireMock('@/utils/storage/backend') as { loadItem: jest.Mock };
  storage.loadItem.mockClear();
  expect(await handler()).toEqual({ roots: [] });
  expect(storage.loadItem).not.toHaveBeenCalled();
  expect(resolveGlobalVars).not.toHaveBeenCalled();
});

test('a current explicitly approved host config exposes its declared filesystem roots', async () => {
  const fixture = installTrustedHostProfile({ name: config.name, roots: (await unrestrictedHostRoots()).map(root => root.uri) });
  let transport: StdioClientTransport | undefined;
  try {
    const host = fixture.config;
    configs.mockResolvedValue([host]);
    transport = await createStdioTransport(host);
    const owned = transport;
    const result = await createRootsListHandler(host, { transport: owned, close: () => owned.close() })();
    expect(result.roots.length).toBeGreaterThan(0);
    expect(result.roots.every(root => root.uri.startsWith('file://'))).toBe(true);
  } finally {
    await transport?.close();
    fixture.restore();
  }
});

test('a current host config cannot expose roots by omitting its private isolation grant', async () => {
  const host = { ...config, isolation: undefined };
  configs.mockResolvedValue([host]);
  const storage = jest.requireMock('@/utils/storage/backend') as { loadItem: jest.Mock };
  storage.loadItem.mockClear();
  expect(await createRootsListHandler(host)()).toEqual({ roots: [] });
  expect(storage.loadItem).not.toHaveBeenCalled();
  expect(resolveGlobalVars).not.toHaveBeenCalled();
});

test.each(['missing approval', 'wrong workspace', 'wrong owner', 'expired grant', 'changed policy'])('rejects %s before container creation', async reason => {
  if (reason === 'missing approval') approvals.approvals = [];
  if (reason === 'wrong workspace') approvals.approvals[0].workspace = 'another-workspace';
  if (reason === 'wrong owner') approvals.ownerId = 'another-owner';
  if (reason === 'expired grant') approvals.approvals[0].expiresAt = Date.now();
  if (reason === 'changed policy') (config.isolation as { memoryMiB: number }).memoryMiB = 256;
  persist();
  await expect(createStdioTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_RECONSENT_REQUIRED' }));
  expect(create).not.toHaveBeenCalled();
});

test.each(['enableMcpApps', 'enableMcpSkills', 'sampling', 'elicitation', 'command'])('rejects unapproved host-side capability %s', async capability => {
  if (capability === 'command') config.command = 'another-command';
  else if (capability === 'sampling' || capability === 'elicitation') config[capability] = { enabled: true };
  else config[capability as 'enableMcpApps' | 'enableMcpSkills'] = true;
  await expect(createStdioTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_POLICY_INVALID' }));
  expect(create).not.toHaveBeenCalled();
});

test('malformed approval/policy and absent configuration fail closed without host fallback', async () => {
  fs.writeFileSync(process.env.FLUJO_MCP_ISOLATION_FILE!, 'private malformed approval');
  await expect(createStdioTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_UNAVAILABLE' }));
  delete process.env.FLUJO_MCP_ISOLATION_FILE;
  await expect(createNegotiatingTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_UNAVAILABLE' }));
  expect(create).not.toHaveBeenCalled();
});

test.each(['FLUJO_MCP_ISOLATION_FILE', 'FLUJO_OWNER_AUTH_FILE'])('refuses multiply linked %s before either SDK launch', async name => {
  fs.linkSync(process.env[name]!, path.join(directory, `${name}-alias`));
  await expect(createStdioTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_UNAVAILABLE' }));
  await expect(createNegotiatingTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_UNAVAILABLE' }));
  expect(create).not.toHaveBeenCalled();
});

/** Change the approval file while FLUJO reads it, on the first `times` opens of that file. */
function changeApprovalDuringRead(times: number) {
  const open = fs.promises.open.bind(fs.promises);
  const approvalFile = process.env.FLUJO_MCP_ISOLATION_FILE!;
  const seen = { opens: 0, changes: 0 };
  jest.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args);
    if (path.resolve(String(args[0])) !== path.resolve(approvalFile)) return handle;
    seen.opens += 1;
    let changedThisOpen = false;
    const read = handle.read.bind(handle);
    handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
      const result = await read(...readArgs);
      if (!changedThisOpen && seen.changes < times && result.bytesRead > 0) {
        changedThisOpen = true;
        seen.changes += 1;
        fs.appendFileSync(approvalFile, ' ');
      }
      return result;
    }) as typeof handle.read;
    return handle;
  });
  return seen;
}

test('launches only from a fresh, complete read when the approval file changes during its actual descriptor read', async () => {
  const seen = changeApprovalDuringRead(1);
  // The torn read is dropped; the reader starts again and uses the changed, complete file (#1050).
  await expect(createStdioTransport(config)).resolves.toBeDefined();
  expect(seen.changes).toBe(1);
  expect(seen.opens).toBeGreaterThan(1);
  expect(create).toHaveBeenCalledTimes(1);
});

test('refuses an approval file that changes during every descriptor read', async () => {
  const seen = changeApprovalDuringRead(Number.POSITIVE_INFINITY);
  await expect(createStdioTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_UNAVAILABLE' }));
  expect(seen.changes).toBeGreaterThan(1);
  expect(create).not.toHaveBeenCalled();
});

test('remote transports cannot carry an ignored isolation declaration', async () => {
  const remote = { ...config, transport: 'streamable', serverUrl: 'https://example.invalid' } as unknown as Parameters<typeof createTransport>[0];
  await expect(createTransport(remote)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_POLICY_INVALID' }));
  await expect(createNegotiatingTransport(remote)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_POLICY_INVALID' }));
});

test('adding or changing isolation participates in the reconnect identity', () => {
  expect(stdioConfigKey(config)).not.toBe(stdioConfigKey({ ...config, isolation: undefined }));
  expect(stdioConfigKey(config)).not.toBe(stdioConfigKey({ ...config, isolation: { ...(config.isolation as object), memoryMiB: 256 } }));
});

test('dispatch observes grant revocation and stops the exact managed container', async () => {
  const transport = await createStdioTransport(config);
  const client = { transport } as unknown as Client;
  await expect(assertMcpIsolationDispatch(client, config.name)).resolves.toBeUndefined();
  approvals.approvals = []; persist();
  await expect(assertMcpIsolationDispatch(client, config.name)).rejects.toMatchObject({ code: 'ISOLATION_RECONSENT_REQUIRED' });
  expect(close).toHaveBeenCalled();
});

test('private protected streamable dispatch re-resolves its config and matches the connected client', async () => {
  const serverName = 'source-private-http';
  const privateConfig = { ...config, name: serverName, transport: 'streamable' as const,
    serverUrl: 'http://127.0.0.1:43127/mcp', headers: { Authorization: 'Bearer private-fixture-token' },
    isolation: undefined };
  const asserted: unknown[] = [];
  const adapter = {
    isProtectedServer: (name: string) => name === serverName,
    protectedServerConfig: (name: string) => name === serverName ? privateConfig : undefined,
    assertServerConfig: (candidate: unknown) => { asserted.push(candidate); },
  } as unknown as ExecutionExtensionAdapter;
  const restore = registerExecutionExtension(adapter);
  try {
    const resolved = await resolveConfigHeaders(privateConfig);
    const client = { transport: {}, close: jest.fn() } as unknown as Client;
    Object.defineProperty(client, '__flujoProtectedConfigFingerprint', {
      value: protectedConfigFingerprint(resolved), configurable: true,
    });
    // A public same-name record is not authority for this private server.
    configs.mockResolvedValue([{ ...config, name: serverName, transport: 'streamable',
      serverUrl: 'https://public.invalid/mcp', headers: { Authorization: 'Bearer public-token' } } as unknown as MCPStdioConfig]);

    await expect(assertMcpIsolationDispatch(client, serverName,
      { ...privateConfig, headers: { Authorization: 'Bearer caller-forged-token' } } as never)).resolves.toBeUndefined();
    expect(clientProtectedConfigFingerprint(client)).toBe(protectedConfigFingerprint(resolved));
    expect(asserted).toHaveLength(3);
    expect(configs).not.toHaveBeenCalled();
    expect(client.close).not.toHaveBeenCalled();
  } finally {
    restore();
  }
});

test.each(['foreign config', 'changed headers', 'retired config', 'missing client fingerprint', 'missing transport'] as const)(
  'private protected streamable dispatch refuses %s and closes its client', async condition => {
    const serverName = 'source-private-http';
    const privateConfig = { ...config, name: serverName, transport: 'streamable' as const,
      serverUrl: 'http://127.0.0.1:43127/mcp', headers: { Authorization: 'Bearer private-fixture-token' },
      isolation: undefined };
    let current: typeof privateConfig | undefined = privateConfig;
    if (condition === 'foreign config') current = { ...privateConfig, name: 'another-source' };
    if (condition === 'changed headers') current = { ...privateConfig, headers: { Authorization: 'Bearer rotated-token' } };
    if (condition === 'retired config') current = undefined;
    const restore = registerExecutionExtension({
      isProtectedServer: (name: string) => name === serverName,
      protectedServerConfig: (name: string) => name === serverName ? current : undefined,
      assertServerConfig: () => {},
    } as unknown as ExecutionExtensionAdapter);
    try {
      const resolved = await resolveConfigHeaders(privateConfig);
      const client = { ...(condition === 'missing transport' ? {} : { transport: {} }), close: jest.fn() } as unknown as Client;
      if (condition !== 'missing client fingerprint') {
        Object.defineProperty(client, '__flujoProtectedConfigFingerprint', {
          value: protectedConfigFingerprint(resolved), configurable: true,
        });
      }
      await expect(assertMcpIsolationDispatch(client, serverName)).rejects.toMatchObject({ code: 'ISOLATION_RECONSENT_REQUIRED' });
      expect(client.close).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  },
);

test('a protected adapter without a private config retains the authoritative catalog guard', async () => {
  const serverName = 'catalog-protected-http';
  const catalogConfig = { ...config, name: serverName, transport: 'streamable',
    serverUrl: 'https://catalog.invalid/mcp', isolation: undefined } as unknown as MCPStdioConfig;
  configs.mockResolvedValue([catalogConfig]);
  const restore = registerExecutionExtension({
    isProtectedServer: (name: string) => name === serverName,
    protectedServerConfig: () => undefined,
    assertServerConfig: () => {},
  } as unknown as ExecutionExtensionAdapter);
  try {
    await expect(assertMcpIsolationDispatch({ transport: {}, close: jest.fn() } as unknown as Client, serverName))
      .resolves.toBeUndefined();
    expect(configs).toHaveBeenCalledTimes(1);
  } finally {
    restore();
  }
});

test('actual tool dispatch keeps literal arguments, denies host-secret interpolation and rechecks revoked approval', async () => {
  const transport = await createStdioTransport(config);
  const sdkCall = jest.fn().mockResolvedValue({ content: [{ type: 'text', text: 'synthetic result' }] });
  const client = { transport, callTool: sdkCall } as unknown as Client;
  expect(await callTool(client, config.name, 'probe', { literal: 'approved caller input' }, 5))
    .toMatchObject({ success: true });
  expect(sdkCall.mock.calls[0][0].arguments).toEqual({ literal: 'approved caller input' });
  expect(await callTool(client, config.name, 'probe', { nested: ['${global:HOST_PRIVATE_KEY}'] }, 5))
    .toEqual({ success: false, error: expect.stringContaining('does not get FLUJO’s global variables'),
      errorCode: 'GLOBAL_VARIABLE_NOT_SENT', errorType: 'mcp-isolation', statusCode: 403 });
  approvals.approvals = []; persist();
  expect(await callTool(client, config.name, 'probe', {}, 5))
    .toMatchObject({ success: false, error: 'ISOLATION_RECONSENT_REQUIRED', statusCode: 403 });
  expect(sdkCall).toHaveBeenCalledTimes(1);
  expect(resolveGlobalVars).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalled();
});

test('resource reads and prompts keep values literal, deny host secrets and check the approval once per call', async () => {
  const transport = await createStdioTransport(config);
  const sdkRead = jest.fn().mockResolvedValue({ contents: [] });
  const sdkPrompt = jest.fn().mockResolvedValue({ messages: [] });
  const client = { transport, readResource: sdkRead, getPrompt: sdkPrompt } as unknown as Client;
  configs.mockClear();
  expect(await readResource(client, config.name, 'file:///approved')).toMatchObject({ success: true });
  expect(await getPrompt(client, config.name, 'greet', { who: 'approved caller input' })).toMatchObject({ success: true });
  expect(configs).toHaveBeenCalledTimes(2);
  const denied = { success: false, error: expect.stringContaining('does not get FLUJO’s global variables'),
    errorCode: 'GLOBAL_VARIABLE_NOT_SENT', errorType: 'mcp-isolation', statusCode: 403 };
  expect(await readResource(client, config.name, 'file:///${global:HOST_PRIVATE_KEY}')).toEqual(denied);
  expect(await getPrompt(client, config.name, 'greet', { who: '${global:HOST_PRIVATE_KEY}' })).toEqual(denied);
  approvals.approvals = []; persist();
  expect(await readResource(client, config.name, 'file:///approved'))
    .toMatchObject({ success: false, error: expect.stringContaining('renew its approval'), errorCode: 'ISOLATION_RECONSENT_REQUIRED', statusCode: 403 });
  expect(sdkRead.mock.calls).toEqual([[{ uri: 'file:///approved' }]]);
  expect(sdkPrompt.mock.calls).toEqual([[{ name: 'greet', arguments: { who: 'approved caller input' } }]]);
  expect(resolveGlobalVars).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalled();
});

test('actual isolated tool errors redact SDK diagnostics', async () => {
  const transport = await createStdioTransport(config);
  const client = { transport, callTool: jest.fn().mockRejectedValue(new Error('synthetic private SDK diagnostic')) } as unknown as Client;
  const result = await callTool(client, config.name, 'probe', {}, 5);
  expect(result).toMatchObject({ success: false, error: 'ISOLATED_TOOL_FAILED', errorType: 'mcp-isolation', statusCode: 502 });
  expect(JSON.stringify(result)).not.toContain('synthetic private SDK diagnostic');
  expect(resolveGlobalVars).not.toHaveBeenCalled();
});

test('a host connection cannot dispatch after the selected config requires isolation', async () => {
  await expect(assertMcpIsolationDispatch({ transport: {} } as Client, config.name, config)).rejects.toMatchObject({ code: 'ISOLATION_RECONSENT_REQUIRED' });
});

test.each(['host', 'isolated'])('%s dispatch denies a config service error without exposing its payload', async kind => {
  const transport = kind === 'isolated' ? await createStdioTransport(config) : {};
  configs.mockResolvedValue({ success: false, error: 'synthetic private configuration diagnostic' });
  const failure = assertMcpIsolationDispatch({ transport } as unknown as Client, config.name);
  await expect(failure).rejects.toMatchObject({ code: 'ISOLATION_UNAVAILABLE' });
  await expect(failure).rejects.not.toThrow('synthetic private configuration diagnostic');
  if (kind === 'isolated') expect(close).toHaveBeenCalled();
  else expect(close).not.toHaveBeenCalled();
});

test('an imported config cannot omit the profile and bypass its private isolation grant', async () => {
  const omitted = { ...config, isolation: undefined };
  await expect(createStdioTransport(omitted)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_RECONSENT_REQUIRED' }));
  await expect(createNegotiatingTransport(omitted)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_RECONSENT_REQUIRED' }));
  await expect(assertMcpIsolationDispatch({ transport: {} } as unknown as Client, config.name, omitted))
    .rejects.toMatchObject({ code: 'ISOLATION_RECONSENT_REQUIRED' });
  expect(create).not.toHaveBeenCalled();
});

test('natural transport close removes its generation and preserves subsequently assigned SDK callbacks', async () => {
  const transport = await createStdioTransport(config);
  const callback = jest.fn();
  transport.onclose = callback;
  transport.onclose();
  expect(close).toHaveBeenCalled();
  expect(callback).toHaveBeenCalledTimes(1);
  await new Promise(resolve => { setImmediate(resolve); });
  expect(global.__flujo_mcp_isolated_generations?.size).toBe(0);
});

test('close callback composition cannot recurse through the SDK previous-callback pattern', async () => {
  const transport = await createStdioTransport(config);
  const previous = transport.onclose;
  const callback = jest.fn(() => previous?.());
  transport.onclose = callback;
  expect(() => transport.onclose?.()).not.toThrow();
  expect(callback).toHaveBeenCalledTimes(1);
});

test('a protected app gets every value it is given, however many, however deep and however often the same', async () => {
  const transport = await createStdioTransport(config);
  const sdkCall = jest.fn().mockResolvedValue({ content: [] });
  const sdkPrompt = jest.fn().mockResolvedValue({ messages: [] });
  const client = { transport, callTool: sdkCall, getPrompt: sdkPrompt } as unknown as Client;
  const deep = {}; let inside: Record<string, unknown> = deep;
  for (let level = 0; level < 10_000; level += 1) inside = inside.next = {};
  const shared = { text: 'twice' };
  const args = { many: Array.from({ length: 100_000 }, (_, index) => index), deep, first: shared, second: shared };

  expect(await callTool(client, config.name, 'probe', args, 5)).toMatchObject({ success: true });
  const sent = sdkCall.mock.calls[0][0].arguments;
  expect(sent.many).toHaveLength(100_000);
  expect([sent.first, sent.second]).toEqual([shared, shared]);
  let levels = 0;
  for (let at = sent.deep; at.next; at = at.next) levels += 1;
  expect(levels).toBe(10_000);

  expect(await getPrompt(client, config.name, 'greet', args as never)).toMatchObject({ success: true });
  inside.next = '${global:HOST_PRIVATE_KEY}';
  expect(await callTool(client, config.name, 'probe', args, 5)).toMatchObject({ success: false, errorCode: 'GLOBAL_VARIABLE_NOT_SENT' });
});

test('values that contain themselves end the call without blaming the protection', async () => {
  const transport = await createStdioTransport(config);
  const sdkCall = jest.fn();
  const circle: Record<string, unknown> = {}; circle.self = circle;
  const result = await callTool({ transport, callTool: sdkCall } as unknown as Client, config.name, 'probe', circle, 5);
  expect(result).toMatchObject({ success: false, error: 'ISOLATED_TOOL_FAILED' });
  expect(sdkCall).not.toHaveBeenCalled();
});

test('a second launch cannot remove an active same-server generation as a test probe', async () => {
  await createStdioTransport(config);
  await expect(createStdioTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_UNAVAILABLE' }));
  expect(close).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledTimes(1);
});

test('unobserved cleanup prevents replacement; successful reconciliation permits it', async () => {
  const first = await createStdioTransport(config);
  close.mockResolvedValue({ outcome: 'unknown' });
  await first.close();
  await expect(createStdioTransport(config)).rejects.toThrow(expect.objectContaining({ code: 'ISOLATION_UNAVAILABLE' }));
  expect(create).toHaveBeenCalledTimes(1);
  close.mockResolvedValue({ outcome: 'removed' });
  await createStdioTransport(config);
  expect(create).toHaveBeenCalledTimes(2);
});

test('a stopped attach CLI cannot qualify unknown container cleanup', async () => {
  const transport = await createStdioTransport(config);
  (transport as unknown as { _process: unknown })._process = { exitCode: 0, signalCode: null, kill: jest.fn() };
  close.mockResolvedValue({ outcome: 'unknown' });
  const result = await safelyCloseClient({ transport, close: jest.fn() } as unknown as Client, config.name, config);
  expect(result.exited).toBe(false);
  expect(result.exitOutcome).toBe('unknown');
  expect(result.isolation).toEqual({ schemaVersion: 1, generation, cleanupOutcome: 'unknown' });
  const receipt = await beginTeardown(config.name, 'isolated test', async () => result);
  expect(receipt.isolation).toEqual(result.isolation);
  expect(JSON.stringify(receipt)).not.toMatch(/approved fixture token|UNRELATED_SECRET|docker/);
});

test('private grant digest can be checked independently without creating a container', async () => {
  expect(await approvedIsolationDigest(config)).toBe(approvals.approvals[0].policyDigest);
  expect(create).not.toHaveBeenCalled();
});

test('private MCP approval composes with the new voice-only workspace credential schema', async () => {
  const voice = issueOwnerCredential(['avatar:voice'], Date.now() + 60_000, Date.now(), { workspaceId: 'voice-workspace' });
  fs.writeFileSync(process.env.FLUJO_OWNER_AUTH_FILE!, JSON.stringify({ schemaVersion: 1, ownerId: 'approved-owner', credentials: [voice.record] }), { mode: 0o600 });
  expect(await approvedIsolationDigest(config)).toBe(approvals.approvals[0].policyDigest);
});
