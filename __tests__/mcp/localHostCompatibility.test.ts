import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { MCPStdioConfig } from '@/shared/types/mcp';
import { attachLocalHostLaunch, getLocalHostLaunch, localHostMcpAllowed } from '@/backend/services/mcp/localHost';
import { assertHostMcpLaunchAllowed, assertMcpIsolationDispatch } from '@/backend/services/mcp/isolation';
import { executionApprovalFailure } from '@/backend/services/mcp/executionApproval';
import { TrustedHostMcpError } from '@/backend/services/security/trustedHostMcp';

let mockConfig: MCPStdioConfig;
jest.mock('@/backend/services/mcp/config', () => ({ loadServerConfigs: async () => [mockConfig] }));
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  ...jest.requireActual('@/backend/utils/resolveGlobalVars'),
  resolveAndDecryptApiKey: async (value: string) => value === 'encrypted:stored-form' ? 'resolved-secret'
    : value === 'encrypted:rotated' ? 'rotated-secret' : value,
}));

const environmentNames = ['FLUJO_OWNER_AUTH_FILE', 'FLUJO_MCP_TRUSTED_HOST_FILE',
  'FLUJO_MCP_ISOLATION_FILE', 'FLUJO_WORKER_MODE', 'FLUJO_EXPOSURE_MODE',
  'FLUJO_EXTRA_LOCAL_HOSTS', 'FLUJO_MCP_APP_HOST_ORIGINS', 'FLUJO_MCP_APP_SANDBOX_PUBLIC_URL'];
let previous: Record<string, string | undefined>;
beforeEach(() => {
  previous = Object.fromEntries(environmentNames.map(name => [name, process.env[name]]));
  for (const name of environmentNames) delete process.env[name];
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  mockConfig = { name: 'bash', transport: 'stdio', command: 'node', args: ['dist/index.js'],
    disabled: false, rootPath: 'mcp-servers/bash', env: {}, _installCommand: '', _buildCommand: '' };
});
afterEach(() => {
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
});

it.each(['bash', 'browser', 'filesystem', 'flujo', 'installed-third-party'])('admits an existing local %s server', async name => {
  mockConfig.name = name;
  await expect(assertHostMcpLaunchAllowed(mockConfig)).resolves.not.toThrow();
});

it.each(['localhost', 'network', 'public'])('starts an app the same way when FLUJO is open for %s', async exposure => {
  process.env.FLUJO_EXPOSURE_MODE = exposure;
  await expect(assertHostMcpLaunchAllowed(mockConfig)).resolves.toBeUndefined();
});

it('keeps a running app when only the way FLUJO is reached changes', async () => {
  const transport = { start: jest.fn(async () => undefined) };
  attachLocalHostLaunch(transport, mockConfig, { isolateRuntimeHome: false });
  process.env.FLUJO_EXPOSURE_MODE = 'network';
  await expect(getLocalHostLaunch(transport)!.startedWith(mockConfig)).resolves.toBe(true);
  expect(() => getLocalHostLaunch(transport)!.assertAllowed(mockConfig)).not.toThrow();
});

it.each([
  ['FLUJO_OWNER_AUTH_FILE', ''], ['FLUJO_MCP_TRUSTED_HOST_FILE', 'missing'],
  ['FLUJO_MCP_ISOLATION_FILE', 'missing'], ['FLUJO_WORKER_MODE', '1'],
])('does not downgrade %s=%s to the local path', async (name, value) => {
  process.env[name] = value;
  expect(localHostMcpAllowed(mockConfig)).toBe(false);
  await expect(assertHostMcpLaunchAllowed(mockConfig)).rejects.toThrow();
});

it('does not downgrade an explicit server profile', () => {
  expect(localHostMcpAllowed({ ...mockConfig, trustedHost: {} })).toBe(false);
  expect(localHostMcpAllowed({ ...mockConfig, isolation: {} })).toBe(false);
});

it('lets a call end on a connection whose app has other settings meanwhile, and knows that it has', async () => {
  const transport = { start: jest.fn(async () => undefined) };
  const close = jest.fn(async () => undefined);
  attachLocalHostLaunch(transport, mockConfig, { isolateRuntimeHome: false });
  const wrapper = { __flujoInnerTransport: transport };
  const client = { transport: wrapper, close } as unknown as Client;
  await expect(assertMcpIsolationDispatch(client, mockConfig.name)).resolves.toBeUndefined();
  await expect(getLocalHostLaunch(wrapper)!.startedWith(mockConfig)).resolves.toBe(true);
  mockConfig.args = ['different-server.js'];
  await expect(assertMcpIsolationDispatch(client, mockConfig.name)).resolves.toBeUndefined();
  await expect(getLocalHostLaunch(wrapper)!.startedWith(mockConfig)).resolves.toBe(false);
  expect(close).not.toHaveBeenCalled();
});

it.each([
  ['was switched off', { disabled: true }],
  ['is to run isolated', { isolation: {} }],
  ['needs an approval', { trustedHost: {} }],
  ['is another app', { name: 'another-app' }],
])('refuses a call on the connection of an app that %s since', async (_since, change) => {
  const transport = { start: jest.fn(async () => undefined) };
  const close = jest.fn(async () => undefined);
  attachLocalHostLaunch(transport, mockConfig, { isolateRuntimeHome: false });
  const name = mockConfig.name;
  mockConfig = { ...mockConfig, ...change } as MCPStdioConfig;
  await expect(assertMcpIsolationDispatch({ transport, close } as unknown as Client, name)).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
  await expect(getLocalHostLaunch(transport)!.startedWith(mockConfig)).resolves.toBe(false);
  expect(close).toHaveBeenCalledTimes(1);
});

it('compares a secret env by its resolved value, as it was launched', async () => {
  mockConfig.env = { FLY_API_TOKEN: { value: 'encrypted:stored-form', metadata: { isSecret: true } } } as unknown as MCPStdioConfig['env'];
  const launched = { ...mockConfig, env: { FLY_API_TOKEN: 'resolved-secret' } };
  const transport = { start: jest.fn(async () => undefined) };
  attachLocalHostLaunch(transport, launched, { isolateRuntimeHome: false });
  await expect(getLocalHostLaunch(transport)!.startedWith(mockConfig)).resolves.toBe(true);
  mockConfig.env = { FLY_API_TOKEN: { value: 'encrypted:rotated', metadata: { isSecret: true } } } as unknown as MCPStdioConfig['env'];
  await expect(getLocalHostLaunch(transport)!.startedWith(mockConfig)).resolves.toBe(false);
});

it('revokes a local transport when a protected profile is selected', async () => {
  const transport = { start: jest.fn(async () => undefined) };
  attachLocalHostLaunch(transport, mockConfig, { isolateRuntimeHome: false });
  process.env.FLUJO_OWNER_AUTH_FILE = 'selected-policy';
  expect(() => getLocalHostLaunch(transport)!.assertAllowed(mockConfig)).toThrow(expect.objectContaining({ code: 'HOST_CONSENT_REQUIRED' }));
  await expect(transport.start()).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
});

it('denies untracked local clients even when compatibility mode is available', async () => {
  const client = { transport: {}, close: jest.fn() } as unknown as Client;
  await expect(assertMcpIsolationDispatch(client, mockConfig.name)).rejects.toMatchObject({ code: 'HOST_CONSENT_REQUIRED' });
});

it('returns an expected approval result without including stack traces', () => {
  expect(executionApprovalFailure(new TrustedHostMcpError('HOST_CONSENT_REQUIRED')))
    .toMatchObject({ success: false, requiresApproval: true, errorType: 'execution-approval', statusCode: 409 });
  expect(executionApprovalFailure(new Error('unexpected crash'))).toBeUndefined();
});
