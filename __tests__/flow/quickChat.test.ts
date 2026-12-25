/**
 * Quick-Chats (issue #61): the pure synthesizer that turns SELECTIONS (one model
 * + optional MCP servers/tool subsets) into an ephemeral flow. Security-relevant
 * behavior: unknown model/server ids are rejected, requested tools are
 * intersected with what the server exposes, and the flow id is namespaced.
 */
import {
  synthesizeQuickChatFlow,
  quickChatFlowId,
  QUICK_CHAT_DISCOVERY_TOOLS,
} from '@/utils/shared/quickChat';

const context = {
  models: [
    { id: 'model-1', name: 'gpt', displayName: 'GPT' },
    { id: 'model-2', name: 'claude', displayName: 'Claude' },
  ],
  servers: [{ name: 'filesystem' }, { name: 'github' }],
  serverTools: {
    filesystem: ['read_file', 'write_file', 'list_dir'],
    github: ['search', 'create_issue'],
  },
};

/** Find the process (chat) node in a synthesized flow. */
function chatNode(flow: NonNullable<ReturnType<typeof synthesizeQuickChatFlow>['flow']>) {
  return flow.nodes.find((n) => n.type === 'process')!;
}
function mcpNodes(flow: NonNullable<ReturnType<typeof synthesizeQuickChatFlow>['flow']>) {
  return flow.nodes.filter((n) => n.type === 'mcp');
}

const discoveryContext = {
  ...context,
  servers: [...context.servers, { name: 'My FLUJO' }],
  serverTools: { ...context.serverTools, 'My FLUJO': [...QUICK_CHAT_DISCOVERY_TOOLS, 'propose_ui_action', 'delete_flow'] },
  discoveryServer: 'My FLUJO',
};

describe('Quick Chat discovery bootstrap', () => {
  it('exposes discovery and invocation without eagerly binding downstream apps', () => {
    const { flow } = synthesizeQuickChatFlow({ conversationId: 'auto', modelId: 'model-1', systemPrompt: 'Be concise.' }, discoveryContext);
    expect(mcpNodes(flow!)).toHaveLength(1);
    expect(mcpNodes(flow!)[0].data.properties).toMatchObject({ boundServer: 'My FLUJO', enabledTools: [...QUICK_CHAT_DISCOVERY_TOOLS] });
    expect(chatNode(flow!).data.properties?.promptTemplate).toContain('discover_capabilities');
    expect(flow!.nodes.find(node => node.type === 'start')?.data.properties?.promptTemplate).toBe('Be concise.');
  });

  it('merges a page-action integration with the bootstrap without enabling unrelated tools', () => {
    const { flow } = synthesizeQuickChatFlow({ conversationId: 'dock', modelId: 'model-1', servers: [{ name: 'My FLUJO', enabledTools: ['propose_ui_action'] }] }, discoveryContext);
    expect(mcpNodes(flow!)).toHaveLength(1);
    expect(mcpNodes(flow!)[0].data.properties?.enabledTools).toEqual(['propose_ui_action', ...QUICK_CHAT_DISCOVERY_TOOLS]);
    expect(mcpNodes(flow!)[0].data.properties?.enabledTools).not.toContain('delete_flow');
  });

  it('keeps saved-agent conversion scoped to its explicit selection', () => {
    const { flow } = synthesizeQuickChatFlow({ modelId: 'model-1', servers: [{ name: 'github', enabledTools: ['search'] }] }, discoveryContext, { flowId: 'saved-agent', flowName: 'Saved agent' });
    expect(mcpNodes(flow!).map(node => node.data.properties?.boundServer)).toEqual(['github']);
    expect(chatNode(flow!).data.properties?.promptTemplate).toBe('');
  });
});

describe('quickChatFlowId', () => {
  it('namespaces by conversation id', () => {
    expect(quickChatFlowId('abc')).toBe('quickchat-abc');
  });
});

describe('optional quick-chat run output', () => {
  it('uses compiler-authored resource produce edges and leaves ordinary chats unchanged', () => {
    const plain = synthesizeQuickChatFlow({ conversationId: 'plain', modelId: 'model-1' }, context).flow!;
    expect(plain.nodes.some(node => node.type === 'resource')).toBe(false);
    const withOutput = synthesizeQuickChatFlow({ conversationId: 'world', modelId: 'model-1', runArtifactName: 'world-result' }, context).flow!;
    const resource = withOutput.nodes.find(node => node.type === 'resource')!;
    expect(resource.data.properties).toMatchObject({ scope: 'run', runName: 'world-result' });
    expect(withOutput.edges).toEqual(expect.arrayContaining([expect.objectContaining({ source: chatNode(withOutput).id, target: resource.id, type: 'resourceEdge' })]));
  });
  it('rejects invalid artifact names before producing a graph', () => {
    expect(synthesizeQuickChatFlow({ conversationId: 'world', modelId: 'model-1', runArtifactName: '../private' }, context).flow).toBeNull();
  });
});

describe('synthesizeQuickChatFlow', () => {
  it('builds a start→process→finish flow bound to the model, with the namespaced id', () => {
    const { flow, error } = synthesizeQuickChatFlow(
      { conversationId: 'conv-1', modelId: 'model-1' },
      context
    );
    expect(error).toBeUndefined();
    expect(flow).not.toBeNull();
    expect(flow!.id).toBe('quickchat-conv-1');
    expect(flow!.nodes.map((n) => n.type).sort()).toEqual(['finish', 'process', 'start']);
    expect(chatNode(flow!).data.properties?.boundModel).toBe('model-1');
    // No servers selected → no MCP nodes.
    expect(mcpNodes(flow!)).toHaveLength(0);
  });

  it('supports a normal saved-flow identity without changing Quick Chat defaults', () => {
    const { flow, error } = synthesizeQuickChatFlow(
      { modelId: 'model-1', systemPrompt: 'Be precise.' },
      context,
      {
        flowId: '8e7a0b5b-cb8a-44be-9e42-a88117958da2',
        flowName: 'GPT_Agent',
      },
    );
    expect(error).toBeUndefined();
    expect(flow?.id).toBe('8e7a0b5b-cb8a-44be-9e42-a88117958da2');
    expect(flow?.name).toBe('GPT_Agent');
    expect(flow?.id.startsWith('quickchat-')).toBe(false);
    expect(chatNode(flow!).data.properties).toMatchObject({ boundModel: 'model-1', promptTemplate: 'Be precise.' });
  });

  it('resolves a model given by display name to its id', () => {
    const { flow } = synthesizeQuickChatFlow(
      { conversationId: 'c', modelId: 'Claude' },
      context
    );
    expect(chatNode(flow!).data.properties?.boundModel).toBe('model-2');
  });

  it('rejects an unknown model', () => {
    const { flow, error } = synthesizeQuickChatFlow(
      { conversationId: 'c', modelId: 'nope' },
      context
    );
    expect(flow).toBeNull();
    expect(error).toMatch(/unknown model/i);
  });

  it('requires a model', () => {
    const { flow, error } = synthesizeQuickChatFlow(
      { conversationId: 'c', modelId: '' },
      context
    );
    expect(flow).toBeNull();
    expect(error).toMatch(/model is required/i);
  });

  it('attaches a selected server as an MCP node with all its tools when none are specified', () => {
    const { flow } = synthesizeQuickChatFlow(
      { conversationId: 'c', modelId: 'model-1', servers: [{ name: 'filesystem' }] },
      context
    );
    const mcp = mcpNodes(flow!);
    expect(mcp).toHaveLength(1);
    expect(mcp[0].data.properties?.boundServer).toBe('filesystem');
    expect(mcp[0].data.properties?.enabledTools).toEqual(['read_file', 'write_file', 'list_dir']);
  });

  it('intersects requested tools with what the server exposes', () => {
    const { flow } = synthesizeQuickChatFlow(
      {
        conversationId: 'c',
        modelId: 'model-1',
        servers: [{ name: 'filesystem', enabledTools: ['read_file', 'not_a_tool'] }],
      },
      context
    );
    const mcp = mcpNodes(flow!);
    // 'not_a_tool' is dropped — a caller cannot enable a tool the server lacks.
    expect(mcp[0].data.properties?.enabledTools).toEqual(['read_file']);
  });

  it('rejects an unknown server', () => {
    const { flow, error } = synthesizeQuickChatFlow(
      { conversationId: 'c', modelId: 'model-1', servers: [{ name: 'ghost' }] },
      context
    );
    expect(flow).toBeNull();
    expect(error).toMatch(/unknown mcp server/i);
  });

  it('de-duplicates a server selected twice', () => {
    const { flow } = synthesizeQuickChatFlow(
      {
        conversationId: 'c',
        modelId: 'model-1',
        servers: [{ name: 'github' }, { name: 'github' }],
      },
      context
    );
    expect(mcpNodes(flow!)).toHaveLength(1);
  });

  it('carries a system prompt onto the start node', () => {
    const { flow } = synthesizeQuickChatFlow(
      { conversationId: 'c', modelId: 'model-1', systemPrompt: 'Be terse.' },
      context
    );
    const start = flow!.nodes.find((n) => n.type === 'start')!;
    expect(start.data.properties?.promptTemplate).toBe('Be terse.');
  });

  it('wires start→process→finish control edges plus one mcp edge per server', () => {
    const { flow } = synthesizeQuickChatFlow(
      { conversationId: 'c', modelId: 'model-1', servers: [{ name: 'github' }] },
      context
    );
    const control = flow!.edges.filter((e) => (e.data as any)?.edgeType === 'standard');
    const mcp = flow!.edges.filter((e) => (e.data as any)?.edgeType === 'mcp');
    expect(control).toHaveLength(2);
    expect(mcp).toHaveLength(1);
  });
});

describe('Quick Chat checklist and workflows (#1706)', () => {
  it('switches the todo tool on for a Quick Chat, but not for an agent saved from a model', () => {
    const quick = synthesizeQuickChatFlow({ conversationId: 'c', modelId: 'model-1' }, context).flow!;
    expect(chatNode(quick).data.properties?.enableTodoTool).toBe(true);
    expect(chatNode(quick).data.properties?.ultracode).toBe('when-asked');
    const saved = synthesizeQuickChatFlow({ modelId: 'model-1' }, context, { flowId: '11111111-1111-4111-8111-111111111111', flowName: 'Saved' }).flow!;
    expect(chatNode(saved).data.properties?.enableTodoTool).toBeUndefined();
    expect(chatNode(saved).data.properties?.ultracode).toBeUndefined();
  });
});
