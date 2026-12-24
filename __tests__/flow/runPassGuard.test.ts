/**
 * #1701 plan PR 2: run limits land calmly.
 *
 * A hidden cap of 150 loop passes used to count every tool round and end long
 * tool work with an error. A run now lands only in a real circle: a whole round
 * came back word for word with no tool work in it. It lands like the step
 * limit: a closing summary and status `capped`. A step has no round limit
 * unless its author set one, so long tool work runs until the model is done.
 *
 * FlowExecutor is stubbed: the start step hands off to the worker; the worker
 * either asks for a tool every turn (long work) or hands off to the reviewer,
 * which hands straight back (ping-pong without tools). On a forced summary
 * turn either step writes plain text.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';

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
          const handedOver = call++;
          sharedState.messages.push(
            { role: 'assistant', content: 'Please look again.', id: `h-${handedOver}`, timestamp: handedOver, processNodeId: nodeId,
              tool_calls: [{ id: `handoff_${handedOver}`, type: 'function', function: { name: 'handoff_to_other', arguments: '{}' } }] },
            { role: 'tool', tool_call_id: `handoff_${handedOver}`, content: '{"status":"Handoff processed"}', id: `r-${handedOver}`, timestamp: handedOver },
          );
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
    expect(passes).toBeLessThanOrEqual(8);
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
  let nextId = 0;
  const reply = (content: string, call?: { name: string; arguments?: string }): FlujoChatMessage[] => {
    const id = nextId++;
    return [
      { role: 'assistant', content, id: `m-${id}`, timestamp: id, ...(call ? {
        tool_calls: [{ id: `c-${id}`, type: 'function', function: { name: call.name, arguments: call.arguments ?? '{}' } }],
      } : {}) } as FlujoChatMessage,
      ...(call ? [{ role: 'tool', tool_call_id: `c-${id}`, content: 'ok', id: `t-${id}`, timestamp: id } as FlujoChatMessage] : []),
    ];
  };
  const toReviewer = { name: 'handoff_to_reviewer' };
  const toWriter = { name: 'handoff_to_writer' };

  /** Writer and reviewer take turns; returns how the guard decided at each turn. */
  function takeTurns(rounds: number, turn: (state: SharedState, round: number, node: 'writer' | 'reviewer') => FlujoChatMessage[]) {
    const state = { currentNodeId: 'writer', messages: [], lastResponse: '' } as unknown as SharedState;
    const guard = createRunPassGuard(() => state);
    const decisions: string[] = [];
    for (let round = 0; round < rounds; round++) {
      for (const node of ['writer', 'reviewer'] as const) {
        state.currentNodeId = node;
        guard.recordAction(`to-${node}`);
        decisions.push(guard.next());
        if (decisions.at(-1) !== 'continue') return { decisions, guard, state };
        state.messages.push(...turn(state, round, node));
      }
    }
    return { decisions, guard, state };
  }

  it('goes on while the drafts change, also when the reviewer always says the same', () => {
    const { decisions } = takeTurns(300, (_state, round, node) => node === 'writer'
      ? reply(`draft ${round}`, toReviewer) : reply('Not good enough yet.', toWriter));
    expect(decisions.every((decision) => decision === 'continue')).toBe(true);
  });

  it('lands when a whole round comes back word for word under new ids', () => {
    const { decisions } = takeTurns(300, (_state, _round, node) => node === 'writer'
      ? reply('the same draft', toReviewer) : reply('Not good enough yet.', toWriter));
    expect(decisions.at(-1)).toBe('land');
    expect(decisions.length).toBeLessThanOrEqual(8);
  });

  it('counts any tool work as progress, also when a runtime ran the tool in its own loop', () => {
    const { decisions, guard } = takeTurns(300, (_state, _round, node) => node === 'writer'
      ? [...reply('', { name: 'check_status' }), ...reply('still waiting', toReviewer)] : reply('Check again.', toWriter));
    expect(decisions.every((decision) => decision === 'continue')).toBe(true);
    expect(guard.pauseMs()).toBe(0);
  });

  it('slows a very long exchange without tool work instead of ending it', () => {
    const turn = (_state: SharedState, round: number, node: string) => reply(`${node} says ${round}`, node === 'writer' ? toReviewer : toWriter);
    expect(takeTurns(30, turn).guard.pauseMs()).toBe(0);
    expect(takeTurns(31, turn).guard.pauseMs()).toBe(2_000);
    expect(takeTurns(300, turn).guard.pauseMs()).toBe(60_000);
  });

  it('gives a landing a few passes for its summary, then stops', () => {
    const { decisions, guard, state } = takeTurns(300, (_state, _round, node) => reply('same', node === 'writer' ? toReviewer : toWriter));
    expect(decisions.at(-1)).toBe('land');
    const landing = [1, 2, 3, 4].map((pass) => { state.messages.push(...reply(`other words ${pass}`, toWriter)); return guard.next(); });
    expect(landing).toEqual(['continue', 'continue', 'continue', 'stop']);
  });

  it('knows when a runtime ran out of its own rounds', () => {
    expect(isRuntimeTurnLimit({ success: false, error: { message: 'Claude subscription run failed: SDK reported an error result (error_max_turns)' } })).toBe(true);
    expect(isRuntimeTurnLimit('Claude invocation incomplete: max_turns')).toBe(true);
    expect(isRuntimeTurnLimit({ success: false, error: 'rate limited' })).toBe(false);
  });
});
