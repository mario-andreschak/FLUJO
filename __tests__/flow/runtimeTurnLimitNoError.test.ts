/**
 * A runtime that drives its own tool loop (Antigravity, Claude subscription)
 * fails a step with `error_max_turns` once the step's rounds run out. The run
 * loop answers that with a closing summary and ends the run as capped, so the
 * step has not failed: the chat must not show "Model execution failed" for it.
 */
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { SharedState, ERROR_ACTION } from '@/backend/execution/flow/types';
import { antigravityRoundsUsedUp } from '@/backend/services/model/adapters/antigravityRounds';

const turnLimitError = () => new Error(`Model execution failed: ${antigravityRoundsUsedUp().message}`);

function runningState(overrides: Partial<SharedState> = {}): SharedState {
  return {
    conversationId: 'conv-turn-limit',
    flowId: 'flow-1',
    currentNodeId: 'node-1',
    messages: [],
    status: 'running',
    ...overrides,
  } as unknown as SharedState;
}

describe('a step that used every round is not reported as an error', () => {
  const originalEngine = (FlowExecutor as any).engine;
  const node = { id: 'node-1', type: 'process', name: 'Chat' };

  afterEach(() => {
    (FlowExecutor as any).engine = originalEngine;
  });

  it('when the runtime throws', async () => {
    (FlowExecutor as any).engine = {
      resolveNode: async () => node,
      runNode: async () => { throw turnLimitError(); },
    };
    const emit = jest.fn();
    const state = runningState();

    const { action } = await FlowExecutor.executeStep(state, emit);

    expect(action).toBe(ERROR_ACTION);
    expect(emit.mock.calls.map(([event]) => event.type)).not.toContain('error');
    expect(state.lastError).toBeUndefined();
    expect(state.errorEventEmitted).toBeFalsy();
  });

  it('when the step returns the failure', async () => {
    (FlowExecutor as any).engine = {
      resolveNode: async () => node,
      runNode: async (_node: unknown, state: SharedState) => {
        state.lastResponse = { success: false, error: turnLimitError().message };
        return { action: ERROR_ACTION };
      },
    };
    const emit = jest.fn();
    const state = runningState();

    await FlowExecutor.executeStep(state, emit);

    expect(emit.mock.calls.map(([event]) => event.type)).not.toContain('error');
    expect(state.lastError).toBeUndefined();
  });

  it('but is when the closing summary turn itself runs out of rounds', async () => {
    (FlowExecutor as any).engine = {
      resolveNode: async () => node,
      runNode: async () => { throw turnLimitError(); },
    };
    const emit = jest.fn();
    const state = runningState({ forceSummaryTurn: true });

    await FlowExecutor.executeStep(state, emit);

    expect(emit.mock.calls.map(([event]) => event.type)).toContain('error');
    expect(state.lastError?.message).toContain('error_max_turns');
  });
});
