/**
 * Tests for mcpResourceTools (issue #239).
 *
 * Pins:
 *  - buildMCPResourceTools returns [] when all servers have enabledResources: []
 *  - buildMCPResourceTools returns list_mcp_resources when resources exist
 *  - buildMCPResourceTools returns [] when all servers return empty lists
 *  - executeMCPResourceTool('list_mcp_resources') returns merged resources
 *  - executeMCPResourceTool applies URI filter when enabledResources is string[]
 *  - isMCPResourceToolName returns true only for list_mcp_resources
 *  - executeNativeReadResource: small text returned inline
 *  - executeNativeReadResource: URI not from any bound server → error
 *  - executeNativeReadResource: URI disallowed by enabledResources: [] → error
 */

// Mock mcpService before any imports
const mockListServerResources = jest.fn();
const mockListServerResourceTemplates = jest.fn();
const mockReadResource = jest.fn();
const mockCallTool = jest.fn();
const mockWriteRunResource = jest.fn();
const mockListRunResources = jest.fn();

jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    listServerResources: (...args: unknown[]) => mockListServerResources(...args),
    listServerResourceTemplates: (...args: unknown[]) => mockListServerResourceTemplates(...args),
    readResource: (...args: unknown[]) => mockReadResource(...args),
    callTool: (...args: unknown[]) => mockCallTool(...args),
  },
}));

jest.mock('@/backend/services/runResources', () => ({
  writeRunResource: (...args: unknown[]) => mockWriteRunResource(...args),
  listRunResources: (...args: unknown[]) => mockListRunResources(...args),
}));

// DEFAULT_RUN_RESOURCE_SETTINGS mock
jest.mock('@/shared/types/runResources', () => ({
  DEFAULT_RUN_RESOURCE_SETTINGS: {
    textThresholdChars: 100, // Small threshold for testing
    autoCaptureEnabled: true,
    maxResourceBytes: 50 * 1024 * 1024,
    maxConversationBytes: 256 * 1024 * 1024,
    replaceLargeTextWithStub: false,
  },
}));

import {
  buildMCPResourceTools,
  buildListMCPResourcesTool,
  executeMCPResourceTool,
  executeNativeReadResource,
  isMCPResourceToolName,
  LIST_MCP_RESOURCES_TOOL_NAME,
} from '@/backend/execution/flow/handlers/mcpResourceTools';
import type { MCPNodeReference } from '@/backend/execution/flow/types';

// Helper: build a minimal MCPNodeReference
const mcpRef = (
  boundServer: string,
  enabledResources?: string[] | 'all',
  enabledTools?: string[],
): MCPNodeReference => ({
  id: `mcp-${boundServer}`,
  properties: { boundServer, enabledResources, enabledTools },
});

const sampleResource = (uri: string) => ({ uri, name: uri, description: '', mimeType: 'text/plain' });

beforeEach(() => {
  jest.clearAllMocks();
  // Default: no resources
  mockListServerResources.mockResolvedValue({ resources: [] });
  mockListServerResourceTemplates.mockResolvedValue({ resourceTemplates: [] });
  mockListRunResources.mockResolvedValue([]);
});

// ---------------------------------------------------------------------------
// isMCPResourceToolName
// ---------------------------------------------------------------------------

describe('isMCPResourceToolName', () => {
  it('returns true for list_mcp_resources', () => {
    expect(isMCPResourceToolName(LIST_MCP_RESOURCES_TOOL_NAME)).toBe(true);
  });

  it('returns false for other names', () => {
    expect(isMCPResourceToolName('read_resource')).toBe(false);
    expect(isMCPResourceToolName('write_resource')).toBe(false);
    expect(isMCPResourceToolName('mcp_foo_bar')).toBe(false);
    expect(isMCPResourceToolName('')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// buildMCPResourceTools
// ---------------------------------------------------------------------------

describe('buildMCPResourceTools', () => {
  it('returns [] when no mcpNodes', async () => {
    const tools = await buildMCPResourceTools([]);
    expect(tools).toEqual([]);
  });

  it('returns [] when all nodes have enabledResources: []', async () => {
    const tools = await buildMCPResourceTools([mcpRef('server-a', [])]);
    expect(tools).toEqual([]);
    expect(mockListServerResources).not.toHaveBeenCalled();
  });

  it('returns [] when all servers return empty resource lists', async () => {
    const tools = await buildMCPResourceTools([mcpRef('server-a', 'all')]);
    expect(tools).toEqual([]);
  });

  it('returns list_mcp_resources when a server has resources', async () => {
    mockListServerResources.mockResolvedValue({ resources: [sampleResource('file://test.txt')] });
    const tools = await buildMCPResourceTools([mcpRef('server-a', 'all')]);
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe(LIST_MCP_RESOURCES_TOOL_NAME);
    expect(tools[0].description).toContain('server-a');
  });

  it('returns list_mcp_resources when a server has templates', async () => {
    mockListServerResourceTemplates.mockResolvedValue({
      resourceTemplates: [{ uriTemplate: 'file:///{path}', name: 'file', description: '', mimeType: 'text/plain' }],
    });
    const tools = await buildMCPResourceTools([mcpRef('server-b')]);
    expect(tools).toHaveLength(1);
    expect(tools[0].name).toBe(LIST_MCP_RESOURCES_TOOL_NAME);
  });

  it('applies enabledResources filter: only counts matching URIs', async () => {
    mockListServerResources.mockResolvedValue({
      resources: [sampleResource('file://a.txt'), sampleResource('file://b.txt')],
    });
    // Only 'file://a.txt' is in the allowlist
    const tools = await buildMCPResourceTools([mcpRef('server-a', ['file://a.txt'])]);
    expect(tools).toHaveLength(1);
  });

  it('returns [] when enabledResources filter excludes all resources', async () => {
    mockListServerResources.mockResolvedValue({
      resources: [sampleResource('file://a.txt')],
    });
    // No overlap
    const tools = await buildMCPResourceTools([mcpRef('server-a', ['file://other.txt'])]);
    expect(tools).toEqual([]);
  });

  it('tolerates listing errors gracefully', async () => {
    mockListServerResources.mockRejectedValue(new Error('network error'));
    const tools = await buildMCPResourceTools([mcpRef('server-a', 'all')]);
    // Should not throw; just return []
    expect(tools).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// executeMCPResourceTool — list_mcp_resources
// ---------------------------------------------------------------------------

describe('executeMCPResourceTool(list_mcp_resources)', () => {
  it('returns merged resources from two servers', async () => {
    mockListServerResources
      .mockResolvedValueOnce({ resources: [sampleResource('file://a.txt')] })
      .mockResolvedValueOnce({ resources: [sampleResource('asana://task/1')] });
    mockListServerResourceTemplates.mockResolvedValue({ resourceTemplates: [] });

    const ctx = {
      mcpNodes: [mcpRef('server-a', 'all'), mcpRef('server-b', 'all')],
    };
    const result = await executeMCPResourceTool(LIST_MCP_RESOURCES_TOOL_NAME, {}, ctx);

    expect(result.success).toBe(true);
    const data = result.data as { servers: Array<{ server: string; resources: unknown[] }> };
    expect(data.servers).toHaveLength(2);
    const serverA = data.servers.find((s) => s.server === 'server-a');
    const serverB = data.servers.find((s) => s.server === 'server-b');
    expect(serverA?.resources).toHaveLength(1);
    expect(serverB?.resources).toHaveLength(1);
  });

  it('advertises concrete run-resource URIs under the flujo server', async () => {
    mockListRunResources.mockResolvedValue([{
      id: 'res-1',
      uri: 'flujo://run/conv-1/res-1',
      conversationId: 'conv-1',
      kind: 'text',
      encoding: 'utf8',
      size: 80_000,
      createdAt: 2,
      producedBy: { source: 'tool-result', server: 'web', toolName: 'fetch' },
      readBy: [],
    }]);

    const result = await executeMCPResourceTool(LIST_MCP_RESOURCES_TOOL_NAME, {}, {
      conversationId: 'conv-1',
      mcpNodes: [],
    });

    expect(result.success).toBe(true);
    expect(mockListRunResources).toHaveBeenCalledWith('conv-1');
    expect(result.data).toMatchObject({
      servers: [{
        server: 'flujo',
        resources: [{ uri: 'flujo://run/conv-1/res-1', size: 80_000 }],
        templates: [],
      }],
    });
  });

  it('lists only the current run when filtering for flujo resources', async () => {
    mockListRunResources.mockResolvedValue([]);

    const result = await executeMCPResourceTool(
      LIST_MCP_RESOURCES_TOOL_NAME,
      { server_filter: 'flujo' },
      { conversationId: 'conv-1', mcpNodes: [mcpRef('server-a', 'all')] },
    );

    expect(result.success).toBe(true);
    expect(mockListRunResources).toHaveBeenCalledWith('conv-1');
    expect(mockListServerResources).not.toHaveBeenCalled();
    expect(result.data).toEqual({
      servers: [{ server: 'flujo', resources: [], templates: [] }],
    });
  });

  it('applies server_filter arg', async () => {
    mockListServerResources.mockResolvedValue({ resources: [sampleResource('file://a.txt')] });
    mockListServerResourceTemplates.mockResolvedValue({ resourceTemplates: [] });

    const ctx = {
      mcpNodes: [mcpRef('server-a', 'all'), mcpRef('server-b', 'all')],
    };
    const result = await executeMCPResourceTool(LIST_MCP_RESOURCES_TOOL_NAME, { server_filter: 'server-a' }, ctx);

    expect(result.success).toBe(true);
    const data = result.data as { servers: Array<{ server: string }> };
    expect(data.servers.every((s) => s.server === 'server-a')).toBe(true);
  });

  it('applies enabledResources URI filter', async () => {
    mockListServerResources.mockResolvedValue({
      resources: [sampleResource('file://a.txt'), sampleResource('file://b.txt')],
    });
    mockListServerResourceTemplates.mockResolvedValue({ resourceTemplates: [] });

    const ctx = {
      mcpNodes: [mcpRef('server-a', ['file://a.txt'])],
    };
    const result = await executeMCPResourceTool(LIST_MCP_RESOURCES_TOOL_NAME, {}, ctx);

    expect(result.success).toBe(true);
    const data = result.data as { servers: Array<{ server: string; resources: Array<{ uri: string }> }> };
    expect(data.servers[0].resources).toHaveLength(1);
    expect(data.servers[0].resources[0].uri).toBe('file://a.txt');
  });

  it('skips nodes with enabledResources: []', async () => {
    const ctx = {
      mcpNodes: [mcpRef('server-a', [])],
    };
    const result = await executeMCPResourceTool(LIST_MCP_RESOURCES_TOOL_NAME, {}, ctx);
    expect(result.success).toBe(true);
    const data = result.data as { servers: unknown[] };
    expect(data.servers).toHaveLength(0);
    expect(mockListServerResources).not.toHaveBeenCalled();
  });

  it('pages through every resource of every server', async () => {
    const all = (server: string) => Array.from({ length: 330 }, (_, index) => sampleResource(`res://${server}/${index}`));
    mockListServerResources.mockImplementation(async (server: string) => ({ resources: all(server) }));
    const ctx = { mcpNodes: [mcpRef('one'), mcpRef('two')] };
    const seen: string[] = [];
    let cursor: number | undefined;
    do {
      const { data } = await executeMCPResourceTool('list_mcp_resources', cursor ? { cursor } : {}, ctx) as {
        data: { servers: Array<{ resources: Array<{ uri: string }> }>; next_cursor?: number };
      };
      const page = data.servers.flatMap(server => server.resources.map(resource => resource.uri));
      expect(page.length).toBeLessThanOrEqual(200);
      seen.push(...page);
      cursor = data.next_cursor;
    } while (cursor);
    expect(seen).toEqual([...all('one'), ...all('two')].map(resource => resource.uri));
  });

  it('returns error for unknown tool name', async () => {
    const ctx = { mcpNodes: [] };
    const result = await executeMCPResourceTool('unknown_tool', {}, ctx);
    expect(result.success).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// executeNativeReadResource
// ---------------------------------------------------------------------------

it('lists what the chat is offered and still reads a file picked for the step from another project', async () => {
  const picked = 'file:///code/blog/post.txt';
  mockListServerResources.mockImplementation(async (_server: string, _cursor?: string, chat?: string) => ({
    resources: chat ? [] : [sampleResource(picked)],
  }));
  mockReadResource.mockResolvedValue({ success: true, data: { contents: [{ text: 'small' }] } });
  const ctx = { mcpNodes: [mcpRef('filesystem', [picked], [])], conversationId: 'conv-1' };

  await expect(executeMCPResourceTool('list_mcp_resources', { server_filter: 'filesystem' }, ctx)).resolves.toMatchObject({ data: { servers: [] } });
  await expect(executeNativeReadResource(picked, ctx)).resolves.toMatchObject({ success: true, data: { content: 'small' } });
});

describe('executeNativeReadResource', () => {
  it('returns inline text for small content', async () => {
    const smallText = 'hello world'; // Below 100-char threshold
    mockListServerResources.mockResolvedValue({ resources: [sampleResource('file://small.txt')] });
    mockReadResource.mockResolvedValue({
      success: true,
      data: { contents: [{ text: smallText }] },
    });

    const result = await executeNativeReadResource('file://small.txt', {
      mcpNodes: [mcpRef('server-a', 'all')],
      conversationId: 'conv-1',
    });

    expect(result.success).toBe(true);
    expect((result.data as { content: string }).content).toBe(smallText);
    expect(mockWriteRunResource).not.toHaveBeenCalled();
  });

  it('returns error when no bound server advertises the URI', async () => {
    mockListServerResources.mockResolvedValue({ resources: [] });

    const result = await executeNativeReadResource('file://unknown.txt', {
      mcpNodes: [mcpRef('server-a', 'all')],
      conversationId: 'conv-1',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('No bound MCP server');
  });

  it('falls back to filesystem/read_file for an unadvertised file URI', async () => {
    mockListServerResources.mockResolvedValue({ resources: [] });
    mockCallTool.mockResolvedValue({
      success: true,
      data: {
        content: [{ type: 'text', text: '{"content":"FILE BODY"}' }],
        structuredContent: { content: 'FILE BODY' },
      },
    });

    const fileUri = process.platform === 'win32'
      ? 'file:///C:/workspace/notes.txt'
      : 'file:///workspace/notes.txt';
    const result = await executeNativeReadResource(fileUri, {
      mcpNodes: [mcpRef('filesystem', 'all', ['read_file'])],
      conversationId: 'conv-1',
    });

    expect(result).toMatchObject({ success: true, data: { content: 'FILE BODY', server: 'filesystem' } });
    expect(mockCallTool).toHaveBeenCalledWith(
      'filesystem',
      'read_file',
      { path: expect.stringContaining('workspace') },
      undefined,
      undefined,
      'mcp-filesystem',
      undefined,
      'model',
      undefined,
      { conversationId: 'conv-1' },
    );
    expect(mockReadResource).not.toHaveBeenCalled();
  });

  it('falls back to filesystem/read_file for a direct file path', async () => {
    const filePath = process.platform === 'win32'
      ? 'C:\\workspace\\notes.txt'
      : '/workspace/notes.txt';
    mockListServerResources.mockResolvedValue({ resources: [] });
    mockCallTool.mockResolvedValue({
      success: true,
      data: {
        content: [{ type: 'text', text: 'fallback' }],
        structuredContent: { content: 'PATH BODY' },
      },
    });

    const result = await executeNativeReadResource(filePath, {
      mcpNodes: [mcpRef('filesystem', [], ['read_file'])],
      conversationId: 'conv-1',
    });

    expect(result).toMatchObject({ success: true, data: { content: 'PATH BODY' } });
    expect(mockCallTool).toHaveBeenCalledWith(
      'filesystem',
      'read_file',
      { path: filePath },
      undefined,
      undefined,
      'mcp-filesystem',
      undefined,
      'model',
      undefined,
      { conversationId: 'conv-1' },
    );
  });

  it('does not use the filesystem fallback when read_file is not enabled', async () => {
    mockListServerResources.mockResolvedValue({ resources: [] });

    const result = await executeNativeReadResource('file:///workspace/blocked.txt', {
      mcpNodes: [mcpRef('filesystem', 'all', [])],
      conversationId: 'conv-1',
    });

    expect(result.success).toBe(false);
    expect(mockCallTool).not.toHaveBeenCalled();
  });

  it('returns error when URI is blocked by enabledResources: []', async () => {
    const result = await executeNativeReadResource('file://blocked.txt', {
      mcpNodes: [mcpRef('server-a', [])],
      conversationId: 'conv-1',
    });

    expect(result.success).toBe(false);
    expect(mockListServerResources).not.toHaveBeenCalled();
  });

  it('auto-captures large text and returns stub', async () => {
    const largeText = 'x'.repeat(200); // Above 100-char threshold
    mockListServerResources.mockResolvedValue({ resources: [sampleResource('file://large.txt')] });
    mockReadResource.mockResolvedValue({
      success: true,
      data: { contents: [{ text: largeText }] },
    });
    mockWriteRunResource.mockResolvedValue({
      uri: 'flujo://run/conv-1/res-1',
      size: 200,
      kind: 'text',
      mimeType: 'text/plain',
      name: undefined,
    });

    const result = await executeNativeReadResource('file://large.txt', {
      mcpNodes: [mcpRef('server-a', 'all')],
      conversationId: 'conv-1',
    });

    expect(result.success).toBe(true);
    expect(mockWriteRunResource).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'conv-1',
      kind: 'text',
      data: { text: largeText },
      origin: { server: 'server-a', uri: 'file://large.txt' },
    }));
    // The result should contain the run-resource stub URI
    const data = result.data as { stub?: string; runUri?: string };
    expect(data.runUri).toBe('flujo://run/conv-1/res-1');
  });

  it('returns error from mcpService.readResource', async () => {
    mockListServerResources.mockResolvedValue({ resources: [sampleResource('file://err.txt')] });
    mockReadResource.mockResolvedValue({ success: false, error: 'access denied' });

    const result = await executeNativeReadResource('file://err.txt', {
      mcpNodes: [mcpRef('server-a', 'all')],
      conversationId: 'conv-1',
    });

    expect(result.success).toBe(false);
    expect(result.error).toContain('access denied');
  });
});

/**
 * Prefix-cache byte-stability (#89). The serialized tool block is re-sent on
 * every stateless Chat Completions turn and only keeps hitting the provider's
 * automatic prompt cache while it is byte-identical. list_mcp_resources embeds a
 * server list in its description, so that list must NOT depend on which live
 * resource listings happened to succeed on a given turn.
 */
describe('buildListMCPResourcesTool byte-stability', () => {
  it('derives the server list from configuration, not from probe results', async () => {
    const nodes = [mcpRef('server-b', 'all'), mcpRef('server-a', 'all')];

    // Turn 1: both servers list successfully.
    mockListServerResources.mockResolvedValue({ resources: [sampleResource('file://a.txt')] });
    const turn1 = await buildMCPResourceTools(nodes);

    // Turn 2: server-b's listing throws (transient), server-a still works.
    mockListServerResources.mockImplementation((server: string) =>
      server === 'server-b'
        ? Promise.reject(new Error('connection reset'))
        : Promise.resolve({ resources: [sampleResource('file://a.txt')] }),
    );
    const turn2 = await buildMCPResourceTools(nodes);

    expect(turn1).toHaveLength(1);
    expect(turn2).toHaveLength(1);
    // Byte-identical despite the partial failure — this is the whole point.
    expect(JSON.stringify(turn2[0])).toBe(JSON.stringify(turn1[0]));
  });

  it('sorts the server list so MCP-node ordering cannot change the bytes', () => {
    const ab = buildListMCPResourcesTool([mcpRef('server-a', 'all'), mcpRef('server-b', 'all')]);
    const ba = buildListMCPResourcesTool([mcpRef('server-b', 'all'), mcpRef('server-a', 'all')]);

    expect(JSON.stringify(ba)).toBe(JSON.stringify(ab));
    expect(ab.description).toContain('server-a, server-b');
  });

  it('excludes servers whose enabledResources is [] from the description', () => {
    const def = buildListMCPResourcesTool([mcpRef('server-a', 'all'), mcpRef('server-b', [])]);

    expect(def.description).toContain('server-a');
    expect(def.description).not.toContain('server-b');
    expect(def.description).toContain('flujo');
  });

  it('rebuilds a definition identical to the one the probing path emits', async () => {
    const nodes = [mcpRef('server-a', 'all')];
    mockListServerResources.mockResolvedValue({ resources: [sampleResource('file://a.txt')] });

    const [probed] = await buildMCPResourceTools(nodes);
    // Sticky re-arming (ProcessNode.prep) rebuilds without re-probing; the bytes
    // must match or the re-arm would itself be a cache miss.
    const rebuilt = buildListMCPResourcesTool(nodes);

    expect(JSON.stringify(rebuilt)).toBe(JSON.stringify(probed));
  });
});
