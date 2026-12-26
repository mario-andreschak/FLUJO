/**
 * Unattended drive-forward (issue #218).
 *
 * When a Process node ends its turn on plain text (no tool call / handoff) it
 * returns FINAL_RESPONSE_ACTION, which normally completes the run. In an
 * UNATTENDED run that silent completion is the bug: a model that "narrates and
 * stops" instead of handing off dead-ends the flow halfway (labels not moved,
 * no commit) while the run reports success. In unattended mode the engine must
 * instead drive the conversation forward along the node's single non-returning
 * successor.
 *
 * The engine (FlowExecutor) is stubbed with a tiny start->process state machine
 * so there is no model/network call; flowService.getFlow returns the graph the
 * drive-forward logic inspects.
 */
import { translate } from '@/frontend/i18n/messages';
import { problemReportLine } from '@/frontend/utils/ticketText';
import type { SharedState } from '@/backend/execution/flow/types';

const START = 'start-node';
const PROCESS = 'process-node';
const FOLLOWUP = 'followup-node';
const FINISH = 'finish-node';
const FLOW_ID = 'flow-unattended';

jest.mock('@/backend/execution/flow/FlowExecutor', () => {
  const S = 'start-node';
  const P = 'process-node';
  const EDGE = `${S}->${P}`;
  const FINAL = 'FINAL_RESPONSE';
  const conversationStates = new Map();
  return {
    FlowExecutor: {
      conversationStates,
      clearFlowCache: jest.fn(),
      // start -> process (handoff); every other node ends its turn on plain
      // text (FINAL) — exactly the stall the drive-forward must rescue.
      executeStep: jest.fn(async (sharedState: any) => {
        const nodeId = sharedState.currentNodeId ?? S;
        sharedState.currentNodeId = nodeId;
        if (nodeId === S) {
          return { sharedState, action: EDGE };
        }
        sharedState.lastResponse = `plain text from ${nodeId}`;
        sharedState.messages.push({
          role: 'assistant',
          content: `plain text from ${nodeId}`,
          id: `a-${nodeId}-${sharedState.messages.length}`,
          timestamp: 1,
          processNodeId: nodeId,
        });
        return { sharedState, action: FINAL };
      }),
      resolveHandoff: jest.fn(async (sharedState: any, action: string) => {
        if (sharedState.currentNodeId === S && action === EDGE) {
          return { isSuccessorEdge: true, targetNodeId: P };
        }
        return { isSuccessorEdge: false, targetNodeId: null };
      }),
      peekNextNodeId: jest.fn(async (sharedState: any) => sharedState.currentNodeId ?? S),
    },
  };
});

jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async () => undefined),
  saveItem: jest.fn(async () => {}),
  assertSafeCollectionId: (id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error(`Unsafe collection item id: ${JSON.stringify(id)}`);
    }
  },
}));

// The graph the drive-forward inspects. Process node -> a single forward
// (standard, non-bidirectional) edge to a follow-up subflow, which then leads
// to a finish node. An explicit bidirectional worker and a one-way TERMINAL
// worker are both call/return sub-agents and must NOT count as forward
// successors.
const flowGraph = {
  id: FLOW_ID,
  name: 'UnattendedFlow',
  // Legacy persisted value: issue #339 requires runtime to ignore it.
  unattended: true,
  nodes: [
    { id: START, type: 'start' },
    { id: PROCESS, type: 'process' },
    { id: FOLLOWUP, type: 'subflow' },
    { id: FINISH, type: 'finish' },
    { id: 'runner', type: 'subflow' },
    { id: 'implicit-runner', type: 'subflow' },
    { id: 'mcp-server', type: 'mcp' },
  ],
  edges: [
    { source: START, target: PROCESS, type: 'custom', data: { edgeType: 'standard' } },
    // bidirectional back-edge — returns to caller, NOT a forward continuation
    { source: PROCESS, target: 'runner', type: 'custom', data: { edgeType: 'standard', bidirectional: true } },
    // one-way but terminal — also returns implicitly to its Process caller
    { source: PROCESS, target: 'implicit-runner', type: 'custom', data: { edgeType: 'standard' } },
    // an MCP edge — never a control successor
    { source: PROCESS, target: 'mcp-server', type: 'mcpEdge', data: { edgeType: 'mcp' } },
    // the ONE genuine forward successor
    { source: PROCESS, target: FOLLOWUP, type: 'custom', data: { edgeType: 'standard' } },
    { source: FOLLOWUP, target: FINISH, type: 'custom', data: { edgeType: 'standard' } },
  ],
};

const getFlowMock = jest.fn(async () => flowGraph);

jest.mock('@/backend/services/flow/index', () => ({
  flowService: {
    loadFlows: jest.fn(async () => [flowGraph]),
    getFlow: (...args: unknown[]) => getFlowMock(...(args as [])),
  },
}));

jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: jest.fn(async () => ({ issues: [], errorCount: 0, warningCount: 0, isRunnable: true })),
}));

import { runFlow } from '@/backend/execution/flow/runFlow';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withHarnessExecution, type HarnessExecutionScope } from '@/backend/services/harness/executionScope';
import { unattendedDriveForward } from '@/backend/execution/flow/unattendedDriveForward';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;

beforeEach(() => {
  conversationStates.clear();
  (FlowExecutor.executeStep as jest.Mock).mockClear();
  getFlowMock.mockClear();
  getFlowMock.mockResolvedValue(flowGraph);
});

describe('unattended drive-forward (#218/#339)', () => {
  it.each(['chat', 'api', 'schedule', 'subflow'] as const)('preserves %s routing inside isolated Harness replay', async source => {
    const result = await withHarnessExecution({ signal: new AbortController().signal } as HarnessExecutionScope, () => runFlow({
      flowId: FLOW_ID, prompt: 'A candidate omitted its handoff', source, mode: 'ephemeral',
    }));
    const interactive = source === 'chat' || source === 'api';
    expect(result.status).toBe('completed');
    expect(result.sharedState.currentNodeId).toBe(interactive ? PROCESS : FOLLOWUP);
    expect(FlowExecutor.executeStep).toHaveBeenCalledTimes(interactive ? 2 : 3);
  });

  it.each(['schedule', 'trigger', 'subflow', 'mcp', 'internal'] as const)(
    '%s origin auto-advances a stalled process node to its single forward successor',
    async (source) => {
    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'do the work',
      mode: 'ephemeral',
      source,
    });

    // The run did not silently stop at the stalled process node: it was driven
    // forward to the node's single forward successor (the follow-up), where
    // normal execution takes over.
    expect(result.status).toBe('completed');
    expect(result.sharedState.currentNodeId).toBe(FOLLOWUP);
    expect(result.sharedState.currentNodeId).not.toBe(PROCESS);

    // executeStep ran three times — start, process, then the follow-up node the
    // stall was driven into (a non-unattended run stops after two: start,
    // process). Node identity can't be read off the call args because every
    // call shares the one mutated sharedState reference, so assert the count.
    expect((FlowExecutor.executeStep as jest.Mock).mock.calls.length).toBe(3);
    },
  );

  it.each(['chat', 'api'] as const)(
    'does NOT drive forward for attended %s runs',
    async (source) => {
    // Even though the legacy flow JSON says unattended:true, the interactive
    // invocation context wins and plain text completes at the process node.
    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'hello',
      mode: 'ephemeral',
      source,
    });

    expect(result.status).toBe('completed');
    expect(result.sharedState.unattended).toBe(false);
    expect(result.sharedState.currentNodeId).toBe(PROCESS);
    // Stopped at the process node: only start + process ran, no drive-forward.
    expect((FlowExecutor.executeStep as jest.Mock).mock.calls.length).toBe(2);
    },
  );

  it('ignores legacy unattended:false for a scheduled run', async () => {
    getFlowMock.mockResolvedValue({ ...flowGraph, unattended: false } as any);

    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'scheduled and derived unattended',
      mode: 'ephemeral',
      source: 'schedule',
    });

    expect(result.status).toBe('completed');
    expect(result.sharedState.unattended).toBe(true);
    expect(result.sharedState.currentNodeId).toBe(FOLLOWUP);
  });

  it.each([
    ['schedule', 'chat', false],
    ['chat', 'schedule', true],
  ] as const)(
    'a %s conversation continued by a %s run keeps its origin and takes attendance from the new run',
    async (origin, source, unattended) => {
      const conversationId = `continued-${origin}-by-${source}`;
      conversationStates.set(conversationId, {
        trackingInfo: { executionId: `${origin}-run`, startTime: 1, nodeExecutionTracker: [] },
        messages: [],
        flowId: FLOW_ID,
        conversationId,
        title: 'Continued conversation',
        currentNodeId: PROCESS,
        status: 'completed',
        source: origin,
        unattended: !unattended,
        createdAt: 1,
        updatedAt: 1,
      } as SharedState);

      const result = await runFlow({ flowId: FLOW_ID, conversationId, prompt: 'carry on', mode: 'conversation', source });

      expect(result.status).toBe('completed');
      expect(result.sharedState.source).toBe(origin);
      expect(result.sharedState.unattended).toBe(unattended);
      expect(result.sharedState.currentNodeId).toBe(unattended ? FOLLOWUP : PROCESS);
    },
  );

  it('keeps asking for a route beyond the old one-reminder ceiling when the answer changes', async () => {
    jest.useFakeTimers();
    try {
      const alternate = 'alternate-node';
      getFlowMock.mockResolvedValue({
        ...flowGraph,
        nodes: [...flowGraph.nodes, { id: alternate, type: 'process' }],
        edges: [...flowGraph.edges, { source: PROCESS, target: alternate, type: 'custom', data: { edgeType: 'standard' } }],
      } as any);
      const state = {
        unattended: true, flowId: FLOW_ID, conversationId: 'multi-route', currentNodeId: PROCESS,
        messages: [], lastResponse: 'I need another pass.',
      } as unknown as SharedState;
      const progress = new Map();

      expect(await unattendedDriveForward(state, jest.fn(), progress)).toBe('nudged');
      state.lastResponse = 'I checked another possibility.';
      const second = unattendedDriveForward(state, jest.fn(), progress);
      await jest.advanceTimersByTimeAsync(2_000);

      expect(await second).toBe('nudged');
      expect(state.stalled).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('ends a real circle when a step repeats the same answer without choosing a route', async () => {
    const alternate = 'alternate-node';
    const longLabel = `Worker ${'with a long name '.repeat(10)}`;
    getFlowMock.mockResolvedValue({
      ...flowGraph,
      nodes: [...flowGraph.nodes.map(node => node.id === PROCESS ? { ...node, data: { label: longLabel } } : node), { id: alternate, type: 'process' }],
      edges: [...flowGraph.edges, { source: PROCESS, target: alternate, type: 'custom', data: { edgeType: 'standard' } }],
    } as any);
    const state = {
      unattended: true, flowId: FLOW_ID, conversationId: 'route-circle', currentNodeId: PROCESS,
      messages: [], lastResponse: 'I am done.',
    } as unknown as SharedState;
    const progress = new Map();

    expect(await unattendedDriveForward(state, jest.fn(), progress)).toBe('nudged');
    expect(await unattendedDriveForward(state, jest.fn(), progress)).toBe('complete');
    expect(state.stalled).toEqual({ nodeId: PROCESS });
    expect(JSON.stringify(state.problemReports)).toContain('same answer');
    expect(state.problemReports?.[0].systemDetail).toEqual({ kind: 'step_circle', step: longLabel.trim() });
  });

  it('leaves the name out of the report when the step in the circle has none', async () => {
    getFlowMock.mockResolvedValue({
      ...flowGraph,
      nodes: [...flowGraph.nodes.map(node => node.id === PROCESS ? { ...node, data: { label: ' ' } } : node), { id: 'alternate-node', type: 'process' }],
      edges: [...flowGraph.edges, { source: PROCESS, target: 'alternate-node', type: 'custom', data: { edgeType: 'standard' } }],
    } as any);
    const state = {
      unattended: true, flowId: FLOW_ID, conversationId: 'unnamed-circle', currentNodeId: PROCESS,
      messages: [], lastResponse: 'I am done.',
    } as unknown as SharedState;
    const progress = new Map();
    await unattendedDriveForward(state, jest.fn(), progress);
    await unattendedDriveForward(state, jest.fn(), progress);
    const [report] = state.problemReports!;
    expect(report.systemDetail).toEqual({ kind: 'step_circle' });
    expect(problemReportLine(report, (key, values) => translate('en', key, values))).toBe(`Other · it could not go on: ${report.detail}`);
  });

  it('does not auto-advance into a terminal one-way Subflow sub-agent', async () => {
    getFlowMock.mockResolvedValue({
      ...flowGraph,
      edges: flowGraph.edges.filter(edge =>
        edge.target !== FOLLOWUP &&
        edge.target !== 'runner' &&
        edge.target !== 'mcp-server'
      ),
    } as any);

    const result = await runFlow({
      flowId: FLOW_ID,
      prompt: 'scheduled worker delegation',
      mode: 'ephemeral',
      source: 'schedule',
    });

    // Like an explicit bidirectional sub-agent, the terminal worker must be
    // selected deliberately via its handoff tool; plain text does not enter it.
    expect(result.status).toBe('completed');
    expect(result.sharedState.currentNodeId).toBe(PROCESS);
    expect((FlowExecutor.executeStep as jest.Mock).mock.calls.length).toBe(2);
  });
});
