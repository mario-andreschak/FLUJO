/** An app at an address that lets nobody in without a key or a sign-in says so. It read "The app has stopped". */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MCPServerConfig, MCPStreamableConfig } from '@/shared/types/mcp';

const mockSaved = { configs: [] as MCPServerConfig[] };
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: jest.fn(async () => mockSaved.configs),
  saveConfig: jest.fn(async (configs: Map<string, MCPServerConfig>) => { mockSaved.configs = [...configs.values()]; return { success: true }; }),
}));

import { MCPService } from '@/backend/services/mcp';

const doors: Record<string, string | undefined> = {
  '/key': undefined,
  '/bearer': 'Bearer realm="notes"',
  '/page': 'Bearer error="invalid_token", resource_metadata="http://127.0.0.1/.well-known/oauth-protected-resource/page"',
};
const app = http.createServer((request, response) => {
  request.resume();
  const challenge = doors[request.url ?? ''];
  response.writeHead(401, { 'content-type': 'application/json', ...(challenge ? { 'www-authenticate': challenge } : {}) }).end('{"error":"no"}');
});
beforeAll(() => new Promise<void>(resolve => { app.listen(0, '127.0.0.1', resolve); }));
afterAll(() => new Promise(resolve => { app.close(resolve); app.closeAllConnections(); }));

const statusOf = async (at: string, headers?: Record<string, string>) => {
  mockSaved.configs = [{
    name: 'notes', transport: 'streamable', serverUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}${at}`, headers,
    env: {}, rootPath: '', disabled: false, _buildCommand: '', _installCommand: '',
  } as MCPServerConfig];
  global.__mcp_starting_up = false;
  const service = new MCPService();
  expect(await service.connectServer('notes')).toMatchObject({ success: false, requiresAuthentication: true });
  return service.getServerStatus('notes');
};

it.each([['/key'], ['/bearer']])('names the refusal of an app that wants a key (%s)', async at => {
  const status = await statusOf(at);
  expect(status).toMatchObject({ status: 'error', message: expect.stringMatching(/\b401\b/) });
  expect(status).not.toHaveProperty('errorCode');
});

it('names the refusal of a key that was sent along', async () => {
  expect(await statusOf('/page', { Authorization: 'Bearer old' })).toMatchObject({ status: 'error', message: expect.stringMatching(/\b401\b/) });
  expect((mockSaved.configs[0] as MCPStreamableConfig).oauthScopes).toBeUndefined();
});

it('offers the sign-in of an app on the own computer or network', async () => {
  expect(await statusOf('/page')).toMatchObject({ status: 'requires_authentication' });
});
