/**
 * #1701 plan PR 2: run limits land calmly.
 *
 * A hidden cap of 150 loop passes used to count every tool round and end long
 * tool work with an error. The run limit now counts only passes without tool
 * work, grows with the flow, and lands like the step limit: a closing summary
 * and status `capped`. A step has no round limit unless its author set one, so
 * long tool work runs until the model is done.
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
        const g = globalThis as any;
        if (g.__stepLimit !== undefined) sharedState.turnBudgets = { [nodeId]: g.__stepLimit };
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
        if (g.__roundsUntilDone !== undefined && g.__roundsDone++ >= g.__roundsUntilDone) {
          sharedState.messages.push({ role: 'assistant', content: 'DONE', id: `d-${call++}`, timestamp: 1, processNodeId: nodeId });
          sharedState.lastResponse = 'DONE';
          return { sharedState, action: 'FINAL_RESPONSE' };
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
import { createRunPassGuard, isRuntimeTurnLimit, RUN_LIMIT_SUMMARY_INSTRUCTION } from '@/backend/execution/flow/runPassGuard';

function setMode(next: 'tools' | 'pingpong' | 'runtimeLimit', options: { stepLimit?: number; roundsUntilDone?: number } = {}) {
  const g = globalThis as any;
  g.__runPassMode = next;
  g.__stepLimit = options.stepLimit;
  g.__roundsUntilDone = options.roundsUntilDone;
  g.__roundsDone = 0;
}

beforeEach(() => {
  (FlowExecutor.conversationStates as Map<string, SharedState>).clear();
  (FlowExecutor.executeStep as jest.Mock).mockClear();
  processToolCallsMock.mockClear();
});

describe('run limits land calmly (#1701)', () => {
  it('long tool work without a limit of its own runs until the model is done', async () => {
    setMode('tools', { roundsUntilDone: 1_000 });
    const result = await runFlow({ flowId: flowGraph.id, prompt: 'do the long job', mode: 'ephemeral', source: 'chat' });
    expect({ status: result.status, reason: result.sharedState.cappedReason, rounds: processToolCallsMock.mock.calls.length })
      .toEqual({ status: 'completed', reason: undefined, rounds: 1_000 });
    expect(result.outputText).toBe('DONE');
  }, 120_000);

  it('a step with a limit its author set lands there with a summary', async () => {
    setMode('tools', { stepLimit: 40 });
    const result = await runFlow({ flowId: flowGraph.id, prompt: 'do the long job', mode: 'ephemeral', source: 'schedule' });
    expect(result.status).toBe('capped');
    expect(result.sharedState.cappedReason).toBe('maxTurns');
    expect(result.outputText).toBe(SUMMARY);
    expect(processToolCallsMock.mock.calls.length).toBe(39);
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
    expect(passes).toBeLessThanOrEqual(6);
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
  it('continues through any number of distinct pass states', () => {
    const state = { currentNodeId: 'worker', messages: [], lastResponse: 'pass 0' } as unknown as SharedState;
    const guard = createRunPassGuard(() => state);
    for (let pass = 0; pass < 400; pass++) {
      state.lastResponse = `pass ${pass}`;
      expect(guard.next()).toBe('continue');
    }
  });

  it('distinguishes a graph action from an unchanged starting state', () => {
    const state = { currentNodeId: 'worker', messages: [], lastResponse: 'same' } as unknown as SharedState;
    const guard = createRunPassGuard(() => state);
    expect(guard.next()).toBe('continue');
    guard.recordAction('start->worker');
    expect(guard.next()).toBe('continue');
    expect(guard.next()).toBe('land');
  });

  it('tool progress makes an otherwise identical pass new work', () => {
    const state = { currentNodeId: 'worker', messages: [], lastResponse: 'working' } as unknown as SharedState;
    const guard = createRunPassGuard(() => state);
    for (let pass = 0; pass < 400; pass++) {
      expect(guard.next()).toBe('continue');
      guard.progressed();
    }
  });

  it('lands on a repeated pass state, then stops only if the landing also repeats', () => {
    const state = { currentNodeId: 'worker', messages: [], lastResponse: 'same' } as unknown as SharedState;
    const guard = createRunPassGuard(() => state);
    expect(guard.next()).toBe('continue');
    expect(guard.next()).toBe('land');
    state.messages.push({ role: 'user', content: 'summarize', id: 'notice', timestamp: 1 } as any);
    expect(guard.next()).toBe('continue');
    expect(guard.next()).toBe('stop');
  });

  it('stops a landing when the same answer repeats under a new message id', () => {
    const state = { currentNodeId: 'worker', messages: [], lastResponse: 'same' } as unknown as SharedState;
    const guard = createRunPassGuard(() => state);
    expect(guard.next()).toBe('continue');
    expect(guard.next()).toBe('land');
    state.messages.push({ role: 'assistant', content: 'same summary', id: 'summary-1', timestamp: 1 } as any);
    expect(guard.next()).toBe('continue');
    state.messages.push({ role: 'assistant', content: 'same summary', id: 'summary-2', timestamp: 2 } as any);
    expect(guard.next()).toBe('stop');
  });

  it('knows when a runtime ran out of its own rounds', () => {
    expect(isRuntimeTurnLimit({ success: false, error: { message: 'Claude subscription run failed: SDK reported an error result (error_max_turns)' } })).toBe(true);
    expect(isRuntimeTurnLimit('Claude invocation incomplete: max_turns')).toBe(true);
    expect(isRuntimeTurnLimit({ success: false, error: 'rate limited' })).toBe(false);
  });
});
