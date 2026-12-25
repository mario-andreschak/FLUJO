/**
 * An HTTP app may answer "method not found" with an HTTP error status, as Firecrawl does.
 * That declines one request; FLUJO took it for a broken connection and dropped the app.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MCPServerConfig } from '@/shared/types/mcp';

const mockSaved = { configs: [] as MCPServerConfig[] };
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: jest.fn(async () => mockSaved.configs),
  saveConfig: jest.fn(async () => ({ success: true })),
}));

import { MCPService } from '@/backend/services/mcp';
import { mcpProtocolError } from '@/backend/services/mcp/protocolErrors';

const ANSWERS: Record<string, object> = {
  initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {}, resources: {} }, serverInfo: { name: 'shop', version: '1' } },
  'tools/list': { tools: [{ name: 'find', inputSchema: { type: 'object' } }] },
};

const declined: string[] = [];
const app = http.createServer(async (request, response) => {
  let text = '';
  for await (const part of request) text += part;
  if (request.method !== 'POST') { response.writeHead(405).end(); return; }
  const { id, method } = JSON.parse(text) as { id?: number; method: string };
  if (id === undefined) { response.writeHead(202).end(); return; }
  const result = ANSWERS[method];
  if (!result) declined.push(method);
  response.writeHead(result ? 200 : 404, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }) }));
});

beforeAll(() => new Promise<void>(resolve => { app.listen(0, '127.0.0.1', resolve); }));
afterAll(() => new Promise(resolve => { app.close(resolve); app.closeAllConnections(); }));

it('tells an answer to one request from a connection that is gone', () => {
  const posted = (code: number) => new Error(`Error POSTing to endpoint: {"jsonrpc":"2.0","id":3,"error":{"code":${code},"message":"No"}}`);
  expect(mcpProtocolError(posted(-32601))).toEqual({ code: -32601 });
  expect(mcpProtocolError(posted(-32001))).toBeUndefined();
  expect(mcpProtocolError(new Error('Error POSTing to endpoint: <html>Bad gateway</html>'))).toBeUndefined();
  expect(mcpProtocolError(new Error('fetch failed'))).toBeUndefined();
});

it('stays connected when an app declines one request', async () => {
  mockSaved.configs = [{
    name: 'shop', transport: 'streamable', serverUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}/mcp`,
    env: {}, rootPath: '', disabled: false, _buildCommand: '', _installCommand: '',
  } as MCPServerConfig];
  const service = new MCPService();
  try {
    expect(await service.connectServer('shop')).toMatchObject({ success: true });
    const client = service.getClient('shop');
    expect(await service.listServerResourceTemplates('shop')).toEqual({ resourceTemplates: [] });
    expect(declined).toContain('resources/templates/list');
    expect(service.getClient('shop') === client).toBe(true);
  } finally {
    await service.disconnectServer('shop');
  }
}, 30000);
