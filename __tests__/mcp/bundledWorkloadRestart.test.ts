import type { Client } from '@modelcontextprotocol/sdk/client/index.js';

const mockEndsWithin = jest.fn((_serverName: string, _withinMs: number) => false);
jest.mock('@/backend/services/mcp/trustedHost', () => ({
  bundledWorkloadEndsWithin: (serverName: string, withinMs: number) => mockEndsWithin(serverName, withinMs),
}));

import {
  BUNDLED_RESTART_BEFORE_END_MS,
  _resetPoolForTests,
  acquireLease,
  holdServers,
  pinServer,
  unpinServer,
} from '@/backend/services/mcp/mcpLeasePool';
import { _resetLifecycleForTests } from '@/backend/services/mcp/lifecycleCoordinator';

/**
 * The bundled FLUJO server's access ends five minutes after it starts and is
 * never extended. A request must not run into that end: the pool starts the
 * server again first, as long as nothing else is using it.
 */
function backendWith(connected: Client) {
  let current: Client | undefined = connected;
  const fresh = {} as Client;
  const backend = {
    getClient: jest.fn(() => current),
    connectServer: jest.fn(async () => { current = fresh; return { success: true }; }),
    disconnectServer: jest.fn(async () => { current = undefined; return { success: true }; }),
    isServerDisabled: jest.fn(async () => false),
  };
  return { backend, fresh };
}

describe('restarting the bundled FLUJO server before its access ends', () => {
  afterEach(() => {
    _resetPoolForTests();
    _resetLifecycleForTests();
    mockEndsWithin.mockReset().mockReturnValue(false);
  });

  it('keeps using a connection whose access has time left', async () => {
    const old = {} as Client;
    const { backend } = backendWith(old);
    const acquired = await acquireLease(backend, 'flujo');
    expect(acquired.lease?.client).toBe(old);
    expect(backend.disconnectServer).not.toHaveBeenCalled();
    expect(mockEndsWithin).toHaveBeenCalledWith('flujo', BUNDLED_RESTART_BEFORE_END_MS);
    acquired.lease?.release();
  });

  it('starts the server again when its access is about to end and nothing uses it', async () => {
    mockEndsWithin.mockReturnValue(true);
    const old = {} as Client;
    const { backend, fresh } = backendWith(old);
    const acquired = await acquireLease(backend, 'flujo');
    expect(backend.disconnectServer).toHaveBeenCalledWith('flujo');
    expect(backend.connectServer).toHaveBeenCalledWith('flujo');
    expect(acquired.lease?.client).toBe(fresh);
    acquired.lease?.release();
  });

  it('starts it again inside a proxy request, which holds the server itself', async () => {
    mockEndsWithin.mockReturnValue(true);
    const old = {} as Client;
    const { backend, fresh } = backendWith(old);
    const release = await holdServers(['flujo'], 'mcp-proxy');
    const acquired = await acquireLease(backend, 'flujo');
    expect(backend.disconnectServer).toHaveBeenCalledWith('flujo');
    expect(acquired.lease?.client).toBe(fresh);
    acquired.lease?.release();
    release();
  });

  it('never closes a connection a subscription or task pins', async () => {
    mockEndsWithin.mockReturnValue(true);
    const old = {} as Client;
    const { backend } = backendWith(old);
    pinServer('flujo', 'subscription');
    const acquired = await acquireLease(backend, 'flujo');
    expect(backend.disconnectServer).not.toHaveBeenCalled();
    expect(acquired.lease?.client).toBe(old);
    acquired.lease?.release();
    unpinServer('flujo', 'subscription');
  });

  it('never closes a connection another request is still using', async () => {
    const old = {} as Client;
    const { backend } = backendWith(old);
    const first = await acquireLease(backend, 'flujo');
    mockEndsWithin.mockReturnValue(true);
    const second = await acquireLease(backend, 'flujo');
    expect(backend.disconnectServer).not.toHaveBeenCalled();
    expect(second.lease?.client).toBe(old);
    first.lease?.release();
    second.lease?.release();
  });
});
