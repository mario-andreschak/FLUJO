/**
 * Regression test for MCPService.getServerStatus during startup.
 *
 * On launch, FLUJO connects enabled MCP servers one at a time, which can take a
 * few seconds. Previously a server that hadn't been reached yet reported
 * "configured but not connected" (status: 'error') - so every card on the MCP
 * page showed a scary error until the user manually refreshed. getServerStatus
 * now reports a transient 'connecting' status while the backend is still
 * starting up (or an attempt is in flight), which the MCP page renders as a
 * spinner and auto-polls until it settles.
 *
 * These tests drive the real MCPService against mocked config/connection/tools
 * layers, and control the global startup flags the service reads.
 */

jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(async (v: unknown) => v),
}));

jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: jest.fn(async () => [
    { name: 'srv', transport: 'stdio', command: 'x', args: [], env: {}, disabled: false },
  ]),
  saveConfig: jest.fn(async () => ({ success: true })),
}));

jest.mock('@/backend/services/mcp/tools', () => ({
  listServerTools: jest.fn(),
  callTool: jest.fn(),
}));

jest.mock('@/backend/services/mcp/connection', () => ({
  McpRuntimeAuthorityRetirementError: jest.requireActual('@/backend/services/mcp/connection').McpRuntimeAuthorityRetirementError,
  assertMcpRuntimeAuthorityRetired: jest.requireActual('@/backend/services/mcp/connection').assertMcpRuntimeAuthorityRetired,
  settleMcpRuntimeAuthorityRetirement: jest.requireActual('@/backend/services/mcp/connection').settleMcpRuntimeAuthorityRetirement,
  createNewClient: jest.fn(),
  createTransport: jest.fn(() => ({})),
  resolveConfigHeaders: jest.fn(async (config: unknown) => config),
  shouldRecreateClient: jest.fn(() => ({ needsNewClient: false })),
  safelyCloseClient: jest.fn(async () => undefined),
}));

// Hit on the error-fallback path only; keep it cheap and output-less so the
// fallback resolves to the generic "not connected" error.

import { MCPService } from '@/backend/services/mcp';
import { loadServerConfigs } from '@/backend/services/mcp/config';
import { createTransport } from '@/backend/services/mcp/connection';
import { NOT_RUNNING_MESSAGE } from '@/backend/services/mcp/serverStatus';
import { _resetLifecycleForTests, markConnected } from '@/backend/services/mcp/lifecycleCoordinator';

beforeEach(() => {
  // Reset the cross-instance globals the service reads, so each test starts clean.
  global.__mcp_clients?.clear();
  global.__mcp_connecting?.clear();
  global.__mcp_starting_up = false;
});

describe('MCPService.getServerStatus startup "connecting" state', () => {
  it('reports "connecting" for an enabled, not-yet-connected server while the backend is starting up', async () => {
    global.__mcp_starting_up = true;
    const svc = new MCPService();

    const status = await svc.getServerStatus('srv');

    expect(status.status).toBe('connecting');
  });

  it('reports "connecting" while a connection attempt is in flight, even after startup completes', async () => {
    global.__mcp_starting_up = false;
    global.__mcp_connecting!.add('srv');
    const svc = new MCPService();

    const status = await svc.getServerStatus('srv');

    expect(status.status).toBe('connecting');
  });

  it('does NOT mask a real connection failure as "connecting" during startup', async () => {
    global.__mcp_starting_up = true;
    const svc = new MCPService();
    // Simulate a failed attempt having recorded its error (as connectServer does).
    (svc as unknown as { lastConnectionError: Map<string, string> })
      .lastConnectionError.set('srv', 'spawn x ENOENT');

    const status = await svc.getServerStatus('srv');

    expect(status.status).toBe('error');
    expect(status.message).toContain('spawn x ENOENT');
  });

  it('reports a server that never started as waiting for its first use once startup is complete', async () => {
    global.__mcp_starting_up = false;
    const svc = new MCPService();

    const status = await svc.getServerStatus('srv');

    expect(status).toMatchObject({ status: 'disconnected', message: NOT_RUNNING_MESSAGE });
  });

  it('waits for a key instead of starting an app that cannot work without it', async () => {
    const config = { name: 'srv', transport: 'stdio', command: 'x', args: [], env: {}, disabled: false, requiredValues: ['API_KEY'] };
    (loadServerConfigs as jest.Mock).mockResolvedValueOnce([config]).mockResolvedValueOnce([config]);
    const svc = new MCPService();
    expect(await svc.connectServer('srv')).toMatchObject({ success: false, error: expect.stringContaining('API_KEY') });
    expect(createTransport).not.toHaveBeenCalled();
    expect(await svc.getServerStatus('srv')).toMatchObject({ status: 'requires_authentication', message: expect.stringContaining('API_KEY') });
  });

  it('still reports a server that stopped by itself as an error', async () => {
    global.__mcp_starting_up = false;
    _resetLifecycleForTests();
    markConnected('srv');
    try {
      const status = await new MCPService().getServerStatus('srv');
      expect(status.status).toBe('error');
    } finally {
      _resetLifecycleForTests();
    }
  });
});
