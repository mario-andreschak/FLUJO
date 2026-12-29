/**
 * What a step gets of its apps (ToolHandler.processMCPNodes): the tools of those that can be used, and for each of the
 * others why it cannot. A missing app never ends the step, and is never left out without a word.
 */

// processMCPNodes talks to the singleton MCP service; stub it so we control connect/list.
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    connectServer: jest.fn(),
    getClient: jest.fn(),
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
  ...jest.requireActual('@/shared/types/runResources'),
  DEFAULT_RUN_RESOURCE_SETTINGS: {
    textThresholdChars: 8192,
    autoCaptureEnabled: true,
    replaceLargeTextWithStub: false,
  },
}));

import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { valueWaitsText } from '@/shared/types/valuePlaces';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { mcpService } from '@/backend/services/mcp';
import { LIST_MCP_RESOURCES_TOOL_NAME } from '@/backend/execution/flow/handlers/mcpResourceTools';

const mockService = mcpService as unknown as {
  connectServer: jest.Mock;
  getClient: jest.Mock;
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
  mockService.getServerStatus.mockResolvedValue({ status: 'error' });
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

  it('goes on without the apps that cannot be used, and says why', async () => {
    mockService.loadServerConfigs.mockResolvedValue([
      { name: 'off', disabled: true }, { name: 'waits', transport: 'stdio', requiredValues: ['API_KEY'], env: { API_KEY: '' } },
      { name: 'asks' }, { name: 'waitsForAYes' }, { name: 'updates' }, { name: 'agreed' }, { name: 'broken' }, { name: 'silent' }, { name: 'demo-mcp-server' },
    ]);
    mockService.connectServer.mockImplementation(async (name: string) => {
      if (name === 'asks') return { success: false, requiresAuthentication: true };
      if (name === 'updates') return { success: false, errorType: 'app-updating' };
      if (name === 'waitsForAYes') return { success: false, errorType: 'execution-approval', errorCode: 'HOST_CONSENT_REQUIRED' };
      if (name === 'agreed') return { success: false, error: valueWaitsText('CRM_KEY', { kind: 'app', name, address: 'https://other.example/mcp' }) };
      return { success: !['waits', 'broken'].includes(name) };
    });
    mockService.listServerTools.mockImplementation(async (name: string) => name === 'silent'
      ? { tools: [], error: 'fetch failed' } : { tools: [{ name: 'demo_read', inputSchema: { type: 'object' } }] });
    const names = ['gone', 'off', 'waits', 'asks', 'waitsForAYes', 'updates', 'agreed', 'broken', 'silent', 'demo-mcp-server'];

    const result = await ToolHandler.processMCPNodes({ mcpNodes: names.map((name) => mcpNode(name, ['demo_read'])) as any });

    expect(result).toMatchObject({ success: true, value: { availableTools: [{ server: 'demo-mcp-server' }] } });
    if (!result.success) throw new Error('expected success');
    expect(result.value.missingApps).toEqual([
      { name: 'gone', why: 'not_here' }, { name: 'off', why: 'off' }, { name: 'waits', why: 'values', values: ['API_KEY'] },
      { name: 'asks', why: 'sign_in' }, { name: 'waitsForAYes', why: 'approval' }, { name: 'updates', why: 'updating' }, { name: 'agreed', why: 'waits_for_yes', values: ['CRM_KEY'] },
      { name: 'broken', why: 'broken' }, { name: 'silent', why: 'broken' },
    ]);
    expect(mockService.connectServer.mock.calls.map(([name]) => name)).not.toEqual(expect.arrayContaining(['gone', 'off']));
  });

  it('does not wait again in the same run for an app that did not start, and has it when it runs', async () => {
    mockService.connectServer.mockReturnValue(new Promise(() => undefined) as never);
    const again = { mcpNodes: [mcpNode('demo-mcp-server', ['demo_read'])] as any, triedApps: [{ name: 'demo-mcp-server', why: 'broken' as const }] };
    await expect(ToolHandler.processMCPNodes(again)).resolves.toMatchObject({ value: { availableTools: [], missingApps: again.triedApps } });

    mockService.getClient.mockReturnValue({} as never);
    mockService.connectServer.mockResolvedValue({ success: true });
    mockService.listServerTools.mockResolvedValue({ tools: [{ name: 'demo_read', inputSchema: { type: 'object' } }] });
    await expect(ToolHandler.processMCPNodes(again)).resolves.toMatchObject({ value: { availableTools: [{ server: 'demo-mcp-server' }], missingApps: [] } });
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
