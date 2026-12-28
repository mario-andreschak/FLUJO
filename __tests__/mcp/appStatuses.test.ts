/** The status of every app in one answer, with the number of tools of those that ran. */
// These tests fake the classic SDK client factories, so they pin the classic handshake.
jest.mock('@/backend/services/mcp/negotiatingClient', () => ({
  ...jest.requireActual('@/backend/services/mcp/negotiatingClient'),
  usesNegotiatingClient: jest.fn(() => false),
}));
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(async (v: unknown) => v),
}));

// Stored configs are the source of truth for `disabled`: 'srv' is enabled, 'dead' is disabled.
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: jest.fn(async () => [
    { name: 'srv', transport: 'streamable', serverUrl: 'https://disabled-gate.example.test/mcp', disabled: false },
    { name: 'dead', transport: 'stdio', command: 'x', args: [], env: {}, disabled: true },
  ]),
  saveConfig: jest.fn(async () => ({ success: true })),
}));

const listToolsMock = jest.fn();
const callToolMock = jest.fn();
jest.mock('@/backend/services/mcp/tools', () => ({
  listServerTools: (...args: unknown[]) => listToolsMock(...args),
  callTool: (...args: unknown[]) => callToolMock(...args),
}));

const listResourcesMock = jest.fn();
jest.mock('@/backend/services/mcp/resources', () => ({
  listServerResources: (...args: unknown[]) => listResourcesMock(...args),
  listServerResourceTemplates: jest.fn(async () => ({ resourceTemplates: [] })),
  readResource: jest.fn(async () => ({ success: false, error: 'not mocked' })),
}));

const createNewClientMock = jest.fn();
const createTransportMock = jest.fn((..._args: unknown[]) => ({}));
jest.mock('@/backend/services/mcp/connection', () => ({
  McpRuntimeAuthorityRetirementError: jest.requireActual('@/backend/services/mcp/connection').McpRuntimeAuthorityRetirementError,
  assertMcpRuntimeAuthorityRetired: jest.requireActual('@/backend/services/mcp/connection').assertMcpRuntimeAuthorityRetired,
  settleMcpRuntimeAuthorityRetirement: jest.requireActual('@/backend/services/mcp/connection').settleMcpRuntimeAuthorityRetirement,
  createNewClient: (...args: unknown[]) => createNewClientMock(...args),
  createTransport: (...args: unknown[]) => createTransportMock(...args),
  resolveConfigHeaders: jest.fn(async (config: unknown) => config),
  shouldRecreateClient: jest.fn(() => ({ needsNewClient: false })),
  safelyCloseClient: jest.fn(async () => undefined),
}));

import { MCPService } from '@/backend/services/mcp';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { waitUntil } from '../helpers/waitFor';

const makeClient = () => ({
  connect: jest.fn(async () => undefined),
  close: jest.fn(async () => undefined),
  transport: {},
});

beforeEach(() => {
  createNewClientMock.mockReset();
  createNewClientMock.mockReturnValue(makeClient());
  createTransportMock.mockClear();
  listToolsMock.mockReset();
  callToolMock.mockReset();
  listResourcesMock.mockReset();
  global.__mcp_clients?.clear();
});


describe('the status of all apps', () => {
  it('names every app, and counts the tools of a running one in the background', async () => {
    const svc = new MCPService();
    global.__mcp_clients?.set('srv', makeClient() as never);
    listToolsMock.mockResolvedValue({ tools: [{ name: 'a' }, { name: 'b' }] });

    const first = await svc.getAllServerStatuses();
    expect(first.dead).toMatchObject({ status: 'disconnected' });
    expect(first.srv).toMatchObject({ status: 'connected', countingTools: true });

    await waitUntil(async () => (await svc.getAllServerStatuses()).srv.toolCount !== undefined);
    const second = await svc.getAllServerStatuses();
    expect(second.srv).toMatchObject({ status: 'connected', toolCount: 2 });
    expect(second.srv.countingTools).toBeUndefined();
    expect(listToolsMock).toHaveBeenCalledTimes(1);
  });

  it('asks for a new sign-in where the saved one cannot be read, and says how all others are doing', async () => {
    jest.mocked(loadServerConfigs).mockResolvedValueOnce([
      { name: 'other', transport: 'streamable', serverUrl: 'https://other.example.test/mcp', oauthScopes: ['read'],
        oauthTokens: { format: 'flujo-oauth-v1', ciphertext: 'v2:from-another-computer' } },
      { name: 'srv', transport: 'streamable', serverUrl: 'https://disabled-gate.example.test/mcp' },
    ] as never);
    const svc = new MCPService();
    global.__mcp_clients?.set('srv', makeClient() as never);
    listToolsMock.mockResolvedValue({ tools: [] });
    expect(await svc.getAllServerStatuses()).toMatchObject({ other: { status: 'requires_authentication' }, srv: { status: 'connected' } });
  });

  it('still says how many tools an app had after it stopped', async () => {
    const svc = new MCPService();
    global.__mcp_clients?.set('srv', makeClient() as never);
    listToolsMock.mockResolvedValue({ tools: [{ name: 'a' }] });
    await svc.listServerTools('srv');
    global.__mcp_clients?.clear();

    expect((await svc.getAllServerStatuses()).srv).toMatchObject({ toolCount: 1 });
  });
});
