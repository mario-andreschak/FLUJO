/** @jest-environment node */
import { NextRequest } from 'next/server';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));
const forceReconnect = jest.fn();
const updateServerConfig = jest.fn();
jest.mock('@/backend/services/mcp', () => ({
  mcpService: { forceReconnect: (name: string) => forceReconnect(name), updateServerConfig: () => updateServerConfig() },
}));

import { POST } from '@/app/api/mcp/servers/[name]/restart/route';

const restart = (name: string) => POST(
  new NextRequest(`http://localhost/api/mcp/servers/${encodeURIComponent(name)}/restart`, { method: 'POST' }),
  { params: Promise.resolve({ name }) },
);

describe('POST /api/mcp/servers/[name]/restart', () => {
  it('starts the app anew and leaves its settings alone', async () => {
    forceReconnect.mockResolvedValueOnce({ success: true });
    expect(await (await restart('My notes')).json()).toEqual({ success: true });
    expect(forceReconnect).toHaveBeenCalledWith('My notes');
    expect(updateServerConfig).not.toHaveBeenCalled();
  });

  it('passes on why the app did not start', async () => {
    forceReconnect.mockResolvedValueOnce({ success: false, error: 'command not found: uvx' });
    expect(await (await restart('notes')).json()).toEqual({ success: false, error: 'command not found: uvx' });
  });
});
