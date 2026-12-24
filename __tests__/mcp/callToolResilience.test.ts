/**
 * Regression test for MCPService.callTool self-healing.
 *
 * After a FLUJO restart (or a dropped connection that cleared the client map) the cached
 * client is missing and a tool call would fail. callTool now reconnects BEFORE invoking the
 * tool, but ONLY when there is no client at all — so the tool has not run yet and this can
 * never double-execute a side-effecting tool.
 *
 * It must NOT reconnect-and-retry based on the *result* of a call: tools.ts maps MCP
 * -32601 (method-not-found) and tool errors whose text contains "not found"/"404" to
 * statusCode 404, none of which mean the connection is dead. Retrying those would
 * double-execute a tool that already ran.
 */

// These tests fake the classic SDK client factories, so they pin the classic handshake.
jest.mock('@/backend/services/mcp/negotiatingClient', () => ({
  ...jest.requireActual('@/backend/services/mcp/negotiatingClient'),
  usesNegotiatingClient: jest.fn(() => false),
}));
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(async (v: unknown) => v),
}));

const loadServerConfigsMock = jest.fn();
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: (...args: unknown[]) => loadServerConfigsMock(...args),
  saveConfig: jest.fn(async () => ({ success: true })),
}));

const stampTrustedTicketMock = jest.fn();
jest.mock('@/backend/services/ticket', () => ({
  ticketService: {
    stampPersonaAttributionFromTrustedConversation: (...args: unknown[]) => stampTrustedTicketMock(...args),
  },
}));

const callToolMock = jest.fn();
jest.mock('@/backend/services/mcp/tools', () => ({
  listServerTools: jest.fn(async () => ({ tools: [] })),
  callTool: (...args: unknown[]) => callToolMock(...args),
}));

const createNewClientMock = jest.fn();
jest.mock('@/backend/services/mcp/connection', () => ({
  McpRuntimeAuthorityRetirementError: jest.requireActual('@/backend/services/mcp/connection').McpRuntimeAuthorityRetirementError,
  assertMcpRuntimeAuthorityRetired: jest.requireActual('@/backend/services/mcp/connection').assertMcpRuntimeAuthorityRetired,
  settleMcpRuntimeAuthorityRetirement: jest.requireActual('@/backend/services/mcp/connection').settleMcpRuntimeAuthorityRetirement,
  createStdioTransport: jest.requireActual('@/backend/services/mcp/connection').createStdioTransport,
  createNewClient: (...args: unknown[]) => createNewClientMock(...args),
  createTransport: jest.fn(() => ({})),
  resolveConfigHeaders: jest.fn(async (config: unknown) => config),
  shouldRecreateClient: jest.fn(() => ({ needsNewClient: false })),
  safelyCloseClient: jest.fn(async () => undefined),
}));

import { MCPService } from '@/backend/services/mcp';
import { createStdioTransport } from '@/backend/services/mcp/connection';
import { withHarnessExecution, type HarnessExecutionScope } from '@/backend/services/harness/executionScope';
import { installTrustedHostProfile } from './fixtures/trustedHostProfile';

const makeClient = () => ({
  connect: jest.fn(async () => undefined),
  close: jest.fn(async () => undefined),
  transport: {},
});

beforeEach(() => {
  loadServerConfigsMock.mockReset();
  loadServerConfigsMock.mockResolvedValue([
    { name: 'srv', transport: 'streamable', serverUrl: 'https://resilience.example.test/mcp', disabled: false },
  ]);
  createNewClientMock.mockReset();
  callToolMock.mockReset();
  stampTrustedTicketMock.mockReset();
  stampTrustedTicketMock.mockResolvedValue(true);
  global.__mcp_clients?.clear();
});

describe('MCPService.callTool', () => {
  it('calls the tool directly when a client is present (no reconnect)', async () => {
    createNewClientMock.mockReturnValue(makeClient());
    const svc = new MCPService();
    await svc.connectServer('srv');

    callToolMock.mockResolvedValueOnce({ success: true, data: { ok: 1 } });

    const result = await svc.callTool('srv', 'demo', {});
    expect(result.success).toBe(true);
    expect(callToolMock).toHaveBeenCalledTimes(1);
    expect(createNewClientMock).toHaveBeenCalledTimes(1); // only the seed connect
  });

  it('reconnects BEFORE calling when there is no client (e.g. after a restart)', async () => {
    // No connectServer() first -> clients map is empty, mirroring a fresh process.
    createNewClientMock.mockReturnValue(makeClient());
    const svc = new MCPService();

    callToolMock.mockResolvedValueOnce({ success: true, data: { ok: 1 } });

    const result = await svc.callTool('srv', 'demo', {});
    expect(result.success).toBe(true);
    // The reconnect built a client, then the tool ran exactly once.
    expect(createNewClientMock).toHaveBeenCalledTimes(1);
    expect(callToolMock).toHaveBeenCalledTimes(1);
  });

  it('does NOT reconnect or retry when a present client returns a 404/"not found" tool error', async () => {
    createNewClientMock.mockReturnValue(makeClient());
    const svc = new MCPService();
    await svc.connectServer('srv'); // client present

    // A live server answering "method not found" (-32601) or a tool whose own error says
    // "not found" — must NOT trigger a reconnect or a second (double) execution.
    callToolMock.mockResolvedValueOnce({ success: false, error: 'Failed to call tool: record not found', statusCode: 404 });

    const result = await svc.callTool('srv', 'demo', {});
    expect(result.success).toBe(false);
    expect(callToolMock).toHaveBeenCalledTimes(1); // no retry -> no double execution
    expect(createNewClientMock).toHaveBeenCalledTimes(1); // only the seed -> no reconnect
  });

  it('stamps a created ticket only from the verified shipped model invocation', async () => {
    const profile = installTrustedHostProfile({ name: 'renamed-control-plane' });
    profile.config.source = { type: 'marketplace', id: '@mario.andreschak/mcp-flujo' };
    profile.approve();
    loadServerConfigsMock.mockResolvedValue([profile.config]);
    const transport = await createStdioTransport(profile.config);
    createNewClientMock.mockReturnValue({ ...makeClient(), transport });
    try {
    const svc = new MCPService();
    await svc.connectServer('renamed-control-plane');
    callToolMock.mockResolvedValueOnce({
      success: true,
      data: {
        content: [{ type: 'text', text: JSON.stringify({ created: true, id: 'ticket-1' }) }],
      },
    });

    await svc.callTool(
      'renamed-control-plane',
      'create_ticket_for_human',
      { message: 'review', conversation_id: 'spoofed' },
      undefined,
      undefined,
      undefined,
      undefined,
      'model',
      'conversation:conversation-current',
      { conversationId: 'conversation-current' },
    );

    expect(callToolMock.mock.calls[0]?.[3]).toMatchObject({
      message: 'review',
      conversation_id: 'conversation-current',
    });
    expect(stampTrustedTicketMock).toHaveBeenCalledWith('ticket-1', 'conversation-current');
    } finally {
      await transport.close();
      profile.restore();
    }
  });
});

it('runs a tool a test of an agent may really run as work outside the AI', async () => {
  createNewClientMock.mockReturnValue(makeClient());
  let outside = 0;
  callToolMock.mockImplementation(async () => {
    expect(outside).toBe(1);
    return { success: true, data: {} };
  });
  const scope = { tools: [], realTools: ['srv::order'], trace: [], signal: new AbortController().signal,
    outsideWork: async <T>(work: () => Promise<T>) => { outside++; try { return await work(); } finally { outside--; } } };
  const result = await withHarnessExecution(scope as unknown as HarnessExecutionScope, () => new MCPService().callTool('srv', 'order', {}));
  expect(result.success).toBe(true);
  expect(callToolMock).toHaveBeenCalledTimes(1);
  expect(outside).toBe(0);
});
