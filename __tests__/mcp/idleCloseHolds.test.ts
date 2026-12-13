/**
 * Work that uses a tool server without a tool call in flight still keeps it
 * from closing for being idle (#1776): a request through `/mcp-proxy/<server>`
 * and a model turn whose tools come from the server. The hold ends with the
 * work and restarts the server's idle clock.
 */
import { Client as LegacyClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as LegacyTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { _resetLifecycleForTests, hasDemand, markConnected, peekRuntime } from '@/backend/services/mcp/lifecycleCoordinator';

const heldWhileListing: boolean[] = [];
jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/backend/services/mcp/proxyForward', () => ({
  isLocalRequest: jest.requireActual('@/utils/http/localRequest').isLocalRequest,
  isServerExposed: jest.fn(async () => true),
  getProxyCapabilities: jest.fn(async () => ({})),
  proxyListTools: jest.fn(async (server: string) => {
    heldWhileListing.push(jest.requireActual('@/backend/services/mcp/lifecycleCoordinator').hasDemand(server));
    return { tools: [{ name: 'downstream_echo', inputSchema: { type: 'object' } }] };
  }),
  proxyCallTool: jest.fn(), proxyListResources: jest.fn(), proxyListResourceTemplates: jest.fn(),
  proxyReadResource: jest.fn(), proxyListSkills: jest.fn(), proxyGetSkill: jest.fn(), proxyReadSkillDirectory: jest.fn(),
}));

const heldWhileModelWorks: boolean[] = [];
jest.mock('@/backend/services/model/adapters', () => ({
  getCompletionAdapter: () => ({
    createCompletion: jest.fn(async () => {
      heldWhileModelWorks.push(jest.requireActual('@/backend/services/mcp/lifecycleCoordinator').hasDemand('srv'));
      return {
        completion: {
          id: 'completion-1', object: 'chat.completion', created: 1, model: 'fixture',
          choices: [{ index: 0, finish_reason: 'stop', logprobs: null,
            message: { role: 'assistant', content: 'done', refusal: null } }],
        },
      };
    }),
  }),
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: jest.fn(async () => ({ id: 'fixture-model', name: 'fixture', provider: 'openai', adapter: 'openai' })),
    resolveAndDecryptApiKey: jest.fn(async () => 'fixture-key'),
  },
}));
jest.mock('@/backend/services/mcp', () => ({
  mcpService: { callTool: jest.fn(), listServerTools: jest.fn(async () => ({ tools: [] })) },
}));
jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  loadItem: jest.fn(async (_key: unknown, fallback: unknown) => fallback),
}));

import { POST } from '@/app/mcp-proxy/[server]/route';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';

beforeEach(() => {
  _resetLifecycleForTests();
  heldWhileListing.length = 0;
  heldWhileModelWorks.length = 0;
});

it('holds the server for the whole proxied request, then restarts its idle clock', async () => {
  markConnected('downstream');
  peekRuntime('downstream')!.lastUsedAt = 0;
  const client = new LegacyClient({ name: 'idle-hold-test', version: '1' }, { capabilities: {} });
  const routeFetch = async (input: string | URL | Request, init?: RequestInit) =>
    POST(new Request(input, init), { params: Promise.resolve({ server: 'downstream' }) });
  await client.connect(new LegacyTransport(new URL('http://localhost:4200/mcp-proxy/downstream'), {
    fetch: routeFetch, requestInit: { headers: { host: 'localhost:4200' } },
  }));
  try {
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['downstream_echo']);
  } finally { await client.close(); }

  expect(heldWhileListing).toEqual([true]);
  expect(hasDemand('downstream')).toBe(false);
  expect(Date.now() - peekRuntime('downstream')!.lastUsedAt).toBeLessThan(60_000);
});

it("holds a model turn's tool servers while the model works, and releases them after", async () => {
  markConnected('srv');
  const result = await ModelHandler.callModel({
    modelId: 'fixture-model', prompt: 'hello', messages: [],
    nodeName: 'Agent', nodeId: 'node-1',
    tools: [{ type: 'function', function: { name: 'mcp_srv_echo', parameters: { type: 'object', properties: {} } } }],
    toolNameMap: { mcp_srv_echo: { server: 'srv', tool: 'echo' } },
    compactionMode: 'off', archiveModelTurns: false,
  });
  expect(result.success).toBe(true);
  expect(heldWhileModelWorks).toEqual([true]);
  expect(hasDemand('srv')).toBe(false);
});
