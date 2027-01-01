/**
 * Older web apps answer the first question of the newer protocol in many ways. Whatever they
 * answer, the classic handshake is tried once, and the way that worked is used again.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MCPServerConfig } from '@/shared/types/mcp';

jest.mock('@/backend/services/mcp/config', () => {
  const state = { configs: [] as unknown[] };
  return {
    __configState: state,
    loadServerConfigs: jest.fn(async () => state.configs),
    saveConfig: jest.fn(async () => ({ success: true })),
  };
});
jest.mock('@/utils/mcp/testConnectionTimeout', () => ({
  ...jest.requireActual('@/utils/mcp/testConnectionTimeout'),
  getTestConnectionTimeoutMs: jest.fn(() => 1_000),
}));

import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { MCPService } from '@/backend/services/mcp';
import { negotiatedProtocolVersion } from '@/backend/services/mcp/negotiatingClient';
import { forgetVersionNegotiationForTests, noteConnectFailure, takeClassicHandshakeRetry } from '@/backend/services/mcp/versionNegotiation';
import * as configModule from '@/backend/services/mcp/config';

type Answer = (response: http.ServerResponse, request: http.IncomingMessage) => void;
const status = (code: number): Answer => response => { response.writeHead(code); response.end('no such method'); };
const answers: Array<[string, Answer]> = [
  ...[400, 403, 404, 406, 422, 500, 501, 502, 503].map((code): [string, Answer] => [`HTTP ${code}`, status(code)]),
  ['an empty answer', response => { response.writeHead(200, { 'content-type': 'application/json' }); response.end(); }],
  ['a page', response => { response.writeHead(200, { 'content-type': 'text/html' }); response.end('<p>Hello</p>'); }],
  ['a closed connection', (_response, request) => { request.socket.destroy(); }],
];

let server: http.Server;
let asked: string[];
let service: MCPService;
let config: MCPServerConfig;

async function startApp(toQuestion: Answer, toInitialize?: Answer) {
  asked = [];
  server = http.createServer(async (request, response) => {
    if (request.method !== 'POST') { response.writeHead(405); response.end(); return; }
    let body = '';
    for await (const chunk of request) body += chunk;
    const message = JSON.parse(body) as { id?: number; method: string; params?: { protocolVersion?: string } };
    asked.push(message.method);
    if (message.method === 'server/discover') { toQuestion(response, request); return; }
    if (message.method === 'initialize' && toInitialize) { toInitialize(response, request); return; }
    if (message.id === undefined) { response.writeHead(202); response.end(); return; }
    const result = message.method === 'initialize'
      ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'older', version: '1' } }
      : { tools: [{ name: 'echo', inputSchema: { type: 'object', properties: {} } }] };
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
  });
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
  config = { name: 'older', transport: 'streamable', disabled: false, _buildCommand: '', _installCommand: '', env: {},
    serverUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp` } as unknown as MCPServerConfig;
  (configModule as unknown as { __configState: { configs: unknown[] } }).__configState.configs = [config];
}

beforeEach(() => {
  forgetVersionNegotiationForTests();
  service = new MCPService();
});

afterEach(async () => {
  await service.disconnectServer('older').catch(() => undefined);
  server.closeAllConnections();
  await new Promise(resolve => { server.close(resolve); });
});

test.each(answers)('an older web app that answers the first question with %s is connected', async (_name, answer) => {
  await startApp(answer);
  expect(await service.connectServer('older')).toMatchObject({ success: true });
  expect(negotiatedProtocolVersion(service.getClient('older')!)).not.toBe('2026-07-28');
  expect((await service.listServerTools('older')).tools?.map(tool => tool.name)).toEqual(['echo']);
});

test('the way that worked is used again, without the first question', async () => {
  await startApp(status(500));
  await service.connectServer('older');
  await service.disconnectServer('older');
  asked = [];
  expect(await service.connectServer('older')).toMatchObject({ success: true });
  expect(asked[0]).toBe('initialize');
});

test('when neither way works, the answer to the classic handshake is told, and both are tried again later', async () => {
  await startApp(status(500), response => { response.writeHead(418); response.end('I am a teapot'); });
  const result = await service.connectServer('older');
  expect(result.success).toBe(false);
  expect(result.error).toContain('teapot');
  expect(result.error).not.toContain('Version negotiation');
  expect(asked).toEqual(['server/discover', 'initialize']);
  await service.connectServer('older');
  expect(asked.slice(2)).toEqual(['server/discover', 'initialize']);
});

test('an app that asks for a sign-in is not asked a second time', async () => {
  await startApp(status(401));
  expect(await service.connectServer('older')).toMatchObject({ success: false, requiresAuthentication: true });
  expect(asked.filter(method => method === 'initialize')).toEqual([]);
});

test('an app that says nothing to the first question is connected, in the test and afterwards', async () => {
  await startApp(() => {});
  expect(await service.testConnection(config)).toMatchObject({ success: true, data: { toolCount: 1 } });

  forgetVersionNegotiationForTests();
  // eslint-disable-next-line flujo/test-waits-without-times -- falling back when the version probe times out is what is tested here
  const client = new Client({ name: 'quiet', version: '1' }, { versionNegotiation: { mode: 'auto', probe: { timeoutMs: 50 } } });
  const silence = await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`)))
    .then(() => undefined, (error: unknown) => error);
  noteConnectFailure(config, silence);
  expect(takeClassicHandshakeRetry('older')).toBe(true);
  expect(await service.connectServer('older')).toMatchObject({ success: true });
});
