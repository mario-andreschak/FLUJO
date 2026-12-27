/**
 * Tests for the #13 subflow node (flow-as-callable consumer).
 *
 * SubflowNode runs another flow via runFlow in ephemeral mode and folds the
 * result back into the parent conversation. runFlow is mocked here (the keystone
 * itself is covered by runFlow.test.ts), so these tests pin the node's contract:
 *   - it calls runFlow with the child flowId, the mapped prompt, ephemeral mode,
 *     and depth = parent runDepth + 1;
 *   - a successful run appends the subflow output as an assistant message
 *     attributed to this node and hands off to the node's successor edge;
 *   - with no successor it returns to an inferred Process caller when present,
 *     otherwise it ends the flow (FINAL_RESPONSE_ACTION);
 *   - a failed subflow surfaces as ERROR_ACTION;
 *   - a missing subflowId fails without ever calling runFlow.
 *
 * The lazy `await import('../runFlow')` inside execCore resolves to the same
 * module path as the alias below, so jest.mock intercepts it.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import {
  FINAL_RESPONSE_ACTION,
  ERROR_ACTION,
  IMPLICIT_SUBFLOW_RETURN_ACTION,
} from '@/backend/execution/flow/types';

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: jest.fn(async (input: any) => {
    if (input.flowId === 'error-flow') {
      return {
        status: 'error',
        conversationId: 'sub',
        outputText: '',
        messages: [],
        error: { message: 'subflow boom', statusCode: 500 },
        finalAction: 'ERROR',
        sharedState: {},
      };
    }
    return {
      status: 'completed',
      conversationId: 'sub',
      outputText: input.prompt !== undefined ? `echo:${input.prompt}` : 'echo:history',
      messages: [],
      finalAction: 'FINAL_RESPONSE',
      sharedState: {},
    };
  }),
}));

// prep() looks up the child flow's display name (subflow:start attribution)
// via a dynamic import of the flow service; mock it so tests never touch disk.
jest.mock('@/backend/services/flow/index', () => ({
  flowService: {
    getFlow: jest.fn(async (id: string) => ({ id, name: `flow-${id}` })),
    loadFlows: jest.fn(async () => []),
  },
}));

import { SubflowNode, FinishNode } from '@/backend/execution/flow/nodes';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { ModelHandler } from '@/backend/execution/flow/handlers/ModelHandler';

const runFlowMock = runFlow as jest.Mock;

function makeState(overrides: Partial<SharedState> = {}): SharedState {
  return {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [{ role: 'user', content: 'hello world', id: 'u1', timestamp: 1 } as any],
    flowId: 'parent-flow',
    conversationId: 'parent-conv',
    runDepth: 0,
    title: 't',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  } as SharedState;
}

function makeNode(properties: Record<string, unknown>, successorEdge?: string): SubflowNode {
  const node = new SubflowNode();
  node.setParams({}, { id: 'sub-node', label: 'Sub', type: 'subflow', properties });
  if (successorEdge) {
    node.addSuccessor(new FinishNode(), successorEdge);
  }
  return node;
}

beforeEach(() => {
  runFlowMock.mockClear();
});

describe('SubflowNode', () => {
  it('gives the child the parent approval setting and asks in the conversation on screen (#1284)', async () => {
    const node = makeNode({ subflowId: 'inner-flow', saveConversation: false }, 'edge-next');
    const state = makeState({ requireApproval: true, onApprovalRequired: 'pause' });

    await node.run(state);

    expect(runFlowMock.mock.calls[0][0]).toMatchObject({
      requireApproval: 'ask',
      approvalConversationId: 'parent-conv',
      onApprovalRequired: 'pause',
    });
  });

  it('inherits the public request ceiling and folds a capped child answer into the parent', async () => {
    const node = makeNode({ subflowId: 'inner-flow', saveConversation: false }, 'edge-next');
    const state = makeState({ requestModelOverrides: { maxTokens: 50 } });
    runFlowMock.mockResolvedValueOnce({
      status: 'completed', conversationId: 'sub', outputText: 'partial', outputLimitReached: true,
      messages: [
        { id: 'partial', role: 'assistant', content: 'partial', cutOff: 'length' },
        { id: 'final', role: 'assistant', content: 'final' },
      ],
      finalAction: 'FINAL_RESPONSE', sharedState: {},
    });

    await node.run(state);

    expect(runFlowMock.mock.calls[0][0]).toMatchObject({ requestModelOverrides: { maxTokens: 50 } });
    expect(state.messages.at(-1)).toMatchObject({ role: 'assistant', cutOff: 'length' });
  });

  it('keeps asking in the outermost conversation from a nested child (#1284)', async () => {
    const node = makeNode({ subflowId: 'inner-flow', saveConversation: false }, 'edge-next');
    const state = makeState({ conversationId: 'child-conv', ephemeral: true, approvalConversationId: 'root-conv' });

    await node.run(state);

    expect(runFlowMock.mock.calls[0][0]).toMatchObject({ requireApproval: 'never', approvalConversationId: 'root-conv' });
  });

  it('runs the child flow ephemerally at depth+1 and hands off to its successor', async () => {
    // Explicit opt-out keeps this ephemeral: since #138 the canonical default is
    // ON (absent saveConversation persists), so this contract test pins the
    // ephemeral/handoff path via an explicit `saveConversation: false`.
    const node = makeNode({ subflowId: 'inner-flow', saveConversation: false }, 'edge-next');
    const state = makeState();

    const { action } = await node.run(state);

    // Default (no promptTemplate): the parent history is passed, not a prompt.
    const call = runFlowMock.mock.calls[0][0];
    expect(call).toMatchObject({ flowId: 'inner-flow', source: 'subflow', mode: 'ephemeral', depth: 1, requireApproval: 'never' });
    expect(call.prompt).toBeUndefined();
    expect(call.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'hello world' }),
    ]);

    // Subflow output folded back into the parent transcript as this node's
    // message, framed as a returned sub-agent result (#218) while the RAW text
    // is preserved verbatim (and stays clean on lastResponse for captures).
    const last = state.messages[state.messages.length - 1];
    expect(last.role).toBe('assistant');
    expect(last.content).toContain('echo:history');
    expect(last.content).toContain('Returned result from sub-agent');
    expect(last.processNodeId).toBe('sub-node');
    expect(state.lastResponse).toBe('echo:history');

    // Hands off via the successor edge.
    expect(action).toBe('edge-next');
  });

  it('passes sanitized history: drops system/tool/handoff plumbing and processNodeId', async () => {
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    const state = makeState({
      messages: [
        { role: 'system', content: 'parent system prompt', id: 's1', timestamp: 1 } as any,
        { role: 'user', content: 'I want to research about cats', id: 'u1', timestamp: 2, processNodeId: 'parent-start' } as any,
        { role: 'assistant', content: "I'll hand this off", id: 'a1', timestamp: 3, processNodeId: 'parent-proc',
          tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'handoff_to_x', arguments: '{}' } }] } as any,
        { role: 'tool', tool_call_id: 'tc1', content: 'Handoff processed', id: 't1', timestamp: 4 } as any,
      ],
    });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    // system, tool, and the handoff assistant turn are all gone; processNodeId
    // stripped. Left ending on the user's actual task.
    expect(call.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'I want to research about cats' }),
    ]);
    expect(call.messages.every((m: any) => m.processNodeId === undefined)).toBe(true);
  });

  it("inputMode 'full-history' (the default) passes the whole sanitized transcript", async () => {
    // An orchestrator loop: an already-finished task, then the current task.
    const node = makeNode({ subflowId: 'inner-flow', inputMode: 'full-history' }, 'edge-next');
    const state = makeState({
      messages: [
        { role: 'user', content: 'Plan issue #69', id: 'u1', timestamp: 1 } as any,
        { role: 'assistant', content: 'Done with #69', id: 'a1', timestamp: 2 } as any,
        { role: 'user', content: 'Plan issue #70', id: 'u2', timestamp: 3 } as any,
      ],
    });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    expect(call.messages.map((m: any) => m.content)).toEqual([
      'Plan issue #69',
      'Done with #69',
      'Plan issue #70',
    ]);
  });

  it("inputMode 'latest-message' scopes the subflow to only the most recent user instruction (#74)", async () => {
    const node = makeNode({ subflowId: 'inner-flow', inputMode: 'latest-message' }, 'edge-next');
    const state = makeState({
      messages: [
        { role: 'user', content: 'Plan issue #69', id: 'u1', timestamp: 1 } as any,
        { role: 'assistant', content: 'Done with #69', id: 'a1', timestamp: 2 } as any,
        { role: 'user', content: 'Plan issue #70', id: 'u2', timestamp: 3 } as any,
      ],
    });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    // Only the current task survives — the finished #69 task can't re-anchor it.
    expect(call.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'Plan issue #70' }),
    ]);
    expect(call.prompt).toBeUndefined();
  });

  it("inputMode 'latest-message' PRESERVES a trailing Process-node output for the current turn (#119)", async () => {
    // Regression for #119: a Process node hands off to this subflow, so the last
    // message is the Process node's produced instruction (an assistant turn that
    // sits AFTER the last user message). The old selector returned only the last
    // user message and silently dropped that output. It must now survive.
    const node = makeNode({ subflowId: 'inner-flow', inputMode: 'latest-message' }, 'edge-next');
    const state = makeState({
      messages: [
        { role: 'user', content: 'Plan issue #70', id: 'u1', timestamp: 1 } as any,
        { role: 'assistant', content: 'Detailed instruction from process node', id: 'a1', timestamp: 2, processNodeId: 'parent-proc' } as any,
      ],
    });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    // Both the current user task AND the Process node's trailing output reach the
    // subflow (processNodeId stripped by sanitizeForSubflow).
    expect(call.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'Plan issue #70' }),
      expect.objectContaining({ role: 'assistant', content: 'Detailed instruction from process node' }),
    ]);
    expect(call.messages.every((m: any) => m.processNodeId === undefined)).toBe(true);
    expect(call.prompt).toBeUndefined();
  });

  it("inputMode 'latest-message' compresses several trailing assistant turns to just the LAST one", async () => {
    // Only the latest exchange (last user + last assistant) survives — earlier
    // nodes' outputs since the last user message are dropped.
    const node = makeNode({ subflowId: 'inner-flow', inputMode: 'latest-message' }, 'edge-next');
    const state = makeState({
      messages: [
        { role: 'user', content: 'Plan issue #70', id: 'u1', timestamp: 1 } as any,
        { role: 'assistant', content: 'A output', id: 'a1', timestamp: 2 } as any,
        { role: 'assistant', content: 'B output', id: 'a2', timestamp: 3 } as any,
        { role: 'assistant', content: 'C output', id: 'a3', timestamp: 4 } as any,
      ],
    });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    expect(call.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'Plan issue #70' }),
      expect.objectContaining({ role: 'assistant', content: 'C output' }),
    ]);
    expect(call.prompt).toBeUndefined();
  });

  it('back-compat: a promptTemplate with no inputMode is treated as isolated (sent as a prompt)', async () => {
    const node = makeNode({ subflowId: 'inner-flow', promptTemplate: 'use me instead' }, 'edge-next');
    await node.run(makeState());

    const call = runFlowMock.mock.calls[0][0];
    expect(call.prompt).toBe('use me instead');
    expect(call.messages).toBeUndefined();
  });

  it("inputMode 'isolated' sends the promptTemplate as the subflow's prompt, ignoring the history", async () => {
    const node = makeNode({ subflowId: 'inner-flow', inputMode: 'isolated', promptTemplate: 'fixed task' }, 'edge-next');
    await node.run(makeState({
      messages: [{ role: 'user', content: 'conversation task', id: 'u1', timestamp: 1 } as any],
    }));

    const call = runFlowMock.mock.calls[0][0];
    expect(call.prompt).toBe('fixed task');
    expect(call.messages).toBeUndefined();
  });

  // --- Caller-supplied isolated prompt via the handoff tool (issue #96) ---

  it('isolated + allowCallerPrompt: a matching handoffInput OVERRIDES the authored promptTemplate', async () => {
    const node = makeNode(
      { subflowId: 'inner-flow', inputMode: 'isolated', allowCallerPrompt: true, promptTemplate: 'default task' },
      'edge-next',
    );
    const state = makeState({ handoffInput: { targetNodeId: 'sub-node', prompt: 'caller instruction' } });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    expect(call.prompt).toBe('caller instruction');
    expect(call.messages).toBeUndefined();
    // Single-shot: consumed on read so it can't leak to a later node/turn.
    expect(state.handoffInput).toBeUndefined();
  });

  it('isolated + allowCallerPrompt but NO handoffInput: falls back to the authored promptTemplate', async () => {
    const node = makeNode(
      { subflowId: 'inner-flow', inputMode: 'isolated', allowCallerPrompt: true, promptTemplate: 'default task' },
      'edge-next',
    );
    const state = makeState();

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    expect(call.prompt).toBe('default task');
  });

  it('isolated with allowCallerPrompt=false: ignores a handoffInput (uses promptTemplate) but still consumes it', async () => {
    // #138: the canonical default is now ON, so opting OUT requires an explicit
    // `false`. This pins that opt-out path (a matching handoffInput is consumed
    // but not honored).
    const node = makeNode(
      { subflowId: 'inner-flow', inputMode: 'isolated', allowCallerPrompt: false, promptTemplate: 'default task' },
      'edge-next',
    );
    const state = makeState({ handoffInput: { targetNodeId: 'sub-node', prompt: 'caller instruction' } });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    expect(call.prompt).toBe('default task');
    // Even when not honored, a handoffInput addressed to THIS node is cleared.
    expect(state.handoffInput).toBeUndefined();
  });

  it('isolated with ABSENT allowCallerPrompt now defaults to ON (#138): a matching handoffInput OVERRIDES', async () => {
    // #138: absent must behave the same as the modal has always displayed (ON).
    // A legacy isolated node with no stored allowCallerPrompt now accepts the
    // caller's prompt over its authored promptTemplate.
    const node = makeNode(
      { subflowId: 'inner-flow', inputMode: 'isolated', promptTemplate: 'default task' },
      'edge-next',
    );
    const state = makeState({ handoffInput: { targetNodeId: 'sub-node', prompt: 'caller instruction' } });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    expect(call.prompt).toBe('caller instruction');
    expect(state.handoffInput).toBeUndefined();
  });

  it('isolated + allowCallerPrompt: a handoffInput for a DIFFERENT node is ignored and left intact', async () => {
    const node = makeNode(
      { subflowId: 'inner-flow', inputMode: 'isolated', allowCallerPrompt: true, promptTemplate: 'default task' },
      'edge-next',
    );
    const stale = { targetNodeId: 'some-other-node', prompt: 'not for me' };
    const state = makeState({ handoffInput: stale });

    await node.run(state);

    const call = runFlowMock.mock.calls[0][0];
    expect(call.prompt).toBe('default task');
    // Not addressed to this node, so it stays for its real target.
    expect(state.handoffInput).toBe(stale);
  });

  it('reuses a caller-addressed keyed child as a real follow-up turn', async () => {
    const sessionIdentity = 'run-1::sub-node::writer-a';
    const node = makeNode({
      subflowId: 'inner-flow',
      inputMode: 'isolated',
      sessionScope: 'per-key',
      saveConversation: true,
    }, 'edge-next');
    const state = makeState({
      logicalRunId: 'run-1',
      handoffInput: {
        targetNodeId: 'sub-node',
        prompt: 'Apply the review notes',
        tasks: ['Apply the review notes'],
        sessionKeys: ['writer-a'],
      },
      subflowSessions: {
        [sessionIdentity]: {
          version: 1,
          conversationId: 'saved-child-conversation',
          nodeId: 'sub-node',
          sessionKey: 'writer-a',
          visits: 1,
          lastUsedAt: 1,
          status: 'idle',
        },
      },
    });
    FlowExecutor.conversationStates.set('parent-conv', state);
    FlowExecutor.conversationStates.set(
      'saved-child-conversation',
      makeState({ conversationId: 'saved-child-conversation', flowId: 'inner-flow' }),
    );

    try {
      await node.run(state);
    } finally {
      FlowExecutor.conversationStates.delete('parent-conv');
      FlowExecutor.conversationStates.delete('saved-child-conversation');
    }

    expect(runFlowMock.mock.calls[0][0]).toMatchObject({
      conversationId: 'saved-child-conversation',
      prompt: 'Apply the review notes',
      resumeAsNewTurn: true,
      source: 'subflow',
    });
    expect(state.subflowSessions?.[sessionIdentity]).toMatchObject({
      visits: 2,
      status: 'idle',
    });
  });

  it("an explicit inputMode wins over a leftover promptTemplate (history is used, prompt ignored)", async () => {
    // A flow switched from Isolated back to Full conversation keeps its old
    // promptTemplate in properties, but the explicit mode must win.
    const node = makeNode({ subflowId: 'inner-flow', inputMode: 'full-history', promptTemplate: 'stale' }, 'edge-next');
    await node.run(makeState());

    const call = runFlowMock.mock.calls[0][0];
    expect(call.prompt).toBeUndefined();
    expect(call.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'hello world' }),
    ]);
  });

  it('propagates parent runDepth (depth = runDepth + 1)', async () => {
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    await node.run(makeState({ runDepth: 3 }));

    expect(runFlowMock).toHaveBeenCalledWith(expect.objectContaining({ depth: 4 }));
  });

  // --- Wave lineage: inherit the parent's plannedExecutionId (issue #220) ---

  it('propagates the parent run plannedExecutionId to the child run so it joins the same wave (#220)', async () => {
    // Without this the persisted sub-flow conversation carried no
    // plannedExecutionId and fell into the "Ad-hoc" wave bucket.
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    await node.run(makeState({ plannedExecutionId: 'exec-42' }));

    expect(runFlowMock.mock.calls[0][0].plannedExecutionId).toBe('exec-42');
  });

  it('omits plannedExecutionId when the parent run has none (an ad-hoc parent stays ad-hoc) (#220)', async () => {
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    await node.run(makeState()); // no plannedExecutionId on the parent

    expect(runFlowMock.mock.calls[0][0].plannedExecutionId).toBeUndefined();
  });

  // --- Debugging: persist the subflow's own conversation (issue #125) ---

  it('persists the child run as its own conversation when saveConversation is true (issue #125)', async () => {
    const node = makeNode({ subflowId: 'inner-flow', saveConversation: true }, 'edge-next');
    await node.run(makeState());

    // The single-child path routes persistence through the sanctioned runFlow
    // mode (never a persistConversationState bypass).
    expect(runFlowMock.mock.calls[0][0]).toMatchObject({ flowId: 'inner-flow', mode: 'conversation' });
  });

  it('runs the child ephemerally when saveConversation is false (issue #125)', async () => {
    const node = makeNode({ subflowId: 'inner-flow', saveConversation: false }, 'edge-next');
    await node.run(makeState());

    expect(runFlowMock.mock.calls[0][0].mode).toBe('ephemeral');
  });

  it('persists the child run when saveConversation is ABSENT (canonical default ON, issue #138)', async () => {
    // Regression for #138: the modal showed this toggle ON for legacy nodes with
    // no stored value, but the backend used to treat absent as ephemeral — so
    // the UI lied. Absent now persists (mode:'conversation'), matching the
    // display, and only an explicit `false` opts out (covered above).
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    await node.run(makeState());

    expect(runFlowMock.mock.calls[0][0].mode).toBe('conversation');
  });

  it('returns to its Process caller when a one-way Subflow has no successor', async () => {
    const node = makeNode({ subflowId: 'inner-flow' }); // no explicit successor edge
    const state = makeState({
      pendingSubflowReturn: {
        subflowNodeId: 'sub-node',
        callerNodeId: 'calling-process',
      },
    });

    const { action } = await node.run(state);

    expect(action).toBe(IMPLICIT_SUBFLOW_RETURN_ACTION);
  });

  it('prefers an explicit onward successor over an inferred caller return', async () => {
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    const state = makeState({
      pendingSubflowReturn: {
        subflowNodeId: 'sub-node',
        callerNodeId: 'calling-process',
      },
    });

    const { action } = await node.run(state);

    expect(action).toBe('edge-next');
  });

  it('ends the flow when there is no successor and no inferred Process caller', async () => {
    const node = makeNode({ subflowId: 'inner-flow' }); // no successor edge
    const { action } = await node.run(makeState());
    expect(action).toBe(FINAL_RESPONSE_ACTION);
  });

  it('does not use a caller marker addressed to a different Subflow node', async () => {
    const node = makeNode({ subflowId: 'inner-flow' });
    const state = makeState({
      pendingSubflowReturn: {
        subflowNodeId: 'another-subflow',
        callerNodeId: 'calling-process',
      },
    });

    const { action } = await node.run(state);

    expect(action).toBe(FINAL_RESPONSE_ACTION);
  });

  it('surfaces a failed subflow as ERROR_ACTION', async () => {
    const node = makeNode({ subflowId: 'error-flow' }, 'edge-next');
    const state = makeState();

    const { action } = await node.run(state);

    expect(action).toBe(ERROR_ACTION);
    expect(state.lastResponse).toMatchObject({ success: false });
  });

  it('fails without calling runFlow when no subflowId is configured', async () => {
    const node = makeNode({}, 'edge-next'); // no subflowId
    const { action } = await node.run(makeState());

    expect(runFlowMock).not.toHaveBeenCalled();
    expect(action).toBe(ERROR_ACTION);
  });
});

describe('subflow event folding into the parent conversation (Phase 3)', () => {
  it('forwards child events onto the parent emit at depth+1, translating run boundaries', async () => {
    // Simulate a child run that emits its lifecycle through the emit it was given.
    runFlowMock.mockImplementationOnce(async (input: any) => {
      input.emit?.({ type: 'run:start', flowId: input.flowId });
      input.emit?.({ type: 'message', message: { role: 'assistant', content: 'child step', id: 'child-1', timestamp: 2 } });
      input.emit?.({ type: 'run:done', status: 'completed' });
      return {
        status: 'completed', conversationId: 'sub', outputText: 'child final',
        messages: [], finalAction: 'FINAL_RESPONSE', sharedState: {},
      };
    });

    const parentEvents: any[] = [];
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    const state = makeState({ emit: (e: any) => parentEvents.push(e) } as Partial<SharedState>);

    await node.run(state);

    expect(parentEvents.map(e => e.type)).toEqual(['subflow:start', 'message', 'subflow:done']);
    // The child's raw run boundaries never reach the parent channel (a raw
    // run:done would terminate the parent's SSE streams mid-run).
    const [start, message, done] = parentEvents;
    expect(start).toMatchObject({ subflowId: 'inner-flow', subflowName: 'flow-inner-flow', depth: 1, node: { nodeId: 'sub-node' } });
    // depth is stamped on the event AND on the message payload (nested display
    // and the log projection both key off it).
    expect(message).toMatchObject({ depth: 1, message: { id: 'child-1', depth: 1 } });
    expect(done).toMatchObject({ subflowId: 'inner-flow', status: 'completed', depth: 1 });
  });

  it('wrappers compose: an already-nested child event is forwarded one level deeper', async () => {
    runFlowMock.mockImplementationOnce(async (input: any) => {
      // A grandchild's event arriving at the child wrapper already carries depth 1.
      input.emit?.({ type: 'message', depth: 1, message: { role: 'assistant', content: 'grandchild', id: 'gc-1', timestamp: 3, depth: 1 } });
      return {
        status: 'completed', conversationId: 'sub', outputText: 'x',
        messages: [], finalAction: 'FINAL_RESPONSE', sharedState: {},
      };
    });

    const parentEvents: any[] = [];
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    await node.run(makeState({ emit: (e: any) => parentEvents.push(e) } as Partial<SharedState>));

    expect(parentEvents[0]).toMatchObject({ type: 'message', depth: 2, message: { id: 'gc-1', depth: 2 } });
  });

  it("outputMode 'final-only' runs the child without an emit (no steps forwarded)", async () => {
    const parentEvents: any[] = [];
    const node = makeNode({ subflowId: 'inner-flow', outputMode: 'final-only' }, 'edge-next');
    const state = makeState({ emit: (e: any) => parentEvents.push(e) } as Partial<SharedState>);

    await node.run(state);

    expect(runFlowMock.mock.calls[0][0].emit).toBeUndefined();
    expect(parentEvents).toEqual([]);
    // The folded final output still lands in the parent transcript (framed as a
    // returned sub-agent result, #218 — the raw text is retained verbatim).
    const folded = state.messages[state.messages.length - 1];
    expect(folded.role).toBe('assistant');
    expect(folded.content).toContain('echo:history');
  });

  it('runs the child without an emit when the parent has none (headless runs unchanged)', async () => {
    const node = makeNode({ subflowId: 'inner-flow' }, 'edge-next');
    await node.run(makeState()); // no state.emit
    expect(runFlowMock.mock.calls[0][0].emit).toBeUndefined();
  });
});
