/**
 * Tests for POST /v1/chat/conversations/[conversationId]/cancel.
 *
 * Historically the route only set SharedState.isCancelled — which a LIVE run
 * loop notices, but a PARKED run (awaiting tool approval, paused in the
 * debugger) has no loop: the conversation stayed parked forever and the
 * approval prompt resurrected on the next detail fetch, making the Stop
 * button a no-op exactly when "tool calls are still happening".
 *
 * The route now additionally:
 *  - rejects live in-request approvals (agentic adapters blocked in canUseTool)
 *    so the run unblocks and winds itself down via the flag, and
 *  - finalizes parked states inline (status 'error' + cancelled message) and
 *    broadcasts run:done so sidebars/live views flip immediately.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import type OpenAI from 'openai';
import { makeLocalRequest } from '../utils/localRequest';

const assertUnlockedMock = jest.fn(async () => undefined);
jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: (...a: unknown[]) => assertUnlockedMock(...(a as [])),
}));

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: {
    conversationStates: jest.requireActual<typeof import('@/backend/execution/flow/conversationStateRegistry')>(
      '@/backend/execution/flow/conversationStateRegistry').getConversationStates(),
  },
}));

const persistMock = jest.fn(async () => {});
const persistAtRestMock = jest.fn(async () => {});
jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: (...a: unknown[]) => persistMock(...(a as [])),
  persistConversationAtRest: (...a: unknown[]) => persistAtRestMock(...(a as [])),
}));

jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(async () => undefined),
  withConversationSnapshot: async (_id: string, consume: (state: undefined) => Promise<unknown>) => consume(undefined),
  // issue #126: persist/load choke points now validate the conversation id.
  assertSafeCollectionId: (id: string) => {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) {
      throw new Error(`Unsafe collection item id: ${JSON.stringify(id)}`);
    }
  },
}));

const holdMessagesMock = jest.fn(async (_chat: string) => undefined);
jest.mock('@/backend/execution/flow/chatOutbox', () => ({ holdMessages: (chat: string) => holdMessagesMock(chat) }));

const emitMock = jest.fn();
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({
  executionEventBus: {
    emit: (...a: unknown[]) => emitMock(...(a as [])),
    emitterFor: (conversationId: string) => (event: unknown) => emitMock(conversationId, event),
  },
}));

const cancelPersonaFlowDispatchMock = jest.fn();
jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => {
  class PersonaFlowDispatchTimeoutError extends Error {
    readonly code = 'PERSONA_FLOW_DISPATCH_TIMEOUT';
    constructor(readonly dispatchId: string) { super(`Timed out waiting for ${dispatchId}`); }
  }
  return {
    PersonaFlowDispatchTimeoutError,
    cancelPersonaFlowDispatch: (...args: unknown[]) => cancelPersonaFlowDispatchMock(...args),
  };
});

const updateHumanTaskEntryMock = jest.fn(async () => undefined);
jest.mock('@/backend/services/humanTasks/humanTaskIndex', () => ({
  syncHumanTaskEntry: async (write: () => Promise<void>) => write(),
  updateHumanTaskEntry: (...args: unknown[]) => updateHumanTaskEntryMock(...(args as [])),
}));

import { POST } from '@/app/v1/chat/conversations/[conversationId]/cancel/route';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { PersonaFlowDispatchTimeoutError } from '@/backend/services/enduringAgents/personaDispatcher';
import {
  registerPendingApproval,
  listPendingToolCalls,
} from '@/backend/execution/flow/toolApprovalRegistry';

const conversationStates = FlowExecutor.conversationStates as Map<string, SharedState>;
const CONV_ID = 'conv-cancel-route-1';

const seedState = (overrides: Partial<SharedState> = {}): SharedState => {
  const state = {
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    flowId: 'flow-1',
    conversationId: CONV_ID,
    status: 'running',
    title: 'T',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  } as unknown as SharedState;
  conversationStates.set(CONV_ID, state);
  return state;
};

const toolCall = (id: string): OpenAI.ChatCompletionMessageFunctionToolCall => ({
  id,
  type: 'function',
  function: { name: 'some_tool', arguments: '{}' },
});

const cancel = (conversationId = CONV_ID) =>
  POST(makeLocalRequest(), { params: Promise.resolve({ conversationId }) });

beforeEach(() => {
  conversationStates.clear();
  persistMock.mockClear();
  persistAtRestMock.mockClear();
  emitMock.mockClear();
  cancelPersonaFlowDispatchMock.mockReset();
});

describe('cancel route', () => {
  it('acknowledges a meeting-owned stop without persisting through its revoked authority', async () => {
    const controller = new AbortController(); controller.abort();
    const state = seedState({
      meetingParticipant: { protocolVersion: 1, meetingId: 'meeting', participantId: 'peer', participantName: 'Peer', role: 'participant' },
      executionAuthority: { signal: controller.signal, assertCurrent: async () => { controller.signal.throwIfAborted(); } },
    });
    const res = await cancel();
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ success: true, owner_stopped: true });
    expect(persistMock).not.toHaveBeenCalled();
    expect(emitMock).not.toHaveBeenCalled();
    expect(state.status).toBe('running'); // No terminal success is fabricated.
    expect(state.recovery).toBeUndefined();
  });

  it('flags a live running conversation and leaves finalization to the run loop', async () => {
    const state = seedState({ status: 'running' });
    let finishRun!: () => void;
    const liveRun = withConversationExecutionLock(CONV_ID, () => new Promise<void>((resolve) => { finishRun = resolve; }));

    const res = await cancel();
    finishRun();
    await liveRun;

    expect(res.status).toBe(200);
    expect(state.isCancelled).toBe(true);
    expect(state.status).toBe('running'); // the loop transitions + emits run:done itself
    expect(state.recovery).toMatchObject({ classification: 'cancelled' });
    expect(emitMock).toHaveBeenCalledWith(
      CONV_ID,
      expect.objectContaining({ type: 'recovery:transition' }),
    );
    expect(emitMock).not.toHaveBeenCalledWith(CONV_ID, { type: 'run:done', status: 'error' });
    expect(persistMock).toHaveBeenCalledTimes(2);
  });

  it('finalizes a conversation that still says running while no run works on it (#1802)', async () => {
    const state = seedState({ status: 'running' });

    const res = await cancel();

    expect(res.status).toBe(200);
    expect(state.status).toBe('error');
    expect((state.lastResponse as { error?: string })?.error).toContain('cancelled');
    expect(emitMock).toHaveBeenCalledWith(CONV_ID, { type: 'run:done', status: 'error' });
    expect(state.recovery).toMatchObject({ classification: 'cancelled' });
  });

  it('finalizes a parked awaiting_tool_approval conversation and broadcasts run:done', async () => {
    const state = seedState({
      status: 'awaiting_tool_approval',
      pendingToolCalls: [toolCall('tc-1')],
    } as Partial<SharedState>);

    const res = await cancel();

    expect(res.status).toBe(200);
    expect(state.isCancelled).toBe(true);
    expect(state.status).toBe('error');
    expect(state.pendingToolCalls).toBeUndefined(); // the approval prompt must not resurrect
    expect((state.lastResponse as { error?: string })?.error).toContain('cancelled');
    expect(emitMock).toHaveBeenCalledWith(CONV_ID, { type: 'run:done', status: 'error' });
    expect(state.recovery).toMatchObject({ classification: 'cancelled' });
    expect(persistMock).toHaveBeenCalledTimes(2);
  });

  it('drops a waiting Human step, so neither a late answer nor its deadline can continue the run (#1095)', async () => {
    const state = seedState({
      status: 'awaiting_tool_approval',
      pendingToolCalls: [toolCall('call_human_1')],
      humanTask: {
        requestId: 'req-1', toolCallId: 'call_human_1', nodeId: 'review', mode: 'approval', title: 'Check', prompt: 'Send?',
        outputVariable: 'review', onReject: 'stop', onTimeout: 'stop', digest: 'sha256:x',
        createdAt: '2026-01-01T00:00:00.000Z', expiresAt: '2026-01-08T00:00:00.000Z',
      },
    } as Partial<SharedState>);

    await cancel();

    expect(state.status).toBe('error');
    expect(state.humanTask).toBeUndefined();
    expect(updateHumanTaskEntryMock).toHaveBeenCalledWith('req-1', expect.objectContaining({ status: 'cancelled' }));
  });

  it('finalizes a parked paused_debug conversation', async () => {
    const state = seedState({ status: 'paused_debug' });

    await cancel();

    expect(state.status).toBe('error');
    expect(state.isCancelled).toBe(true);
    expect(emitMock).toHaveBeenCalledWith(CONV_ID, { type: 'run:done', status: 'error' });
  });

  it('answers the call a debugger stop parked, so the next turn finds nothing lost (#1649)', async () => {
    const state = seedState({
      status: 'paused_debug',
      messages: [{ role: 'assistant', content: '', id: 'a1', timestamp: 1, tool_calls: [toolCall('tc-1')] }],
      debugPendingToolCalls: [toolCall('tc-1')],
    } as Partial<SharedState>);

    await cancel();

    expect(state.debugPendingToolCalls).toBeUndefined();
    expect(state.messages.filter(m => m.role === 'tool').map(m => [m.tool_call_id, m.content]))
      .toEqual([['tc-1', "Tool 'some_tool' call was cancelled. The person stopped it."]]);
    expect(state.recovery?.manualActionRequired).toBeFalsy();
  });

  it('rejects live in-request approvals instead of finalizing (the live run winds down itself)', async () => {
    const state = seedState({ status: 'awaiting_tool_approval' });
    const resolveMock = jest.fn();
    registerPendingApproval(CONV_ID, toolCall('tc-live-1'), resolveMock);

    const res = await withConversationExecutionLock(CONV_ID, () => cancel());

    expect(res.status).toBe(200);
    expect(resolveMock).toHaveBeenCalledWith({ approved: false }); // canUseTool unblocked with a rejection
    expect(listPendingToolCalls(CONV_ID)).toHaveLength(0);
    expect(state.isCancelled).toBe(true);
    // The blocked request is still alive and owns the terminal transition.
    expect(state.status).toBe('awaiting_tool_approval');
    expect(emitMock).toHaveBeenCalledWith(
      CONV_ID,
      expect.objectContaining({ type: 'recovery:transition' }),
    );
    expect(emitMock).not.toHaveBeenCalledWith(CONV_ID, { type: 'run:done', status: 'error' });
  });

  it('ends a chat that waits for a yes while a team asks something in it', async () => {
    const state = seedState({ status: 'awaiting_tool_approval', pendingToolCalls: [toolCall('tc-own')] } as Partial<SharedState>);
    const answered = jest.fn();
    registerPendingApproval(CONV_ID, toolCall('tc-team'), answered, { background: true });

    expect((await cancel()).status).toBe(200);

    expect(state.status).toBe('error');
    expect(state.pendingToolCalls).toBeUndefined();
    expect(emitMock).toHaveBeenCalledWith(CONV_ID, { type: 'run:done', status: 'error' });
    expect(answered).toHaveBeenCalledWith({ approved: false });
  });

  it('treats an unknown conversation as already cancelled', async () => {
    const res = await cancel('conv-does-not-exist');
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
  });

  const personaAttribution = {
    personaId: 'persona_test',
    activityId: 'activity_test',
    behaviorRevisionId: 'revision_test',
  };

  it('leaves the chat of a Persona that works to its run', async () => {
    const state = seedState({ status: 'running', personaAttribution });
    let finishRun!: () => void;
    const liveRun = withConversationExecutionLock(CONV_ID, () => new Promise<void>((resolve) => { finishRun = resolve; }));
    cancelPersonaFlowDispatchMock.mockResolvedValue({ id: 'dispatch_test', personaId: 'persona_test', state: 'cancelled' });

    const res = await cancel();
    finishRun();
    await liveRun;

    expect(await res.json()).toMatchObject({ success: true, dispatch_id: 'dispatch_test', dispatch_state: 'cancelled' });
    expect(state.status).toBe('running');
    expect(persistAtRestMock).not.toHaveBeenCalled();
  });

  it('returns after a Persona cancellation is saved when its running work does not stop', async () => {
    seedState({ status: 'running', personaAttribution });
    let finishRun!: () => void;
    const liveRun = withConversationExecutionLock(CONV_ID, () => new Promise<void>((resolve) => { finishRun = resolve; }));
    cancelPersonaFlowDispatchMock.mockRejectedValue(new PersonaFlowDispatchTimeoutError('dispatch_test'));

    try {
      const res = await cancel();
      expect(res.status).toBe(202);
      expect(cancelPersonaFlowDispatchMock).toHaveBeenCalledWith(expect.any(Object), { waitForCompletion: true, timeoutMs: expect.any(Number) });
    } finally {
      finishRun();
      await liveRun;
    }
  });

  it('closes the chat of a Persona nobody works in at once, whatever its dispatcher still waits for', async () => {
    const state = seedState({ status: 'paused_debug', debugPendingToolCalls: [toolCall('tc-1')], personaAttribution });
    cancelPersonaFlowDispatchMock.mockReturnValue(new Promise(() => undefined));

    const res = await cancel();

    expect(res.status).toBe(200);
    expect(cancelPersonaFlowDispatchMock).toHaveBeenCalledWith({
      personaId: 'persona_test',
      activityId: 'activity_test',
      behaviorRevisionId: 'revision_test',
      conversationId: CONV_ID,
      reason: 'Execution was cancelled by the user.',
    }, { waitForCompletion: true, timeoutMs: expect.any(Number) });
    expect(state).toMatchObject({ status: 'error', recovery: { classification: 'cancelled' } });
    expect(state.debugPendingToolCalls).toBeUndefined();
    expect(persistAtRestMock).toHaveBeenCalledTimes(1);
    expect(persistMock).not.toHaveBeenCalled();
    expect(emitMock).not.toHaveBeenCalled();
  });

  it('403s a cross-origin (DNS-rebinding) request before touching state (#142/#143 DiD)', async () => {
    const state = seedState({ status: 'running' });
    const res = await POST(
      makeLocalRequest({ host: 'localhost:4200', origin: 'http://evil.com' }),
      { params: Promise.resolve({ conversationId: CONV_ID }) },
    );
    expect(res.status).toBe(403);
    // The guard runs first: the conversation must be untouched.
    expect(state.isCancelled).toBeUndefined();
    expect(persistMock).not.toHaveBeenCalled();
  });
});
