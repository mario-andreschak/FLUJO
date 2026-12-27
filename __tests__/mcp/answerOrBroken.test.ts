/**
 * An app of another computer answers a tool call over a stream. That FLUJO is closed while the tool works, and is open
 * again a moment later: the chat here went on waiting for an answer that nobody would send, for days.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MCPServerConfig } from '@/shared/types/mcp';

const mockSaved = { configs: [] as MCPServerConfig[] };
jest.mock('@/backend/utils/resolveGlobalVars', () => ({ resolveGlobalVars: jest.fn(async (value: unknown) => value) }));
jest.mock('@/backend/services/mcp/config', () => ({
  loadServerConfigs: jest.fn(async () => mockSaved.configs),
  saveConfig: jest.fn(async () => ({ success: true })),
}));

import { MCPService } from '@/backend/services/mcp';
import { callTool } from '@/backend/services/mcp/tools';

const ANSWERS: Record<string, object> = {
  initialize: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'shop', version: '1' } },
  'tools/list': { tools: ['breaks', 'ends', 'answers'].map(name => ({ name, inputSchema: { type: 'object' } })) },
  ping: {},
};

const app = http.createServer(async (request, response) => {
  let text = '';
  for await (const part of request) text += part;
  if (request.method !== 'POST') { response.writeHead(405).end(); return; }
  const { id, method, params } = JSON.parse(text) as { id?: number; method: string; params?: { name?: string } };
  if (id === undefined) { response.writeHead(202).end(); return; }
  if (method !== 'tools/call') {
    const result = ANSWERS[method];
    response.writeHead(result ? 200 : 404, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id, ...(result ? { result } : { error: { code: -32601, message: 'Method not found' } }) }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write(': works\n\n');
  if (params?.name === 'answers') {
    const answer = `data: ${JSON.stringify({ result: { content: [{ type: 'text', text: 'Grüße' }] }, jsonrpc: '2.0', id })}\r\n\r\n`;
    for (const byte of Buffer.from(answer)) response.write(Buffer.from([byte]));
  }
  setTimeout(() => { if (params?.name === 'breaks') response.destroy(); else response.end(); }, 50);
});

const service = new MCPService();
beforeAll(async () => {
  await new Promise<void>(resolve => { app.listen(0, '127.0.0.1', resolve); });
  mockSaved.configs = [{
    name: 'shop', transport: 'streamable', serverUrl: `http://127.0.0.1:${(app.address() as AddressInfo).port}/mcp`,
    env: {}, rootPath: '', disabled: false, _buildCommand: '', _installCommand: '',
  } as MCPServerConfig];
  await service.connectServer('shop');
}, 30_000);
afterAll(async () => {
  await service.disconnectServer('shop');
  await new Promise(resolve => { app.close(resolve); app.closeAllConnections(); });
});

const call = (tool: string) => callTool(service.getClient('shop')!, 'shop', tool, {});

it.each(['breaks', 'ends'])('says that the outcome is unknown when the stream of a call %s without its answer', async (tool) => {
  const result = await call(tool);
  expect(result).toMatchObject({ success: false, errorType: 'server-gone', statusCode: 504 });
  expect(result.error).toContain('The connection to "shop" broke while this tool call ran');
});

it('hands on an answer that comes in the smallest pieces', async () => {
  expect(await call('answers')).toMatchObject({ success: true, data: { content: [{ type: 'text', text: 'Grüße' }] } });
});
