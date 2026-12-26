/**
 * Dynamic tool learning (`register_tools`) end-to-end flow tests through real
 * ProcessNode.prep() and ModelHandler.processToolCalls().
 */
const callToolMock = jest.fn();
const loadServerConfigsMock = jest.fn();
const connectServerMock = jest.fn();
const listServerToolsMock = jest.fn();
const listServerResourcesMock = jest.fn();

jest.mock('@/backend/services/mcp', () => {
  const actual = jest.requireActual('@/backend/services/mcp');
  return {
    ...actual,
    mcpService: {
      ...actual.mcpService,
      callTool: (...args: unknown[]) => callToolMock(...args),
      loadServerConfigs: (...args: unknown[]) => loadServerConfigsMock(...args),
      connectServer: (...args: unknown[]) => connectServerMock(...args),
      listServerTools: (...args: unknown[]) => listServerToolsMock(...args),
      listServerResources: (...args: unknown[]) => listServerResourcesMock(...args),
      listServerResourceTemplates: async () => ({ resourceTemplates: [] }),
      setNodeRoots: jest.fn(),
      setToolSchemaHash: jest.fn(),
      getServerStatus: async () => ({ status: 'connected' }),
      getClient: () => ({}),
      getClientGeneration: () => 0,
      getToolSchemaHash: () => undefined,
    },
  };
});

import OpenAI from 'openai';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { ProcessNode } from '@/backend/execution/flow/nodes/ProcessNode';
import { addLearnedTools, REGISTER_TOOLS_TOOL_NAME } from '@/backend/execution/flow/toolLoading/learnedTools';
import { addLoadedDeferredTools } from '@/backend/execution/flow/toolLoading/planStepTools';
import type { ProcessNodeParams, SharedState } from '@/backend/execution/flow/types';
import { saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';

const SERVER_TOOLS: Record<string, Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>> = {
  flujo: [
    { name: 'discover_capabilities', description: 'Discover capabilities.', inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
    { name: 'call_mcp_tool', description: 'Call an MCP tool.', inputSchema: { type: 'object', properties: { server: { type: 'string' }, tool: { type: 'string' } }, required: ['server', 'tool'] } },
  ],
  filesystem: [
    { name: 'read_file', description: 'Read a file from disk.', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
    { name: 'write_file', description: 'Write a file to disk.', inputSchema: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  ],
  bash: [
    { name: 'run', description: 'Run a shell command.', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } },
    { name: 'shell_info', description: 'Describe shells.', inputSchema: { type: 'object', properties: {} } },
  ],
};

const toolCall = (
  id: string,
  name: string,
  args: Record<string, unknown> = {},
): OpenAI.ChatCompletionMessageFunctionToolCall => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

function params(mcpNodes: Array<{ id: string; properties: { boundServer: string; enabledTools: string[] } }>, extra: Record<string, unknown> = {}): ProcessNodeParams {
  return {
    id: 'chat',
    label: 'Chat',
    type: 'process',
    properties: {
      boundModel: 'model-1',
      promptTemplate: 'Prompt',
      mcpNodes,
      ...extra,
    },
  } as unknown as ProcessNodeParams;
}

function newState(): SharedState {
  return {
    trackingInfo: { executionId: 'run', startTime: 1, nodeExecutionTracker: [] },
    messages: [{ role: 'user', content: 'Read README.md', id: 'm1', timestamp: 1 }],
    flowId: 'quickchat-conv-1',
    flowSnapshot: {
      id: 'quickchat-conv-1',
      name: 'Quick Chat',
      nodes: [{ id: 'chat', type: 'process', position: { x: 0, y: 0 }, data: { type: 'process', label: 'Chat', properties: { boundModel: 'model-1', promptTemplate: 'Prompt' } } }],
      edges: [],
    },
    conversationId: 'conv-1',
    title: 'Quick Chat',
    createdAt: 1,
    updatedAt: 1,
  } as unknown as SharedState;
}

beforeEach(async () => {
  jest.clearAllMocks();
  await saveItem(StorageKey.MODELS, [{
    id: 'model-1',
    name: 'gpt-test',
    displayName: 'GPT Test',
    provider: 'openai',
    ApiKey: 'test-key',
    contextWindow: 128_000,
    supportsTools: true,
  }]);
  loadServerConfigsMock.mockResolvedValue([
    { name: 'flujo', transport: 'stdio', disabled: false },
    { name: 'filesystem', transport: 'stdio', disabled: false },
    { name: 'bash', transport: 'stdio', disabled: false },
    { name: 'disabled-srv', transport: 'stdio', disabled: true },
  ]);
  connectServerMock.mockResolvedValue({ success: true });
  listServerToolsMock.mockImplementation(async (server: string) => ({
    tools: SERVER_TOOLS[server] ?? [],
  }));
  listServerResourcesMock.mockResolvedValue({ resources: [] });
  callToolMock.mockResolvedValue({
    success: true,
    data: { content: [{ type: 'text', text: 'file contents' }] },
  });
});

describe('dynamic tool learning (register_tools)', () => {
  it('does not offer register_tools or materialize learned tools on steps without call_mcp_tool', async () => {
    const state = newState();
    state.learnedTools = [{ server: 'bash', tools: ['run'] }];
    const node = new ProcessNode();
    const stepParams = params([
      { id: 'mcp-fs', properties: { boundServer: 'filesystem', enabledTools: ['read_file'] } },
    ]);

    const prep = await node.prep(state, stepParams);
    const names = (prep.availableTools ?? []).map((tool) => tool.name);

    expect(names).not.toContain(REGISTER_TOOLS_TOOL_NAME);
    expect(names).not.toContain(encodeToolName('bash', 'run'));
    expect(names).toContain(encodeToolName('filesystem', 'read_file'));
  });

  it('registers tools from an enabled server and advertises them directly by proper name on the next turn', async () => {
    const state = newState();
    const node = new ProcessNode();
    const stepParams = params([
      { id: 'mcp-flujo', properties: { boundServer: 'flujo', enabledTools: ['discover_capabilities', 'call_mcp_tool'] } },
    ]);

    // Turn 1: model has discovery tools + register_tools, not filesystem yet.
    const prep1 = await node.prep(state, stepParams);
    const names1 = (prep1.availableTools ?? []).map((tool) => tool.name);
    expect(names1).toContain(REGISTER_TOOLS_TOOL_NAME);
    expect(names1).not.toContain(encodeToolName('filesystem', 'read_file'));
    expect(prep1.currentPrompt).toContain(`\`${REGISTER_TOOLS_TOOL_NAME}\``);

    // Model calls register_tools for filesystem:read_file.
    const registerResult = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('tc-1', REGISTER_TOOLS_TOOL_NAME, { server: 'filesystem', tools: ['read_file'] })],
      toolNameMap: state.toolNameMap,
      offeredToolNames: state.offeredToolNames,
      mcpNodes: state.currentMCPNodes,
      toolCatalog: state.stepToolCatalog,
      markToolsLoaded: (names) => addLoadedDeferredTools(state, names),
      registerLearnedTools: (server, tools) => addLearnedTools(state, server, tools),
      conversationId: state.conversationId,
    });

    expect(registerResult.success).toBe(true);
    if (!registerResult.success) return;
    const payload = JSON.parse(String(registerResult.value.toolCallMessages[0].content));
    const encodedRead = encodeToolName('filesystem', 'read_file');
    expect(payload.server).toBe('filesystem');
    expect(payload.registered).toEqual([
      expect.objectContaining({
        name: encodedRead,
        tool: 'read_file',
        inputSchema: expect.objectContaining({ required: ['path'] }),
      }),
    ]);
    expect(state.learnedTools).toEqual([{ server: 'filesystem', tools: ['read_file'] }]);

    // Turn 2: ProcessNode.prep() now advertises mcp_read_file_<hash> directly with full schema!
    const prep2 = await node.prep(state, stepParams);
    const learnedTool = (prep2.availableTools ?? []).find((tool) => tool.name === encodedRead);
    expect(learnedTool).toBeDefined();
    expect(learnedTool?.server).toBe('filesystem');
    expect(learnedTool?.originalName).toBe('read_file');
    expect(state.toolNameMap?.[encodedRead]).toMatchObject({ server: 'filesystem', tool: 'read_file' });

    // Model calls mcp_read_file_<hash> directly by proper name instead of call_mcp_tool!
    const directCall = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('tc-2', encodedRead, { path: 'README.md' })],
      toolNameMap: state.toolNameMap,
      offeredToolNames: state.offeredToolNames,
      mcpNodes: state.currentMCPNodes,
      conversationId: state.conversationId,
    });
    expect(directCall.success).toBe(true);
    expect(callToolMock).toHaveBeenCalledWith(
      'filesystem',
      'read_file',
      { path: 'README.md' },
      expect.anything(),
      expect.anything(),
      'learned-filesystem',
      expect.anything(),
      'model',
      expect.anything(),
      expect.anything(),
    );
  });

  it('registers all tools on a server when tools array is omitted and keeps them visible under deferred loading', async () => {
    const state = newState();
    const node = new ProcessNode();
    const stepParams = params(
      [{ id: 'mcp-flujo', properties: { boundServer: 'flujo', enabledTools: ['discover_capabilities', 'call_mcp_tool'] } }],
      { toolLoading: 'on-demand' },
    );

    await node.prep(state, stepParams);
    const registerResult = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('tc-1', REGISTER_TOOLS_TOOL_NAME, { server: 'bash' })],
      toolNameMap: state.toolNameMap,
      offeredToolNames: state.offeredToolNames,
      mcpNodes: state.currentMCPNodes,
      toolCatalog: state.stepToolCatalog,
      markToolsLoaded: (names) => addLoadedDeferredTools(state, names),
      registerLearnedTools: (server, tools) => addLearnedTools(state, server, tools),
      conversationId: state.conversationId,
    });
    expect(registerResult.success).toBe(true);
    expect(state.learnedTools).toEqual([{ server: 'bash', tools: ['run', 'shell_info'] }]);

    const prep2 = await node.prep(state, stepParams);
    const names2 = (prep2.availableTools ?? []).map((tool) => tool.name);
    expect(names2).toContain(encodeToolName('bash', 'run'));
    expect(names2).toContain(encodeToolName('bash', 'shell_info'));
  });

  it('offers each tool name once after learning from a server that also has resources', async () => {
    listServerResourcesMock.mockResolvedValue({ resources: [{ uri: 'file:///notes.txt', name: 'notes.txt' }] });
    const state = newState();
    const node = new ProcessNode();
    const stepParams = params([
      { id: 'mcp-flujo', properties: { boundServer: 'flujo', enabledTools: ['discover_capabilities', 'call_mcp_tool'] } },
    ]);
    const prep1 = await node.prep(state, stepParams);
    expect(prep1.availableTools?.map((tool) => tool.name)).toContain('list_mcp_resources');

    await ModelHandler.processToolCalls({
      toolCalls: [toolCall('tc-1', REGISTER_TOOLS_TOOL_NAME, { server: 'filesystem', tools: ['read_file'] })],
      toolNameMap: state.toolNameMap,
      offeredToolNames: state.offeredToolNames,
      mcpNodes: state.currentMCPNodes,
      toolCatalog: state.stepToolCatalog,
      markToolsLoaded: (names) => addLoadedDeferredTools(state, names),
      registerLearnedTools: (server, tools) => addLearnedTools(state, server, tools),
      conversationId: state.conversationId,
    });

    const names = (await node.prep(state, stepParams)).availableTools?.map((tool) => tool.name) ?? [];
    expect(names).toContain(encodeToolName('filesystem', 'read_file'));
    expect(names.filter((name) => name === 'list_mcp_resources')).toHaveLength(1);
    expect(new Set(names).size).toBe(names.length);
  });

  it('rejects disabled or unknown servers and tolerates a learned server going offline later', async () => {
    const state = newState();
    const node = new ProcessNode();
    const stepParams = params([
      { id: 'mcp-flujo', properties: { boundServer: 'flujo', enabledTools: ['discover_capabilities', 'call_mcp_tool'] } },
    ]);
    await node.prep(state, stepParams);

    const disabledRes = await ModelHandler.processToolCalls({
      toolCalls: [toolCall('tc-disabled', REGISTER_TOOLS_TOOL_NAME, { server: 'disabled-srv' })],
      toolNameMap: state.toolNameMap,
      offeredToolNames: state.offeredToolNames,
      toolCatalog: state.stepToolCatalog,
      registerLearnedTools: (server, tools) => addLearnedTools(state, server, tools),
      conversationId: state.conversationId,
    });
    expect(disabledRes.success).toBe(true);
    if (disabledRes.success) {
      expect(JSON.parse(String(disabledRes.value.toolCallMessages[0].content)).error).toMatch(/disabled/i);
    }

    // Even if a previously learned server is later disabled or fails to connect, prep() still succeeds.
    state.learnedTools = [{ server: 'disabled-srv', tools: ['anything'] }];
    const prepAfterDisable = await node.prep(state, stepParams);
    expect(prepAfterDisable.availableTools?.map((t) => t.name)).toContain(REGISTER_TOOLS_TOOL_NAME);
    await node.prep(state, stepParams);
    expect(state.messages.flatMap(({ missingApps = [] }) => missingApps)).toEqual([{ name: 'disabled-srv', why: 'off' }]);
  });
});
