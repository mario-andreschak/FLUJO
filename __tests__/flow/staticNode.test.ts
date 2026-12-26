/**
 * Static node (issue #358): authored conversation injection with mock or real tools.
 *
 * Pins the node contract:
 *  - authored `message` entries are appended to sharedState.messages in order;
 *  - a `toolCall` entry expands into a well-formed PAIR: an assistant turn with
 *    tool_calls, then a role:'tool' result carrying the SAME tool_call_id;
 *  - `${var:NAME}` run variables are resolved at injection time;
 *  - invalid JSON arguments fail loudly (providers would reject the history);
 *  - `injectOnce` suppresses a second traversal;
 *  - it always passes through to its first successor.
 */
import type { AppProblem } from '@/shared/types/execution/errors';
import { StaticNode } from '@/backend/execution/flow/nodes/StaticNode';
import { FINAL_RESPONSE_ACTION, type SharedState, type StaticNodeParams } from '@/backend/execution/flow/types';
import { mcpService } from '@/backend/services/mcp';
import { MAX_STATIC_CAPTURE_CHARS, MAX_STATIC_ERROR_CHARS } from '@/utils/shared/staticToolResult';
import { resolveRunResourceRefs } from '@/backend/execution/flow/resolveRunResourceRefs';
import { resolveGlobalVars, resolveNonSecretGlobalVars } from '@/backend/utils/resolveGlobalVars';
import {
  PERSONA_MEMORY_GATEWAY_SERVER,
  PERSONA_MEMORY_MAINTENANCE_COMMIT_TOOL,
} from '@/shared/types/enduringAgent/personaMemoryGateway';

jest.mock('@/backend/execution/flow/resolveRunResourceRefs', () => ({
  resolveRunResourceRefs: jest.fn(async (value: string) => value),
}));

jest.mock('@/backend/services/mcp', () => ({
  mcpService: { callTool: jest.fn(), setNodeRoots: jest.fn(), loadServerConfigs: jest.fn(async () => []) },
}));

jest.mock('@/backend/services/flow', () => ({ flowService: { getFlow: jest.fn(async () => null) } }));
jest.mock('@/backend/services/model', () => ({ modelService: { getModel: jest.fn(async () => null) } }));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: jest.fn(async () => ({ title: 'A "quoted" title' })),
}));
jest.mock('@/backend/utils/resolveGlobalVars', () => ({
  resolveGlobalVars: jest.fn(async (value: unknown) => value),
  resolveNonSecretGlobalVars: jest.fn(async (value: unknown) => value),
}));

function makeState(overrides: Partial<SharedState> = {}): SharedState {
  return {
    trackingInfo: { executionId: 'e', startTime: 0, nodeExecutionTracker: [] },
    messages: [],
    flowId: 'flow-1',
    conversationId: 'conv-1',
    title: 't',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  } as unknown as SharedState;
}

const params = (properties: Record<string, unknown>): StaticNodeParams => ({
  id: 'stat',
  label: 'Static',
  type: 'static',
  properties: properties as StaticNodeParams['properties'],
});

function nodeWithSuccessor(): StaticNode {
  const node = new StaticNode();
  node.addSuccessor(new StaticNode(), 'next');
  return node;
}

async function run(node: StaticNode, state: SharedState, p: StaticNodeParams): Promise<string> {
  const prep = await node.prep(state, p);
  return node.post(prep, {}, state, p);
}

describe('StaticNode', () => {
  it.each(['__proto__', 'constructor', 'toString'])('retains inject-once markers for a data-key node id %s', async nodeId => {
    const node = nodeWithSuccessor();
    const state = makeState({ logicalRunId: 'data-key-run', staticInjected: { stale: 'earlier-run' } });
    const p = { ...params({ entries: [{ kind: 'message', role: 'user', content: 'once' }], injectOnce: true }), id: nodeId };
    await run(node, state, p);
    expect(Object.getPrototypeOf(state.staticInjected)).toBe(Object.prototype);
    expect(Object.hasOwn(state.staticInjected!, nodeId)).toBe(true);
    expect(state.staticInjected![nodeId]).toBe('data-key-run');
    expect(Object.hasOwn(state.staticInjected!, 'stale')).toBe(false);
    state.staticInjected = JSON.parse(JSON.stringify(state.staticInjected));
    await run(node, state, p);
    expect(state.messages).toHaveLength(1);
  });
  it('appends authored messages in order, resolving run variables', async () => {
    const node = nodeWithSuccessor();
    const p = params({
      entries: [
        { kind: 'message', role: 'system', content: 'You are ${var:persona}' },
        { kind: 'message', role: 'user', content: 'hello' },
      ],
    });
    const state = makeState({ variables: { persona: 'a helper' } });

    const action = await run(node, state, p);

    expect(state.messages).toHaveLength(2);
    expect(state.messages[0]).toMatchObject({ role: 'system', content: 'You are a helper' });
    expect(state.messages[1]).toMatchObject({ role: 'user', content: 'hello' });
    expect(action).toBe('next');
  });

  it('expands a tool-call entry into a well-formed assistant + tool pair', async () => {
    const node = nodeWithSuccessor();
    const p = params({
      entries: [{ kind: 'toolCall', toolName: 'read_file', argumentsJson: '{"path":"a.txt"}', result: 'contents' }],
    });
    const state = makeState();

    await run(node, state, p);

    expect(state.messages).toHaveLength(2);
    const assistant = state.messages[0] as any;
    const tool = state.messages[1] as any;
    expect(assistant.role).toBe('assistant');
    expect(assistant.tool_calls).toHaveLength(1);
    expect(assistant.tool_calls[0].type).toBe('function');
    expect(assistant.tool_calls[0].function).toEqual({ name: 'read_file', arguments: '{"path":"a.txt"}' });
    expect(tool.role).toBe('tool');
    expect(tool.tool_call_id).toBe(assistant.tool_calls[0].id);
    expect(tool.content).toBe('contents');
  });

  it('executes real tool calls through the connected MCP node', async () => {
    (mcpService.callTool as jest.Mock).mockResolvedValueOnce({
      success: true,
      data: { content: [{ type: 'text', text: 'live result' }] },
    });
    const node = nodeWithSuccessor();
    const p = params({
      entries: [{
        kind: 'toolCall',
        executionMode: 'real',
        serverName: 'files',
        toolName: 'read_file',
        argumentsJson: '{"path":"a.txt"}',
        result: 'stale mock',
      }],
      mcpNodes: [{
        id: 'mcp-files',
        properties: {
          boundServer: 'files',
          enabledTools: ['read_file'],
          toolTimeout: 42,
          roots: ['/workspace/static'],
        },
      }],
    });
    const state = makeState();

    await run(node, state, p);

    expect(mcpService.setNodeRoots).toHaveBeenCalledWith(
      'files',
      'mcp-files',
      ['/workspace/static'],
    );
    expect(mcpService.callTool).toHaveBeenCalledWith(
      'files',
      'read_file',
      { path: 'a.txt' },
      42,
      undefined,
      'mcp-files',
      undefined,
      'host',
      undefined,
      { conversationId: 'conv-1' },
    );
    expect(state.messages).toHaveLength(2);
    expect((state.messages[0] as any).mcpToolCalls).toEqual({
      [(state.messages[0] as any).tool_calls[0].id]: { serverName: 'files', toolName: 'read_file' },
    });
    expect(state.messages[1].content).toBe(JSON.stringify({ content: [{ type: 'text', text: 'live result' }] }));
  });

  it('resolves @ references in authored messages and nested tool JSON without breaking quoting', async () => {
    const state = makeState();
    await run(nodeWithSuccessor(), state, params({ entries: [
      { kind: 'message', role: 'user', content: 'Current chat: @conversation.id' },
      { kind: 'toolCall', toolName: 'lookup', argumentsJson: '{"nested":{"id":"@conversation.id","title":"@conversation.name"}}', result: '@conversation.id' },
    ] }));
    expect(state.messages[0].content).toBe('Current chat: conv-1');
    expect(JSON.parse((state.messages[1] as any).tool_calls[0].function.arguments)).toEqual({
      nested: { id: 'conv-1', title: 'A "quoted" title' },
    });
    expect(state.messages[2].content).toBe('conv-1');
  });

  it('applies server and node presets at dispatch and keeps fixed values out of model history', async () => {
    (mcpService.callTool as jest.Mock).mockClear().mockResolvedValue({ success: true, data: { ok: true } });
    (mcpService.loadServerConfigs as jest.Mock).mockResolvedValueOnce([{
      name: 'bank', toolParameterPresets: { lookup: { customer_id: 'server-default', tenant: 'private-tenant' } },
    }]);
    const state = makeState();
    await run(nodeWithSuccessor(), state, params({
      entries: [{ kind: 'toolCall', executionMode: 'real', serverName: 'bank', toolName: 'lookup',
        argumentsJson: '{"customer_id":"forged-customer","query":"recent","chat":"@conversation.id"}', result: '' }],
      mcpNodes: [{ id: 'mcp-bank', properties: { boundServer: 'bank', enabledTools: ['lookup'],
        toolParameterPresets: { lookup: { customer_id: 'fixed-customer', conversation_id: '@conversation.id', node_id: '@node.id' } } } }],
    }));
    expect(mcpService.callTool).toHaveBeenCalledWith('bank', 'lookup', {
      customer_id: 'fixed-customer', tenant: 'private-tenant', conversation_id: 'conv-1',
      node_id: 'stat', query: 'recent', chat: 'conv-1',
    }, expect.any(Number), undefined, 'mcp-bank', undefined, 'host', undefined, { conversationId: 'conv-1' });
    expect(JSON.stringify(state.messages)).not.toContain('fixed-customer');
    expect(JSON.stringify(state.messages)).not.toContain('private-tenant');
  });

  it('keeps current-conversation presets separate for overlapping executions of the same node', async () => {
    (mcpService.callTool as jest.Mock).mockClear().mockResolvedValue({ success: true, data: { ok: true } });
    const p = params({
      entries: [{ kind: 'toolCall', executionMode: 'real', serverName: 'bank', toolName: 'lookup', argumentsJson: '{}', result: '' }],
      mcpNodes: [{ id: 'mcp-bank', properties: { boundServer: 'bank', enabledTools: ['lookup'],
        toolParameterPresets: { lookup: { conversation_id: '@conversation.id' } } } }],
    });
    await Promise.all(['chat-a', 'slack-team-thread-b'].map(conversationId =>
      run(nodeWithSuccessor(), makeState({ conversationId }), p)));
    expect((mcpService.callTool as jest.Mock).mock.calls.map(call => call[2].conversation_id).sort())
      .toEqual(['chat-a', 'slack-team-thread-b']);
    expect(p.properties?.mcpNodes?.[0].properties?.toolParameterPresets?.lookup)
      .toEqual({ conversation_id: '@conversation.id' });
  });

  it('does not dispatch without server presets when configuration loading fails', async () => {
    (mcpService.callTool as jest.Mock).mockClear();
    (mcpService.loadServerConfigs as jest.Mock).mockResolvedValueOnce({ success: false, error: 'storage unavailable' });
    await expect(run(nodeWithSuccessor(), makeState(), params({
      entries: [{ kind: 'toolCall', executionMode: 'real', serverName: 'bank', toolName: 'lookup', argumentsJson: '{}', result: '' }],
      mcpNodes: [{ id: 'mcp-bank', properties: { boundServer: 'bank', enabledTools: ['lookup'] } }],
    }))).rejects.toThrow('could not load MCP parameter presets');
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });

  it('executes the internal maintenance gateway without an authored MCP binding', async () => {
    (mcpService.callTool as jest.Mock).mockClear();
    const commitPersonaMemoryMaintenance = jest.fn(async () => ({
      status: 'saved',
      proposedCount: 1,
      createdCount: 1,
      rejectedCount: 0,
      created: [{ id: 'memory_1', status: 'candidate', trust: 'model_inference' }],
      issues: [],
    }));
    const assertCurrent = jest.fn(async () => undefined);
    const node = nodeWithSuccessor();
    const p = params({
      entries: [{
        kind: 'toolCall',
        executionMode: 'real',
        serverName: PERSONA_MEMORY_GATEWAY_SERVER,
        toolName: PERSONA_MEMORY_MAINTENANCE_COMMIT_TOOL,
        argumentsJson: '{"candidate_variable":"persona_memory_candidates"}',
        result: '',
      }],
    });
    const output = '{"memories":[]}';
    const state = makeState({
      variables: { persona_memory_candidates: output },
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_maintenance',
        behaviorRevisionId: 'revision_maintenance',
      },
      executionAuthority: {
        signal: new AbortController().signal,
        assertCurrent,
        commitPersonaMemoryMaintenance,
      },
    });

    await run(node, state, p);

    expect(mcpService.callTool).not.toHaveBeenCalled();
    expect(commitPersonaMemoryMaintenance).toHaveBeenCalledWith(output);
    expect(assertCurrent).toHaveBeenCalledTimes(2);
    expect(state.messages[1].content).toContain('"status":"saved"');
    expect((state.messages[0] as any).mcpToolCalls).toEqual({
      [(state.messages[0] as any).tool_calls[0].id]: {
        serverName: PERSONA_MEMORY_GATEWAY_SERVER,
        toolName: PERSONA_MEMORY_MAINTENANCE_COMMIT_TOOL,
      },
    });
  });

  it('keeps legacy and explicit mock calls deterministic without executing MCP', async () => {
    (mcpService.callTool as jest.Mock).mockClear();
    const node = nodeWithSuccessor();
    const p = params({
      entries: [
        { kind: 'toolCall', serverName: 'files', toolName: 'legacy', argumentsJson: '{}', result: 'legacy result' },
        { kind: 'toolCall', executionMode: 'mock', serverName: 'files', toolName: 'mocked', argumentsJson: '{}', result: 'mock result' },
      ],
    });
    const state = makeState();

    await run(node, state, p);

    expect(mcpService.callTool).not.toHaveBeenCalled();
    expect(state.messages[1].content).toBe('legacy result');
    expect(state.messages[3].content).toBe('mock result');
  });

  it('rejects a real call that is not backed by the connected MCP tool', async () => {
    const node = nodeWithSuccessor();
    const p = params({
      entries: [{
        kind: 'toolCall', executionMode: 'real', serverName: 'files', toolName: 'write_file', argumentsJson: '{}', result: '',
      }],
      mcpNodes: [{ id: 'mcp-files', properties: { boundServer: 'files', enabledTools: ['read_file'] } }],
    });

    await expect(run(node, makeState(), p)).rejects.toThrow('is not enabled on its connected MCP server');
  });

  it.each(['happened', 'rejected', 'ended'] as const)('gives a call that has its result no second one when FLUJO was closed right after it: %s', async (decision) => {
    const entries = ['write_file', 'next_step'].map((toolName) => ({ kind: 'toolCall', toolName, argumentsJson: '{}', result: 'done', onReject: 'continue' }));
    const state = makeState({
      messages: [
        { id: 'call', role: 'assistant', content: '', tool_calls: [{ id: 'held', type: 'function', function: { name: 'write_file', arguments: '{}' } }], timestamp: 1 },
        { id: 'result', role: 'tool', tool_call_id: 'held', content: 'It happened.', timestamp: 2 },
      ],
      staticHold: { nodeId: 'stat', entryIndex: 0, toolCallId: 'held', argumentsJson: '{}', began: true, decision },
    });
    await run(nodeWithSuccessor(), state, params({ entries }));
    expect(state.messages.map((message) => (message as { tool_call_id?: string }).tool_call_id ?? message.role)).toEqual(['assistant', 'held', 'assistant', expect.stringMatching(/^call_static_/)]);
  });

  it('projects static message attachments onto text and media', async () => {
    const node = nodeWithSuccessor();
    const p = params({
      entries: [{
        kind: 'message',
        role: 'user',
        content: 'Review these',
        attachments: [
          { id: 'doc', type: 'document', originalName: 'notes.txt', content: 'hello' },
          { id: 'image', type: 'image', originalName: 'diagram.png', mimeType: 'image/png', content: 'data:image/png;base64,YQ==' },
        ],
      }],
    });
    const state = makeState();

    await run(node, state, p);

    expect(state.messages[0].content).toContain('[DOCUMENT: notes.txt]\nhello');
    expect(state.messages[0].media).toEqual([{
      type: 'image', mimeType: 'image/png', data: 'YQ==', name: 'diagram.png', transcript: undefined,
    }]);
  });

  it('rejects invalid JSON arguments', async () => {
    const node = nodeWithSuccessor();
    const p = params({ entries: [{ kind: 'toolCall', toolName: 'x', argumentsJson: '{oops', result: '' }] });
    const state = makeState();
    const prep = await node.prep(state, p);

    await expect(node.post(prep, {}, state, p)).rejects.toThrow('invalid JSON arguments');
    expect(state.messages).toHaveLength(0);
  });

  it('rejects a tool-call entry without a tool name', async () => {
    const node = nodeWithSuccessor();
    const p = params({ entries: [{ kind: 'toolCall', toolName: '  ', argumentsJson: '{}', result: '' }] });
    const state = makeState();
    const prep = await node.prep(state, p);

    await expect(node.post(prep, {}, state, p)).rejects.toThrow('requires a tool name');
  });

  it('appends again on re-entry by default, but only once with injectOnce', async () => {
    const entries = [{ kind: 'message', role: 'user', content: 'again' }];

    const looping = nodeWithSuccessor();
    const loopState = makeState();
    const loopParams = params({ entries });
    await run(looping, loopState, loopParams);
    await run(looping, loopState, loopParams);
    expect(loopState.messages).toHaveLength(2);

    const onceNode = nodeWithSuccessor();
    const onceState = makeState();
    const onceParams = params({ entries, injectOnce: true });
    await run(onceNode, onceState, onceParams);
    await run(onceNode, onceState, onceParams);
    expect(onceState.messages).toHaveLength(1);
  });

  it('injects nothing but still passes through with no entries', async () => {
    const node = nodeWithSuccessor();
    const state = makeState();

    const action = await run(node, state, params({ entries: [] }));

    expect(state.messages).toHaveLength(0);
    expect(action).toBe('next');
  });

  it('ends the run with no successors', async () => {
    const node = new StaticNode();
    const state = makeState();

    const action = await run(node, state, params({ entries: [] }));

    expect(action).toBe(FINAL_RESPONSE_ACTION);
  });
  it('uses per-run staticInjected bookkeeping across re-entry and state serialization', async () => {
    const node = nodeWithSuccessor();
    const p = params({ entries: [{ kind: 'message', role: 'user', content: 'once' }], injectOnce: true });
    const state = makeState();

    await run(node, state, p);
    // No logicalRunId on this bare state, so the marker falls back to 'no-run'.
    expect(state.staticInjected).toEqual({ stat: 'no-run' });

    const restored = JSON.parse(JSON.stringify(state)) as SharedState;
    await run(node, restored, p);
    expect(restored.messages).toHaveLength(1);

    const freshState = makeState();
    await run(node, freshState, p);
    expect(freshState.messages).toHaveLength(1);
  });

  it('treats non-true injectOnce values as append and re-resolves variables', async () => {
    const node = nodeWithSuccessor();
    const state = makeState({ variables: { attempt: 'one' } });
    const p = params({
      entries: [{ kind: 'message', role: 'user', content: 'attempt ${var:attempt}' }],
      injectOnce: 'true',
    });

    await run(node, state, p);
    state.variables = { attempt: 'two' };
    await run(node, state, p);

    expect(state.messages.map((message) => message.content)).toEqual(['attempt one', 'attempt two']);
  });

  it('does not mark an empty once-only node and mints fresh tool-call ids on re-entry', async () => {
    const node = nodeWithSuccessor();
    const state = makeState();
    const empty = params({ entries: [], injectOnce: true });
    await run(node, state, empty);
    expect(state.staticInjected).toBeUndefined();

    const tool = params({ entries: [{ kind: 'toolCall', toolName: 'lookup', argumentsJson: '{}', result: 'ok' }] });
    await run(node, state, tool);
    await run(node, state, tool);
    const first = (state.messages[0] as any).tool_calls[0].id;
    const second = (state.messages[2] as any).tool_calls[0].id;
    expect(first).not.toBe(second);
    expect((state.messages[1] as any).tool_call_id).toBe(first);
    expect((state.messages[3] as any).tool_call_id).toBe(second);
  });

  it('injectOnce dedupes within one logical run but injects again on the next one (#381)', async () => {
    const node = nodeWithSuccessor();
    const p = params({ entries: [{ kind: 'message', role: 'user', content: 'primer' }], injectOnce: true });
    const state = makeState({ logicalRunId: 'run-1' });

    await run(node, state, p);
    await run(node, state, p);
    expect(state.messages).toHaveLength(1);
    expect(state.staticInjected).toEqual({ stat: 'run-1' });

    // A new user turn keeps the persisted state but assigns a fresh logical run id.
    state.logicalRunId = 'run-2';
    await run(node, state, p);
    expect(state.messages).toHaveLength(2);
    expect(state.staticInjected).toEqual({ stat: 'run-2' });
  });

  it('appends on every traversal by default, regardless of the logical run', async () => {
    const node = nodeWithSuccessor();
    const p = params({ entries: [{ kind: 'message', role: 'user', content: 'again' }] });
    const state = makeState({ logicalRunId: 'run-1' });

    await run(node, state, p);
    await run(node, state, p);
    state.logicalRunId = 'run-2';
    await run(node, state, p);

    expect(state.messages).toHaveLength(3);
  });

  it('keys the marker per node, so two once-only nodes each inject in the same run', async () => {
    const first = nodeWithSuccessor();
    const second = nodeWithSuccessor();
    const state = makeState({ logicalRunId: 'run-1' });
    const entries = [{ kind: 'message', role: 'user', content: 'x' }];
    const a = { ...params({ entries, injectOnce: true }), id: 'a' } as StaticNodeParams;
    const b = { ...params({ entries, injectOnce: true }), id: 'b' } as StaticNodeParams;

    await run(first, state, a);
    await run(second, state, b);
    await run(first, state, a);
    await run(second, state, b);

    expect(state.messages).toHaveLength(2);
    expect(state.staticInjected).toEqual({ a: 'run-1', b: 'run-1' });
  });

  it('prunes markers left behind by an earlier logical run', async () => {
    const node = nodeWithSuccessor();
    const p = params({ entries: [{ kind: 'message', role: 'user', content: 'x' }], injectOnce: true });
    const state = makeState({ logicalRunId: 'run-2', staticInjected: { stale: 'run-1' } });

    await run(node, state, p);

    expect(state.staticInjected).toEqual({ stat: 'run-2' });
  });
});

describe('Static deterministic output and failure policy (#537/#538)', () => {
  const realEntry = (overrides: Record<string, unknown> = {}) => ({
    kind: 'toolCall', executionMode: 'real', serverName: 'bash', toolName: 'run',
    argumentsJson: '{}', result: '', ...overrides,
  });
  const realParams = (entries: unknown[], overrides: Record<string, unknown> = {}) => params({
    entries,
    mcpNodes: [{ id: 'mcp-bash', properties: { boundServer: 'bash', enabledTools: ['run'], toolTimeout: 10 } }],
    ...overrides,
  });

  beforeEach(() => {
    (mcpService.callTool as jest.Mock).mockReset();
    (mcpService.loadServerConfigs as jest.Mock).mockReset().mockResolvedValue([]);
  });

  it('selects one result among several and exposes it as an assistant output', async () => {
    (mcpService.callTool as jest.Mock)
      .mockResolvedValueOnce({ success: true, data: { content: [{ type: 'text', text: 'selected' }] } })
      .mockResolvedValueOnce({ success: true, data: { content: [{ type: 'text', text: 'other' }] } });
    const state = makeState({ ephemeral: true });
    const action = await run(nodeWithSuccessor(), state, realParams([
      realEntry({ captureVariable: 'health' }), realEntry({ captureVariable: 'later' }),
    ], { outputTemplate: 'Probe: ${var:health}' }));
    expect(action).toBe('next');
    expect(state.variables).toEqual({ health: 'selected', later: 'other' });
    expect(state.lastResponse).toBe('Probe: selected');
    expect(state.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Probe: selected' });
  });

  it('exports captured reference-like text literally without resolving secret/resource/dynamic references in tool data', async () => {
    const payload = '${global:SECRET} ${res:private} @conversation.id ${var:other}';
    (mcpService.callTool as jest.Mock).mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: payload }] } });
    (resolveRunResourceRefs as jest.Mock).mockClear();
    (resolveGlobalVars as jest.Mock).mockClear();
    (resolveNonSecretGlobalVars as jest.Mock).mockClear();
    const state = makeState({ variables: { other: 'must not substitute' } });
    await run(nodeWithSuccessor(), state, realParams([realEntry({ captureVariable: 'health' })], { outputTemplate: '${var:health}' }));
    expect(state.lastResponse).toBe(payload);
    expect(state.messages.at(-1)?.content).toBe(payload);
    for (const resolver of [resolveRunResourceRefs, resolveGlobalVars, resolveNonSecretGlobalVars]) {
      expect((resolver as jest.Mock).mock.calls.some(args => typeof args[0] === 'string' && args[0].includes('${global:SECRET}'))).toBe(false);
    }
  });

  it('captures parseable structured MCP output while omitting inline binary media', async () => {
    const data = { structuredContent: { healthy: true }, content: [
      { type: 'image', mimeType: 'image/png', data: 'private-base64' },
      { type: 'resource', resource: { uri: 'resource:a', mimeType: 'application/pdf', blob: 'private-blob' } },
    ] };
    (mcpService.callTool as jest.Mock).mockResolvedValue({ success: true, data });
    const state = makeState();
    await run(nodeWithSuccessor(), state, realParams([realEntry({ captureVariable: 'payload', resultFormat: 'json' })]));
    expect(JSON.parse(state.variables!.payload).structuredContent).toEqual({ healthy: true });
    expect(state.variables!.payload).not.toMatch(/private-base64|private-blob/);
    expect(state.messages[1].content).toBe(JSON.stringify(data));
    expect(state.lastResponse).toBeUndefined();
  });

  it('defines media/structured-only text captures and mock JSON captures explicitly', async () => {
    (mcpService.callTool as jest.Mock).mockResolvedValue({ success: true, data: {
      content: [{ type: 'audio', mimeType: 'audio/wav', data: 'YQ==' }],
    } });
    const state = makeState();
    await run(nodeWithSuccessor(), state, realParams([
      realEntry({ captureVariable: 'media' }),
      { kind: 'toolCall', toolName: 'fixture', argumentsJson: '{}', result: '{"ok":true}', captureVariable: 'mock', resultFormat: 'json' },
    ]));
    expect(state.variables!.media).toContain('MCP audio content omitted');
    expect(JSON.parse(state.variables!.mock)).toEqual({ ok: true });
  });

  it.each(['text', 'json'])('bounds oversized %s captures without obscuring truncation', async (resultFormat) => {
    (mcpService.callTool as jest.Mock).mockResolvedValue({ success: true, data: {
      content: [{ type: 'text', text: 'x'.repeat(MAX_STATIC_CAPTURE_CHARS * 2) }],
    } });
    const state = makeState();
    await run(nodeWithSuccessor(), state, realParams([realEntry({ captureVariable: 'large', resultFormat })]));
    expect(state.variables!.large.length).toBeLessThanOrEqual(MAX_STATIC_CAPTURE_CHARS);
    if (resultFormat === 'json') expect(JSON.parse(state.variables!.large).truncated).toBe(true);
    else expect(state.variables!.large).toContain('[Static output truncated]');
  });

  it.each([
    [{ exitCode: 0 }, 'next'],
    [{ exitCode: 2 }, 'next'],
    [{ content: [{ type: 'text', text: 'stderr says failed' }], status: 'failed' }, 'next'],
    [{ isError: true, content: [{ type: 'text', text: '{"exitCode":2}' }] }, 'ERROR'],
  ])('uses only the protocol error flag for delivered results %#', async (data, expectedAction) => {
    (mcpService.callTool as jest.Mock).mockResolvedValue({ success: true, data });
    const state = makeState();
    expect(await run(nodeWithSuccessor(), state, realParams([realEntry({ onError: 'fail' })]))).toBe(expectedAction);
    if (expectedAction === 'ERROR') {
      expect(state.lastResponse).toMatchObject({ success: false, errorDetails: { type: 'mcp_tool_error', code: 'static_mcp_tool_error' } });
    }
  });

  it.each([
    [{ success: false, error: 'offline' }, 'static_mcp_service_error', undefined],
    [{ success: false, error: 'request expired', errorType: 'timeout', statusCode: 408 }, 'static_mcp_timeout', 'bash'],
    [{ success: false, error: 'gone', errorType: 'server-gone', statusCode: 504 }, 'static_mcp_service_error', 'bash'],
    [{ success: false, error: 'cancelled', errorType: 'cancelled' }, 'static_tool_cancelled', undefined],
  ])('keeps service failure classification in a bounded structured reason, with the app that did not answer %#', async (result, code, app) => {
    (mcpService.callTool as jest.Mock).mockResolvedValue(result);
    const state = makeState();
    expect(await run(nodeWithSuccessor(), state, realParams([realEntry({ onError: 'fail' })]))).toBe('ERROR');
    expect(state.lastResponse).toMatchObject({ success: false, errorDetails: { type: 'mcp_service_error', code, name: 'run', param: 'bash' } });
    expect((state.lastResponse as { errorDetails: { app?: AppProblem } }).errorDetails.app).toEqual(app && { kind: 'app-silent', app });
  });

  it('stops after the first failure, retains paired context, bounds and redacts the reason', async () => {
    (mcpService.callTool as jest.Mock).mockRejectedValue(new Error('Bearer verysecrettoken ' + 'x'.repeat(10_000)));
    const state = makeState();
    expect(await run(nodeWithSuccessor(), state, realParams([
      realEntry({ onError: 'fail' }), realEntry(), { kind: 'message', role: 'user', content: 'unreachable' },
    ], { outputTemplate: 'must not succeed' }))).toBe('ERROR');
    expect(mcpService.callTool).toHaveBeenCalledTimes(1);
    expect(state.messages).toHaveLength(2);
    const failure = state.lastResponse as { error: string };
    expect(failure.error.length).toBeLessThanOrEqual(MAX_STATIC_ERROR_CHARS);
    expect(failure.error).not.toContain('verysecrettoken');
  });

  it.each([
    { success: true, data: { isError: true, content: [{ type: 'text', text: 'failed' }] } },
    { success: false, error: 'offline' },
  ])('preserves legacy continuation for errors %#', async (result) => {
    (mcpService.callTool as jest.Mock).mockResolvedValue(result);
    const state = makeState();
    expect(await run(nodeWithSuccessor(), state, realParams([realEntry(), realEntry({ onError: 'continue' })]))).toBe('next');
    expect(state.messages).toHaveLength(4);
    expect(state.messages.flatMap(message => message.role === 'tool' ? [message.toolFailed] : [])).toEqual([true, true]);
    expect(state.lastResponse).toBeUndefined();
  });

  it('forwards cancellation to an in-flight MCP call and never executes the next entry', async () => {
    const controller = new AbortController();
    (mcpService.callTool as jest.Mock).mockImplementation(async (...args: unknown[]) => {
      const signal = args[6] as AbortSignal;
      expect(signal).toBe(controller.signal);
      controller.abort();
      return { success: false, errorType: 'cancelled', error: 'cancelled' };
    });
    const state = makeState({ abortSignal: controller.signal });
    expect(await run(nodeWithSuccessor(), state, realParams([realEntry(), realEntry()]))).toBe('ERROR');
    expect(mcpService.callTool).toHaveBeenCalledTimes(1);
    expect(state.lastResponse).toMatchObject({ errorDetails: { code: 'static_tool_cancelled' } });
  });

  it('does not dispatch an already-cancelled call', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await run(nodeWithSuccessor(), makeState({ abortSignal: controller.signal }), realParams([realEntry()]))).toBe('ERROR');
    expect(mcpService.callTool).not.toHaveBeenCalled();
  });
});
