/**
 * Regression test for ToolHandler.processMCPNodes.
 *
 * Background: a ProcessNode wired to an MCP server gets that server's tools from
 * processMCPNodes(). The original implementation silently `continue`d whenever tool
 * listing returned zero tools - including the failure case where the underlying MCP
 * connection had gone stale. The node then ran with ONLY its handoff tool and the model
 * (truthfully) reported it had no tools. This made tools appear to "randomly" come and go.
 *
 * These tests pin the corrected contract:
 *   - a connection failure is propagated, not swallowed
 *   - a tool-listing failure is propagated, not swallowed
 *   - a genuinely empty (but successful) tool list is still treated as success
 *   - enabled tools are namespaced and returned on the happy path
 */

// processMCPNodes talks to the singleton MCP service; stub it so we control connect/list.
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    connectServer: jest.fn(),
    listServerTools: jest.fn(),
    listServerResources: jest.fn(),
    listServerResourceTemplates: jest.fn(),
    getServerStatus: jest.fn(),
    setNodeRoots: jest.fn(),
    setToolSchemaHash: jest.fn(),
    getClientGeneration: jest.fn(() => 1),
    loadServerConfigs: jest.fn(),
  },
}));

jest.mock('@/shared/types/runResources', () => ({
  DEFAULT_RUN_RESOURCE_SETTINGS: {
    textThresholdChars: 8192,
    autoCaptureEnabled: true,
    replaceLargeTextWithStub: false,
  },
}));

import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { mcpService } from '@/backend/services/mcp';
import { LIST_MCP_RESOURCES_TOOL_NAME } from '@/backend/execution/flow/handlers/mcpResourceTools';

const mockService = mcpService as unknown as {
  connectServer: jest.Mock;
  listServerTools: jest.Mock;
  listServerResources: jest.Mock;
  listServerResourceTemplates: jest.Mock;
  getServerStatus: jest.Mock;
  setToolSchemaHash: jest.Mock;
  getClientGeneration: jest.Mock;
  loadServerConfigs: jest.Mock;
};

const mcpNode = (boundServer: string, enabledTools: string[]) => ({
  id: 'mcp-node-1',
  properties: { boundServer, enabledTools },
});

beforeEach(() => {
  jest.clearAllMocks();
  // Default: no resources (graceful fallback for all existing tests)
  mockService.listServerResources?.mockResolvedValue({ resources: [] });
  mockService.listServerResourceTemplates?.mockResolvedValue({ resourceTemplates: [] });
  mockService.loadServerConfigs.mockResolvedValue(['demo-mcp-server'].map((name) => ({ name })));
});

describe('ToolHandler.processMCPNodes', () => {
  it('returns namespaced tools filtered by enabledTools on the happy path', async () => {
    mockService.connectServer.mockResolvedValue({ success: true });
    mockService.listServerTools.mockResolvedValue({
      tools: [
        {
          name: 'demo_read',
          description: 'read source',
          inputSchema: { type: 'object' },
          annotations: { readOnlyHint: true, openWorldHint: false },
        },
        { name: 'demo_search', description: 'search', inputSchema: { type: 'object' } },
        { name: 'not_enabled', description: 'nope', inputSchema: {} },
      ],
    });

    const result = await ToolHandler.processMCPNodes({
      mcpNodes: [mcpNode('demo-mcp-server', ['demo_read', 'demo_search'])] as any,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    const names = result.value.availableTools.map(t => t.name);
    // Tools are namespaced with the OpenAI-safe scheme (#16) and carry server +
    // originalName so the call can be decoded later.
    expect(names).toEqual([
      encodeToolName('demo-mcp-server', 'demo_read'),
      encodeToolName('demo-mcp-server', 'demo_search'),
    ]);
    expect(result.value.availableTools.map(t => ({ server: t.server, originalName: t.originalName }))).toEqual([
      { server: 'demo-mcp-server', originalName: 'demo_read' },
      { server: 'demo-mcp-server', originalName: 'demo_search' },
    ]);
    expect(result.value.availableTools[0]).toMatchObject({
      nodeId: 'mcp-node-1',
      annotations: { readOnlyHint: true, openWorldHint: false },
    });
    for (const name of names) {
      expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    }
  });

  it('propagates a connection failure instead of silently returning no tools', async () => {
    mockService.loadServerConfigs.mockResolvedValue([{ name: 'demo-mcp-server' }]);
    mockService.connectServer.mockResolvedValue({ success: false, error: 'server down' });

    const result = await ToolHandler.processMCPNodes({
      mcpNodes: [mcpNode('demo-mcp-server', ['demo_read'])] as any,
    });

    expect(result.success).toBe(false);
    if (result.success) throw new Error('expected failure');
    expect(result.error.code).toBe('server_connection_failed');
    // We must NOT have proceeded to list tools after a failed connect.
    expect(mockService.listServerTools).not.toHaveBeenCalled();
  });

  it('goes on without an app that was deleted, and says so when the list of apps could not be read', async () => {
    mockService.connectServer.mockResolvedValue({ success: true });
    mockService.listServerTools.mockResolvedValue({ tools: [{ name: 'demo_read', inputSchema: { type: 'object' } }] });
    const both = { mcpNodes: [mcpNode('deleted-app', ['demo_read']), mcpNode('demo-mcp-server', ['demo_read'])] as any };

    const result = await ToolHandler.processMCPNodes(both);
    expect(result).toMatchObject({ success: true, value: { availableTools: [{ server: 'demo-mcp-server' }] } });
    expect(mockService.connectServer.mock.calls.map(([server]) => server)).toEqual(['demo-mcp-server']);

    mockService.connectServer.mockImplementation(async (server: string) => ({ success: server !== 'deleted-app' }));
    mockService.loadServerConfigs.mockResolvedValue({ success: false, error: 'busy' });
    await expect(ToolHandler.processMCPNodes(both)).resolves.toMatchObject({ success: false, error: { code: 'server_connection_failed' } });
  });

  it('says that the app is off when that is why the connection failed', async () => {
    mockService.loadServerConfigs.mockResolvedValue([{ name: 'demo-mcp-server', disabled: true }]);
    mockService.connectServer.mockResolvedValue({ success: false, error: 'no' });
    expect(await ToolHandler.processMCPNodes({ mcpNodes: [mcpNode('demo-mcp-server', ['demo_read'])] as any })).toMatchObject({ error: { code: 'app-off' } });
  });

  it('says that the app is signed out when that is why the connection failed', async () => {
    mockService.loadServerConfigs.mockResolvedValue([{ name: 'demo-mcp-server' }]);
    mockService.connectServer.mockResolvedValue({ success: false, error: 'no', requiresAuthentication: true });
    expect(await ToolHandler.processMCPNodes({ mcpNodes: [mcpNode('demo-mcp-server', ['demo_read'])] as any })).toMatchObject({ error: { code: 'app-signed-out' } });
  });

  it('names the app it was preparing when something else breaks', async () => {
    mockService.loadServerConfigs.mockResolvedValue([{ name: 'demo-mcp-server' }, { name: 'files' }]);
    mockService.listServerTools.mockResolvedValue({ tools: [] });
    mockService.connectServer.mockResolvedValueOnce({ success: true }).mockRejectedValueOnce(new Error('EMFILE: too many open files'));
    expect(await ToolHandler.processMCPNodes({ mcpNodes: [mcpNode('demo-mcp-server', []), mcpNode('files', [])] as any }))
      .toMatchObject({ error: { serverName: 'files', message: expect.stringContaining('EMFILE') } });
  });

  it('hides merged fixed parameters from the model schema and carries their effective values', async () => {
    mockService.connectServer.mockResolvedValue({ success: true });
    mockService.loadServerConfigs.mockResolvedValue([{
      name: 'demo-mcp-server',
      toolParameterPresets: { demo_search: { tenant: '${global:TENANT}', limit: 10 } },
    }]);
    mockService.listServerTools.mockResolvedValue({
      tools: [{
        name: 'demo_search',
        inputSchema: {
          type: 'object',
          properties: {
            tenant: { type: 'string' },
            limit: { type: 'integer' },
            query: { type: 'string' },
          },
          required: ['tenant', 'query'],
        },
      }],
    });

    const result = await ToolHandler.processMCPNodes({
      mcpNodes: [{
        id: 'mcp-node-1',
        properties: {
          boundServer: 'demo-mcp-server',
          enabledTools: ['demo_search'],
          toolParameterPresets: { demo_search: { limit: 25 } },
        },
      }] as any,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    expect(result.value.availableTools[0]).toMatchObject({
      presetArgs: { tenant: '${global:TENANT}', limit: 25 },
      inputSchema: {
        type: 'object',
        properties: { query: { type: 'string' } },
        required: ['query'],
      },
    });
  });

  it('propagates a tool-listing failure instead of silently returning no tools', async () => {
    mockService.connectServer.mockResolvedValue({ success: true });
    // Mirrors a dead streamable-HTTP session that even the reconnect/retry could not recover.
    mockService.listServerTools.mockResolvedValue({ tools: [], error: 'fetch failed' });

    const result = await ToolHandler.processMCPNodes({
      mcpNodes: [mcpNode('demo-mcp-server', ['demo_read'])] as any,
    });

    expect(result.success).toBe(false);
    if (result.success) throw new Error('expected failure');
    expect(result.error.code).toBe('list_tools_failed');
  });

  it('treats a successful-but-empty tool list as success (no enabled tools available)', async () => {
    mockService.connectServer.mockResolvedValue({ success: true });
    mockService.listServerTools.mockResolvedValue({ tools: [] });

    const result = await ToolHandler.processMCPNodes({
      mcpNodes: [mcpNode('demo-mcp-server', ['demo_read'])] as any,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    expect(result.value.availableTools).toEqual([]);
  });

  it('includes list_mcp_resources when server has resources and enabledResources is all', async () => {
    mockService.connectServer.mockResolvedValue({ success: true });
    mockService.listServerTools.mockResolvedValue({ tools: [] });
    mockService.listServerResources.mockResolvedValue({
      resources: [{ uri: 'file://test.txt', name: 'test', description: '', mimeType: 'text/plain' }],
    });

    const result = await ToolHandler.processMCPNodes({
      mcpNodes: [{ id: 'n1', properties: { boundServer: 'demo-mcp-server', enabledTools: [], enabledResources: 'all' } }] as any,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    const names = result.value.availableTools.map((t) => t.name);
    expect(names).toContain(LIST_MCP_RESOURCES_TOOL_NAME);
  });

  it('does NOT include list_mcp_resources when enabledResources is []', async () => {
    mockService.connectServer.mockResolvedValue({ success: true });
    mockService.listServerTools.mockResolvedValue({ tools: [] });
    mockService.listServerResources.mockResolvedValue({
      resources: [{ uri: 'file://test.txt', name: 'test', description: '', mimeType: 'text/plain' }],
    });

    const result = await ToolHandler.processMCPNodes({
      mcpNodes: [{ id: 'n1', properties: { boundServer: 'demo-mcp-server', enabledTools: [], enabledResources: [] } }] as any,
    });

    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    const names = result.value.availableTools.map((t) => t.name);
    expect(names).not.toContain(LIST_MCP_RESOURCES_TOOL_NAME);
  });

  it('listServerResources failure logs warning but does not abort the step', async () => {
    mockService.connectServer.mockResolvedValue({ success: true });
    mockService.listServerTools.mockResolvedValue({ tools: [] });
    mockService.listServerResources.mockRejectedValue(new Error('resources listing failed'));

    const result = await ToolHandler.processMCPNodes({
      mcpNodes: [mcpNode('demo-mcp-server', [])] as any,
    });

    // Step should NOT be aborted — resource listing is additive
    expect(result.success).toBe(true);
    if (!result.success) throw new Error('expected success');
    // And list_mcp_resources should not appear (since listing failed)
    const names = result.value.availableTools.map((t) => t.name);
    expect(names).not.toContain(LIST_MCP_RESOURCES_TOOL_NAME);
  });
});
