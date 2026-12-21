/**
 * #1701 plan PR 2: run limits land calmly.
 *
 * A hidden cap of 150 loop passes used to count every tool round and end long
 * tool work with an error before the 255-round step budget could land it. The
 * run limit now counts only passes without tool work, grows with the flow, and
 * lands like the step limit: a closing summary and status `capped`.
 *
 * FlowExecutor is stubbed: the start step hands off to the worker; the worker
 * either asks for a tool every turn (long work) or hands off to the reviewer,
 * which hands straight back (ping-pong without tools). On a forced summary
 * turn either step writes plain text.
 */
import type { SharedState } from '@/backend/execution/flow/types';

const SUMMARY = 'SUMMARY: done so far, still open, next steps.';

const processToolCallsMock = jest.fn(async (args: { toolCalls: Array<{ id: string }> }) => ({
  success: true,
  value: {
    toolCallMessages: args.toolCalls.map((call) => ({ role: 'tool', tool_call_id: call.id, content: 'ok', id: `t-${call.id}`, timestamp: 1 })),
    processedToolCalls: [],
  },
}));

jest.mock('@/backend/execution/flow/handlers/ModelHandler', () => ({
  ModelHandler: { processToolCalls: (args: never) => processToolCallsMock(args) },
}));

jest.mock('@/backend/execution/flow/FlowExecutor', () => {
  const conversationStates = new Map();
  let call = 0;
  return {
    FlowExecutor: {
      conversationStates,
      clearFlowCache: jest.fn(),
      executeStep: jest.fn(async (sharedState: any) => {
        const nodeId = sharedState.currentNodeId ?? 'start';
        sharedState.currentNodeId = nodeId;
        if (nodeId === 'start') return { sharedState, action: 'start->worker' };
        if (sharedState.forceSummaryTurn) {
          sharedState.messages.push({ role: 'assistant', content: 'SUMMARY: done so far, still open, next steps.', id: `s-${call++}`, timestamp: 1, processNodeId: nodeId });
          sharedState.lastResponse = 'SUMMARY: done so far, still open, next steps.';
          return { sharedState, action: 'FINAL_RESPONSE' };
        }
        if ((globalThis as any).__runPassMode === 'runtimeLimit') {
          sharedState.lastResponse = { success: false, error: 'Model execution failed: Antigravity used every round of this step (error_max_turns).' };
          sharedState.lastError = { message: sharedState.lastResponse.error, code: 'unknown_error' };
          sharedState.errorEventEmitted = true;
          return { sharedState, action: 'ERROR' };
        }
        if ((globalThis as any).__runPassMode === 'pingpong') {
          return { sharedState, action: nodeId === 'worker' ? 'worker->reviewer' : 'reviewer->worker' };
        }
        sharedState.messages.push({
          role: 'assistant', content: '', id: `a-${call}`, timestamp: 1, processNodeId: nodeId,
          tool_calls: [{ id: `call_${call++}`, type: 'function', function: { name: 'read_file', arguments: '{}' } }],
        });
        return { sharedState, action: 'TOOL_CALL' };
      }),
      resolveHandoff: jest.fn(async (sharedState: any, action: string) => {
        const [from, to] = action.split('->');
        return from === sharedState.currentNodeId ? { isSuccessorEdge: true, targetNodeId: to } : { isSuccessorEdge: false, targetNodeId: null };
      }),
      peekNextNodeId: jest.fn(async (sharedState: any) => sharedState.currentNodeId ?? 'start'),
    },
  };
});

jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async () => undefined),
  saveItem: jest.fn(async () => {}),
  assertSafeCollectionId: (id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) throw new Error(`Unsafe collection item id: ${JSON.stringify(id)}`);
  },
}));

const flowGraph = {
  id: 'flow-run-limit',
  name: 'RunLimitFlow',
  nodes: [
    { id: 'start', type: 'start', data: { properties: {} } },
    { id: 'worker', type: 'process', data: { properties: {} } },
    { id: 'reviewer', type: 'process', data: { properties: {} } },
  ],
  edges: [
    { source: 'start', target: 'worker', type: 'custom', data: { edgeType: 'standard' } },
    { source: 'worker', target: 'reviewer', type: 'custom', data: { edgeType: 'standard' } },
    { source: 'reviewer', target: 'worker', type: 'custom', data: { edgeType: 'standard' } },
  ],
};

jest.mock('@/backend/services/flow/index', () => ({
  flowService: { loadFlows: jest.fn(async () => [flowGraph]), getFlow: jest.fn(async () => flowGraph) },
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: jest.fn(async () => ({ issues: [], errorCount: 0, warningCount: 0, isRunnable: true })),
}));

import { runFlow } from '@/backend/execution/flow/runFlow';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { createRunPassGuard, isRuntimeTurnLimit, runPassLimits, RUN_LIMIT_SUMMARY_INSTRUCTION } from '@/backend/execution/flow/runPassGuard';
import { DEFAULT_AGENTIC_MAX_TURNS } from '@/shared/types/model/model';

function setMode(next: 'tools' | 'pingpong' | 'runtimeLimit') {
  (globalThis as any).__runPassMode = next;
}

beforeEach(() => {
  (FlowExecutor.conversationStates as Map<string, SharedState>).clear();
  (FlowExecutor.executeStep as jest.Mock).mockClear();
  processToolCallsMock.mockClear();
});

describe('run limits land calmly (#1701)', () => {
  it('long tool work runs past the old 150-pass cap and lands at the step round budget', async () => {
    setMode('tools');
    const result = await runFlow({ flowId: flowGraph.id, prompt: 'do the long job', mode: 'ephemeral', source: 'schedule' });
    expect(result.status).toBe('capped');
    expect(result.sharedState.cappedReason).toBe('maxTurns');
    expect(result.outputText).toBe(SUMMARY);
    expect(processToolCallsMock.mock.calls.length).toBe(DEFAULT_AGENTIC_MAX_TURNS - 1);
    expect(processToolCallsMock.mock.calls.length).toBeGreaterThan(200);
  }, 60_000);

  it('steps that pass the turn back and forth without tools stop at the run limit with a summary', async () => {
    setMode('pingpong');
    const result = await runFlow({ flowId: flowGraph.id, prompt: 'review this', mode: 'ephemeral', source: 'schedule' });
    expect(result.status).toBe('capped');
    expect(result.sharedState.cappedReason).toBe('runLimit');
    expect(result.outputText).toBe(SUMMARY);
    const notice = result.sharedState.messages.find((message) => message.flujoNotice === 'run_limit');
    expect(notice).toMatchObject({ role: 'user', injected: true, content: RUN_LIMIT_SUMMARY_INSTRUCTION });
    const passes = (FlowExecutor.executeStep as jest.Mock).mock.calls.length;
    expect(passes).toBeLessThanOrEqual(runPassLimits({ flowSnapshot: flowGraph } as unknown as SharedState).idle + 2);
  });
  it('a runtime that used every round lands with a summary and leaves no error behind', async () => {
    setMode('runtimeLimit');
    const result = await runFlow({ flowId: flowGraph.id, prompt: 'do the long job', mode: 'ephemeral', source: 'schedule' });
    expect(result.status).toBe('capped');
    expect(result.sharedState.cappedReason).toBe('maxTurns');
    expect(result.outputText).toBe(SUMMARY);
    expect(result.sharedState.lastError).toBeUndefined();
    expect(result.sharedState.errorEventEmitted).toBe(false);
  });
});

describe('run pass guard', () => {
  const state = { flowSnapshot: flowGraph } as unknown as SharedState;

  it('grows with the flow and with each step round budget', () => {
    expect(runPassLimits(state)).toEqual({ idle: 70, total: 2 * DEFAULT_AGENTIC_MAX_TURNS + 280 });
    const bigger = { flowSnapshot: { ...flowGraph, nodes: [...flowGraph.nodes, { id: 'extra', type: 'process', data: { properties: { maxTurns: 900 } } }] } } as unknown as SharedState;
    expect(runPassLimits(bigger)).toEqual({ idle: 80, total: 2 * DEFAULT_AGENTIC_MAX_TURNS + 900 + 320 });
  });

  it('never counts passes that ran tools toward the idle limit', () => {
    const guard = createRunPassGuard(() => state);
    for (let pass = 0; pass < 400; pass++) {
      expect(guard.next()).toBe('continue');
      guard.progressed();
    }
  });

  it('lands once at the idle limit, then stops if no summary arrives', () => {
    const guard = createRunPassGuard(() => state);
    const decisions = Array.from({ length: 75 }, () => guard.next());
    expect(decisions.slice(0, 70).every((decision) => decision === 'continue')).toBe(true);
    expect(decisions.slice(70)).toEqual(['land', 'continue', 'continue', 'continue', 'stop']);
  });

  it('knows when a runtime ran out of its own rounds', () => {
    expect(isRuntimeTurnLimit({ success: false, error: { message: 'Claude subscription run failed: SDK reported an error result (error_max_turns)' } })).toBe(true);
    expect(isRuntimeTurnLimit('Claude invocation incomplete: max_turns')).toBe(true);
    expect(isRuntimeTurnLimit({ success: false, error: 'rate limited' })).toBe(false);
  });
});
