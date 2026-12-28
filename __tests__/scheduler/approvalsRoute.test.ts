/**
 * Tests for the approval inbox API (issue #115):
 *   - GET  /api/approvals            — list paused headless runs (metadata only)
 *   - POST /api/approvals/:id        — resolve one paused run (approve/deny)
 *
 * The durable inbox store, conversation state, resume (processChatCompletion)
 * and run-history reconciliation are mocked at their module boundaries; the
 * route logic — pruning stale entries, never leaking args, applying the
 * decision, resuming, reconciling, and idempotency — runs for real.
 */
const assertUnlockedMock = jest.fn(async () => null);
jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: (...a: unknown[]) => assertUnlockedMock(...(a as [])),
}));

const listPendingApprovalsMock = jest.fn();
const getPendingApprovalMock = jest.fn();
const putPendingApprovalMock = jest.fn(async (_entry?: unknown): Promise<unknown> => undefined);
const removePendingApprovalMock = jest.fn(async () => {});
const putPendingApprovalImpl = async (saved?: unknown): Promise<unknown> => saved;
jest.mock('@/backend/services/scheduler/pendingApprovals', () => ({
  listPendingApprovals: (...a: unknown[]) => listPendingApprovalsMock(...(a as [])),
  // The route finds an entry by the receipt a caller sends (#1284).
  findPendingApprovalByReceipt: (...a: unknown[]) => getPendingApprovalMock(...(a as [])),
  approvalReceiptOf: (entry: { receipt?: string; approvalId: string }) => entry.receipt ?? entry.approvalId,
  putPendingApproval: (...a: unknown[]) => putPendingApprovalMock(...(a as [])),
  removePendingApproval: (...a: unknown[]) => removePendingApprovalMock(...(a as [])),
}));

const loadConversationStateMock = jest.fn();
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: (...a: unknown[]) => loadConversationStateMock(...(a as [])),
}));

const conversationStates = new Map<string, unknown>();
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: {
    get conversationStates() {
      return conversationStates;
    },
  },
}));

jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: jest.fn(async () => {}),
}));
jest.mock('@/backend/execution/flow/conversationLog', () => ({
  messagesNotLogged: () => [],
  appendRawForState: jest.fn(async () => {}),
}));

const processToolCallsMock = jest.fn(async () => ({
  success: true,
  value: { toolCallMessages: [{ role: 'tool', tool_call_id: 'call_1', content: 'ok' }] },
}));
jest.mock('@/backend/execution/flow/handlers/ModelHandler', () => ({
  ModelHandler: { processToolCalls: (...a: unknown[]) => processToolCallsMock(...(a as [])) },
}));

const processChatCompletionMock = jest.fn(async () => new Response('{}'));
jest.mock('@/app/v1/chat/completions/chatCompletionService', () => ({
  processChatCompletion: (...a: unknown[]) => processChatCompletionMock(...(a as [])),
}));

const getFlowMock = jest.fn(async (id: string) => ({ id, name: 'TestFlow' }));
jest.mock('@/backend/services/flow/index', () => ({
  flowService: { getFlow: (...a: unknown[]) => getFlowMock(...(a as [string])) },
}));

const assertLocalRequestMock = jest.fn(() => null);
jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: (...args: unknown[]) => assertLocalRequestMock(...(args as [])),
}));

const resumePersonaFlowDispatchMock = jest.fn();
const getPersonaFlowDispatchMock = jest.fn();
jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({
  resumePersonaFlowDispatch: (...args: unknown[]) => resumePersonaFlowDispatchMock(...args),
  getPersonaFlowDispatch: (...args: unknown[]) => getPersonaFlowDispatchMock(...args),
}));

const updateRunRecordMock = jest.fn(async () => null);
jest.mock('@/backend/services/scheduler/runHistory', () => ({
  updateRunRecord: (...a: unknown[]) => updateRunRecordMock(...(a as [])),
}));

const completeApprovedPersonaRunMock = jest.fn(async (_input?: unknown) => null);
const isFollowingApprovalMock = jest.fn((_conversationId?: string) => false);
jest.mock('@/backend/services/scheduler', () => ({
  getSchedulerService: () => ({
    completeApprovedPersonaRun: (...args: unknown[]) =>
      completeApprovedPersonaRunMock(...(args as [unknown])),
    isFollowingApproval: (...args: unknown[]) =>
      isFollowingApprovalMock(...(args as [string])),
  }),
}));

import { GET } from '@/app/api/approvals/route';
import { POST } from '@/app/api/approvals/[id]/route';
import { withWorkspaceRunAdmission } from '@/backend/execution/flow/runTurn';
import { cancelAllToolCalls, listInFlightToolCalls } from '@/backend/execution/flow/toolCancelRegistry';
import { waitUntil } from '../helpers/waitFor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';

const entry = () => ({
  approvalId: 'conv-1',
  conversationId: 'conv-1',
  plannedExecutionId: 'pe-1',
  flowId: 'flow-1',
  flowName: 'TestFlow',
  runId: 'run-1',
  triggerSummary: 'Schedule',
  pendingToolCalls: [{ id: 'call_1', name: 'send_email' }],
  createdAt: '2026-01-01T00:00:00.000Z',
});

const awaitingState = () => ({
  conversationId: 'conv-1',
  flowId: 'flow-1',
  status: 'awaiting_tool_approval',
  requireApproval: true,
  messages: [{ role: 'user', content: 'SECRET PROMPT' }],
  pendingToolCalls: [{ id: 'call_1', type: 'function', function: { name: 'send_email', arguments: '{"to":"a@b.c"}' } }],
});

const makePost = (id: string, body: unknown) =>
  POST({ json: async () => body } as never, { params: Promise.resolve({ id }) });

beforeEach(() => {
  assertUnlockedMock.mockReset().mockResolvedValue(null);
  assertLocalRequestMock.mockReset().mockReturnValue(null);
  listPendingApprovalsMock.mockReset();
  getPendingApprovalMock.mockReset();
  putPendingApprovalMock.mockReset().mockImplementation(putPendingApprovalImpl);
  removePendingApprovalMock.mockReset().mockResolvedValue(undefined);
  loadConversationStateMock.mockReset();
  processToolCallsMock.mockClear();
  processChatCompletionMock.mockClear();
  updateRunRecordMock.mockReset().mockResolvedValue(null);
  completeApprovedPersonaRunMock.mockReset().mockResolvedValue(null);
  isFollowingApprovalMock.mockReset().mockReturnValue(false);
  getFlowMock.mockReset().mockImplementation(async (id: string) => ({ id, name: 'TestFlow' }));
  resumePersonaFlowDispatchMock.mockReset();
  getPersonaFlowDispatchMock.mockReset().mockResolvedValue(null);
  conversationStates.clear();
});

describe('GET /api/approvals (#115)', () => {
  it('returns an empty list when the inbox is empty', async () => {
    listPendingApprovalsMock.mockResolvedValue([]);
    const res = await GET();
    expect(res.status).toBe(200);
    // The inbox also surfaces model-initiated questions (issue #258), which is
    // empty here because no run is blocked on the question registry.
    expect(await res.json()).toEqual({ approvals: [], questions: [], elicitations: [] });
  });

  it('lists a paused run with metadata only (no tool arguments / prompt)', async () => {
    listPendingApprovalsMock.mockResolvedValue([entry()]);
    loadConversationStateMock.mockResolvedValue(awaitingState());

    const res = await GET();
    const body = await res.json();

    expect(body.approvals).toHaveLength(1);
    expect(body.approvals[0]).toMatchObject({
      approvalId: 'conv-1',
      plannedExecutionId: 'pe-1',
      flowId: 'flow-1',
      pendingToolCalls: [{ id: 'call_1', name: 'send_email' }],
    });
    // No prompt text or tool arguments leaked into this surface.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain('SECRET PROMPT');
    expect(serialized).not.toContain('a@b.c');
    expect(serialized).not.toContain('arguments');
  });

  it('prunes a stale entry whose run is no longer awaiting approval', async () => {
    listPendingApprovalsMock.mockResolvedValue([entry()]);
    loadConversationStateMock.mockResolvedValue({ status: 'completed' });

    const res = await GET();
    const body = await res.json();

    expect(body.approvals).toHaveLength(0);
    expect(removePendingApprovalMock).toHaveBeenCalledWith('conv-1');
  });

  it('retains a Persona approval receipt while its resumed dispatch is nonterminal', async () => {
    listPendingApprovalsMock.mockResolvedValue([{
      ...entry(),
      resumeDispatchId: 'dispatch-running',
      terminalPublication: {
        triggerKind: 'schedule',
        chainDepth: 0,
        deliveryId: 'schedule-occurrence-1',
        execution: {
          id: 'pe-1',
          generationId: 'generation-1',
          name: 'Persona schedule',
          flowId: 'flow-1',
          personaId: 'persona_test',
        },
      },
    }]);
    loadConversationStateMock.mockResolvedValue({
      ...awaitingState(),
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    });
    getPersonaFlowDispatchMock.mockResolvedValue({
      id: 'dispatch-running',
      state: 'running',
    });

    const res = await GET();
    expect(await res.json()).toMatchObject({ approvals: [] });
    expect(completeApprovedPersonaRunMock).not.toHaveBeenCalled();
    expect(removePendingApprovalMock).not.toHaveBeenCalled();
  });

  it('returns 423 when the store is locked', async () => {
    const locked = new Response(JSON.stringify({ error: 'encryption_locked' }), { status: 423 });
    assertUnlockedMock.mockResolvedValueOnce(locked as never);
    const res = await GET();
    expect(res.status).toBe(423);
  });
});

describe('POST /api/approvals/:id (#115)', () => {
  it('rejects an invalid action with 400', async () => {
    const res = await makePost('conv-1', { action: 'maybe' });
    expect(res.status).toBe(400);
  });

  it('404s an unknown approval id', async () => {
    getPendingApprovalMock.mockResolvedValue(null);
    const res = await makePost('nope', { action: 'approve' });
    expect(res.status).toBe(404);
  });

  it('is idempotent: a no-longer-awaiting run 404s and clears the stale entry', async () => {
    getPendingApprovalMock.mockResolvedValue(entry());
    loadConversationStateMock.mockResolvedValue({ status: 'completed' });

    const res = await makePost('conv-1', { action: 'approve' });
    expect(res.status).toBe(404);
    expect(removePendingApprovalMock).toHaveBeenCalledWith('conv-1');
  });

  it.each([true, undefined])('holds other work back from the approval to the end of the run only when it is Super-Exclusive (%s)', async (superExclusive) => {
    getPendingApprovalMock.mockResolvedValue(entry());
    const state = { ...awaitingState(), logicalRunId: 'run-1', superExclusive };
    loadConversationStateMock.mockResolvedValue(state);
    const order: string[] = [];
    let toolStarts!: () => void;
    const toolStarted = new Promise<void>(resolve => { toolStarts = resolve; });
    processToolCallsMock.mockImplementationOnce(async () => {
      toolStarts();
      await new Promise(resolve => setImmediate(resolve));
      order.push('approved tool');
      return { success: true, value: { toolCallMessages: [{ role: 'tool', tool_call_id: 'call_1', content: 'ok' }] } };
    });
    processChatCompletionMock.mockImplementationOnce(async () => withWorkspaceRunAdmission({}, async () => {
      await new Promise(resolve => setImmediate(resolve));
      order.push('rest of the run');
      return new Response('{}');
    }));

    const answer = makePost('conv-1', { action: 'approve' });
    await toolStarted;
    const other = withWorkspaceRunAdmission({}, async () => { order.push('other work'); });
    expect((await answer).status).toBe(200);
    await other;
    expect(order).toEqual(superExclusive
      ? ['approved tool', 'rest of the run', 'other work']
      : ['other work', 'approved tool', 'rest of the run']);
  });

  it('gives up the wait for another Super-Exclusive run when the chat is stopped, and never waits for a chat that needs no decision', async () => {
    getPendingApprovalMock.mockResolvedValue(entry());
    const state = { ...awaitingState(), logicalRunId: 'run-1', superExclusive: true };
    loadConversationStateMock.mockResolvedValue(state);
    let otherEnds!: () => void;
    const other = withWorkspaceRunAdmission({ runId: 'other-run', superExclusive: true }, () => new Promise<void>(resolve => { otherEnds = resolve; }));

    const answer = makePost('conv-1', { action: 'approve' });
    await waitUntil(() => listInFlightToolCalls('conv-1').length === 1, { waitingFor: 'the decision to wait for its turn' });
    cancelAllToolCalls('conv-1');
    state.status = 'error';
    expect((await answer).status).toBe(404);
    expect(processToolCallsMock).not.toHaveBeenCalled();
    expect((await makePost('conv-1', { action: 'approve' })).status).toBe(404);

    otherEnds();
    await other;
  });

  it('returns 202 without terminalizing or pruning a resumed Persona run', async () => {
    getPendingApprovalMock.mockResolvedValue({
      ...entry(),
      resumeDispatchId: 'dispatch-running',
      terminalPublication: {
        triggerKind: 'schedule',
        chainDepth: 0,
        deliveryId: 'schedule-occurrence-1',
        execution: {
          id: 'pe-1',
          generationId: 'generation-1',
          name: 'Persona schedule',
          flowId: 'flow-1',
          personaId: 'persona_test',
        },
      },
    });
    loadConversationStateMock.mockResolvedValue({
      ...awaitingState(),
      status: 'running',
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    });
    getPersonaFlowDispatchMock.mockResolvedValue({
      id: 'dispatch-running',
      state: 'running',
    });

    const res = await makePost('conv-1', { action: 'approve' });
    expect(res.status).toBe(202);
    expect(await res.json()).toMatchObject({ status: 'running', dispatchId: 'dispatch-running' });
    expect(completeApprovedPersonaRunMock).not.toHaveBeenCalled();
    expect(removePendingApprovalMock).not.toHaveBeenCalled();
    expect(resumePersonaFlowDispatchMock).not.toHaveBeenCalled();
  });

  it('waits for anonymization and never falls into legacy headless tool execution', async () => {
    const state = {
      ...awaitingState(),
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    };
    getPendingApprovalMock.mockResolvedValue({
      ...entry(),
      resumeDispatchId: 'dispatch-paused-race',
    });
    loadConversationStateMock.mockImplementation(async () => state);

    let entered!: () => void;
    let dispatchReached!: () => void;
    let releaseDispatch!: () => void;
    const enteredLock = new Promise<void>((resolve) => { entered = resolve; });
    const reachedDispatch = new Promise<void>((resolve) => { dispatchReached = resolve; });
    const dispatchGate = new Promise<void>((resolve) => { releaseDispatch = resolve; });
    getPersonaFlowDispatchMock.mockImplementation(async () => {
      dispatchReached();
      await dispatchGate;
      return null;
    });
    const anonymization = withConversationExecutionLock('conv-1', async () => {
      entered();
      await Promise.race([
        reachedDispatch,
        new Promise<void>((resolve) => setImmediate(resolve)),
      ]);
      delete (state as unknown as Record<string, unknown>).personaAttribution;
      (state as typeof state & { personaArchived?: true }).personaArchived = true;
      releaseDispatch();
    });
    await enteredLock;

    const responsePromise = makePost('conv-1', { action: 'approve' });
    await anonymization;
    const response = await responsePromise;

    expect(response.status).toBe(409);
    expect(processToolCallsMock).not.toHaveBeenCalled();
    expect(processChatCompletionMock).not.toHaveBeenCalled();
    expect(resumePersonaFlowDispatchMock).not.toHaveBeenCalled();
  });

  it('approve resumes the run and reconciles the run-history record on completion', async () => {
    getPendingApprovalMock.mockResolvedValue(entry());
    loadConversationStateMock
      .mockResolvedValueOnce(awaitingState()) // initial load
      .mockResolvedValueOnce({
        status: 'completed',
        messages: [{ role: 'assistant', content: 'Report sent.' }],
        usage: { totalTokens: 3 },
      }); // after resume

    const res = await makePost('conv-1', { action: 'approve' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: 'completed', approvalId: 'conv-1' });
    // The tool was executed and the run was resumed.
    expect(processToolCallsMock).toHaveBeenCalledTimes(1);
    expect(processChatCompletionMock).toHaveBeenCalledTimes(1);
    // The earlier needs_approval record was transitioned to completed.
    expect(updateRunRecordMock).toHaveBeenCalledWith(
      'pe-1',
      'run-1',
      expect.objectContaining({ status: 'completed', pendingApproval: undefined })
    );
    // Inbox entry cleared.
    expect(removePendingApprovalMock).toHaveBeenCalledWith('conv-1');
  });

  it('deny rejects the tool without executing it', async () => {
    getPendingApprovalMock.mockResolvedValue(entry());
    loadConversationStateMock
      .mockResolvedValueOnce(awaitingState())
      .mockResolvedValueOnce({
        status: 'completed',
        messages: [{ role: 'assistant', content: 'Skipped.' }],
      });

    const res = await makePost('conv-1', { action: 'deny' });
    expect(res.status).toBe(200);
    expect(processToolCallsMock).not.toHaveBeenCalled();
    expect(updateRunRecordMock).toHaveBeenCalled();
  });

  it('resumes an attributed scheduled approval only through its Persona Activity', async () => {
    const state = {
      ...awaitingState(),
      personaAttribution: {
        personaId: 'persona_test',
        activityId: 'activity_test',
        behaviorRevisionId: 'revision_test',
      },
    };
    getPendingApprovalMock.mockResolvedValue({
      ...entry(),
      terminalPublication: {
        triggerKind: 'schedule',
        chainDepth: 0,
        deliveryId: 'schedule-occurrence-1',
        execution: {
          id: 'pe-1',
          name: 'Persona schedule',
          flowId: 'flow-1',
          personaId: 'persona_test',
        },
      },
    });
    loadConversationStateMock
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({
        status: 'completed',
        messages: [{ role: 'assistant', content: 'Persona report sent.' }],
        usage: { totalTokens: 4 },
      });
    resumePersonaFlowDispatchMock.mockImplementation(async (input: any) => {
      await input.prepare({
        dispatch: { id: 'dispatch_test' },
        executionAuthority: { signal: new AbortController().signal, assertCurrent: jest.fn() },
        installExecutionAuthority(target: Record<string, unknown>) {
          Object.defineProperty(target, 'executionAuthority', {
            value: { signal: new AbortController().signal, assertCurrent: jest.fn() },
            enumerable: false,
            configurable: true,
          });
        },
      });
      return {
        id: 'dispatch_test',
        personaId: 'persona_test',
        state: 'completed',
        outcome: { status: 'completed' },
      };
    });

    const res = await makePost('conv-1', { action: 'approve' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: 'completed', dispatchId: 'dispatch_test' });
    expect(assertLocalRequestMock).toHaveBeenCalledWith(
      expect.anything(),
      { strictLoopback: true },
    );
    expect(resumePersonaFlowDispatchMock).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona_test',
      activityId: 'activity_test',
      behaviorRevisionId: 'revision_test',
      conversationId: 'conv-1',
      reason: 'approval',
    }));
    expect(processToolCallsMock).toHaveBeenCalledTimes(1);
    expect(processChatCompletionMock).not.toHaveBeenCalled();
    expect(getFlowMock).not.toHaveBeenCalled();
    expect(completeApprovedPersonaRunMock).toHaveBeenCalledWith(expect.objectContaining({
      executionId: 'pe-1',
      runId: 'run-1',
      status: 'completed',
      terminalPublication: {
        triggerKind: 'schedule',
        chainDepth: 0,
        deliveryId: 'schedule-occurrence-1',
        execution: {
          id: 'pe-1',
          name: 'Persona schedule',
          flowId: 'flow-1',
          personaId: 'persona_test',
        },
      },
    }));
    expect(updateRunRecordMock).not.toHaveBeenCalled();
    expect(JSON.stringify(state)).not.toContain('executionAuthority');
  });
});

describe('one approval gate (#1284)', () => {
  const twoCallState = () => ({
    ...awaitingState(),
    pendingToolCalls: [
      { id: 'call_1', type: 'function', function: { name: 'send_email', arguments: '{}' } },
      { id: 'call_2', type: 'function', function: { name: 'post_message', arguments: '{}' } },
    ],
  });

  it.each([
    ['missing', undefined, 'never'],
    ['off', false, 'never'],
    ['on', true, 'ask'],
  ])('resumes with the saved setting when it is %s (missing means off)', async (_label, saved, expected) => {
    getPendingApprovalMock.mockResolvedValue(entry());
    const state: Record<string, unknown> = { ...awaitingState() };
    if (saved === undefined) delete state.requireApproval; else state.requireApproval = saved;
    loadConversationStateMock
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({ status: 'completed', messages: [] });

    const res = await makePost('conv-1', { action: 'approve' });

    expect(res.status).toBe(200);
    expect(processChatCompletionMock).toHaveBeenCalledTimes(1);
    expect((processChatCompletionMock.mock.calls[0] as unknown[])[2]).toBe(expected);
  });

  it('never lets an old receipt decide a later batch', async () => {
    getPendingApprovalMock.mockResolvedValue({ ...entry(), receipt: 'apr_old' });
    loadConversationStateMock.mockResolvedValue({
      ...awaitingState(),
      pendingToolCalls: [{ id: 'call_later', type: 'function', function: { name: 'delete_all', arguments: '{}' } }],
    });

    const res = await makePost('apr_old', { action: 'approve' });

    expect(res.status).toBe(404);
    expect(processToolCallsMock).not.toHaveBeenCalled();
    expect(processChatCompletionMock).not.toHaveBeenCalled();
    // The inbox now points at the batch that waits, under a new receipt.
    expect(putPendingApprovalMock).toHaveBeenCalledWith(expect.objectContaining({
      pendingToolCalls: [{ id: 'call_later', name: 'delete_all' }],
    }));
  });

  it('decides every call of the receipt batch when toolCallId is omitted, never a call made after it', async () => {
    getPendingApprovalMock.mockResolvedValue({
      ...entry(),
      receipt: 'apr_first',
      pendingToolCalls: [{ id: 'call_1', name: 'send_email' }, { id: 'call_2', name: 'post_message' }],
    });
    loadConversationStateMock
      .mockResolvedValueOnce(twoCallState())
      .mockResolvedValueOnce({
        ...awaitingState(),
        pendingToolCalls: [{ id: 'call_3', type: 'function', function: { name: 'send_email', arguments: '{}' } }],
      });
    putPendingApprovalMock.mockImplementation(async (saved) => ({ ...(saved as object), receipt: 'apr_second' }));

    const res = await makePost('apr_first', { action: 'approve' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(processToolCallsMock).toHaveBeenCalledTimes(2);
    const decided = processToolCallsMock.mock.calls.map(
      (call) => ((call as unknown[])[0] as { toolCalls: Array<{ id: string }> }).toolCalls[0].id,
    );
    expect(decided).toEqual(['call_1', 'call_2']);
    expect(body).toMatchObject({
      status: 'awaiting_tool_approval',
      approvalId: 'apr_second',
      pendingToolCalls: [{ id: 'call_3', name: 'send_email' }],
    });
  });

  it('decides one call and keeps the batch receipt for the rest', async () => {
    getPendingApprovalMock.mockResolvedValue({
      ...entry(),
      receipt: 'apr_batch',
      pendingToolCalls: [{ id: 'call_1', name: 'send_email' }, { id: 'call_2', name: 'post_message' }],
    });
    loadConversationStateMock.mockResolvedValueOnce(twoCallState());
    putPendingApprovalMock.mockImplementation(async (saved) => ({ ...(saved as object), receipt: 'apr_batch' }));

    const res = await makePost('apr_batch', { action: 'deny', toolCallId: 'call_2' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(processToolCallsMock).not.toHaveBeenCalled();
    expect(processChatCompletionMock).not.toHaveBeenCalled();
    expect(body).toMatchObject({
      status: 'awaiting_tool_approval',
      approvalId: 'apr_batch',
      pendingToolCalls: [{ id: 'call_1', name: 'send_email' }],
    });
  });

  it('refuses a call id that is not part of the receipt batch', async () => {
    getPendingApprovalMock.mockResolvedValue({ ...entry(), receipt: 'apr_batch' });
    loadConversationStateMock.mockResolvedValue(twoCallState());

    const res = await makePost('apr_batch', { action: 'approve', toolCallId: 'call_2' });

    expect(res.status).toBe(404);
    expect(processToolCallsMock).not.toHaveBeenCalled();
  });

  it('keeps an inbox entry whose conversation could not be read', async () => {
    listPendingApprovalsMock.mockResolvedValue([entry()]);
    loadConversationStateMock.mockRejectedValue(Object.assign(new Error('busy'), { code: 'EBUSY' }));

    const res = await GET();

    expect(res.status).toBe(200);
    expect(removePendingApprovalMock).not.toHaveBeenCalled();
  });

  it('lists the batch that waits now under a new receipt when the run moved on', async () => {
    listPendingApprovalsMock.mockResolvedValue([{ ...entry(), receipt: 'apr_old' }]);
    loadConversationStateMock.mockResolvedValue({
      ...awaitingState(),
      pendingToolCalls: [{ id: 'call_later', type: 'function', function: { name: 'delete_all', arguments: '{"x":1}' } }],
    });
    putPendingApprovalMock.mockImplementation(async (saved) => ({ ...(saved as object), receipt: 'apr_new' }));

    const body = await (await GET()).json();

    expect(body.approvals).toEqual([expect.objectContaining({
      approvalId: 'apr_new',
      pendingToolCalls: [{ id: 'call_later', name: 'delete_all' }],
    })]);
    expect(JSON.stringify(body)).not.toContain('arguments');
  });

  it('preserves capped status and metadata on post-approval completion instead of recording an error', async () => {
    getPendingApprovalMock.mockResolvedValue(entry());
    loadConversationStateMock
      .mockResolvedValueOnce(awaitingState())
      .mockResolvedValueOnce({
        status: 'capped',
        cappedReason: 'maxTurns',
        stalled: true,
        messages: [{ role: 'assistant', content: 'Partial summary.' }],
        usage: { totalTokens: 7 },
      });

    const res = await makePost('conv-1', { action: 'approve' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: 'capped', approvalId: 'conv-1' });
    expect(updateRunRecordMock).toHaveBeenCalledWith(
      'pe-1',
      'run-1',
      expect.objectContaining({
        status: 'capped',
        cappedReason: 'maxTurns',
        stalled: true,
        outputText: 'Partial summary.',
        error: undefined,
        pendingApproval: undefined,
      }),
    );
    expect(removePendingApprovalMock).toHaveBeenCalledWith('conv-1');
  });

  it('lets scheduler followQuestion own the final updateRunRecord when the scheduler is following the approval', async () => {
    isFollowingApprovalMock.mockReturnValue(true);
    getPendingApprovalMock.mockResolvedValue(entry());
    loadConversationStateMock
      .mockResolvedValueOnce(awaitingState())
      .mockResolvedValueOnce({
        status: 'capped',
        cappedReason: 'maxTurns',
        messages: [{ role: 'assistant', content: 'Reached turn limit.' }],
      });

    const res = await makePost('conv-1', { action: 'approve' });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body).toMatchObject({ status: 'capped', approvalId: 'conv-1' });
    expect(updateRunRecordMock).not.toHaveBeenCalled();
    expect(removePendingApprovalMock).not.toHaveBeenCalled();
  });

  it('treats a post-approval AI rate-limit pause as still running instead of a fake empty approval', async () => {
    const rateLimitedState = {
      conversationId: 'conv-1',
      flowId: 'flow-1',
      status: 'awaiting_tool_approval',
      pendingToolCalls: [],
      pendingInputs: [{
        id: 'pause-1',
        kind: 'pause',
        resumesAt: Date.now() + 60_000,
        reason: 'rate limit',
        askedAt: Date.now(),
        askedBy: { kind: 'automation' },
      }],
      messages: [],
    };
    getPendingApprovalMock.mockResolvedValue(entry());
    loadConversationStateMock
      .mockResolvedValueOnce(awaitingState())
      .mockResolvedValueOnce(rateLimitedState);

    const res = await makePost('conv-1', { action: 'approve' });
    const body = await res.json();

    expect(res.status).toBe(202);
    expect(body).toMatchObject({ status: 'running', approvalId: 'conv-1' });
    expect(putPendingApprovalMock).not.toHaveBeenCalled();
    expect(updateRunRecordMock).not.toHaveBeenCalled();
    expect(removePendingApprovalMock).not.toHaveBeenCalled();

    listPendingApprovalsMock.mockResolvedValue([entry()]);
    loadConversationStateMock.mockResolvedValueOnce(rateLimitedState);
    const listRes = await GET();
    expect(await listRes.json()).toMatchObject({ approvals: [] });
    expect(removePendingApprovalMock).not.toHaveBeenCalled();
  });

  it('preserves capped status and cappedReason in Persona approval completion and GET recovery', async () => {
    const personaAttribution = {
      personaId: 'persona_test',
      activityId: 'activity_test',
      behaviorRevisionId: 'revision_test',
    };
    const state = { ...awaitingState(), personaAttribution };
    getPendingApprovalMock.mockResolvedValue(entry());
    loadConversationStateMock
      .mockResolvedValueOnce(state)
      .mockResolvedValueOnce({
        status: 'capped',
        cappedReason: 'maxCost',
        messages: [{ role: 'assistant', content: 'Stopped at cost cap.' }],
        personaAttribution,
      });
    resumePersonaFlowDispatchMock.mockImplementation(async (input: any) => {
      await input.prepare({
        dispatch: { id: 'dispatch_capped' },
        executionAuthority: { signal: new AbortController().signal, assertCurrent: jest.fn() },
        installExecutionAuthority() {},
      });
      return { id: 'dispatch_capped', personaId: 'persona_test', state: 'completed', outcome: { status: 'capped' } };
    });

    const postRes = await makePost('conv-1', { action: 'approve' });
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toMatchObject({ status: 'capped', dispatchId: 'dispatch_capped' });
    expect(completeApprovedPersonaRunMock).toHaveBeenCalledWith(expect.objectContaining({
      status: 'capped',
      cappedReason: 'maxCost',
      outputText: 'Stopped at cost cap.',
      error: undefined,
    }));

    completeApprovedPersonaRunMock.mockClear();
    listPendingApprovalsMock.mockResolvedValue([entry()]);
    loadConversationStateMock.mockResolvedValueOnce({
      status: 'capped',
      cappedReason: 'maxTurns',
      messages: [{ role: 'assistant', content: 'Recovered cap.' }],
      personaAttribution,
    });
    const getRes = await GET();
    expect(getRes.status).toBe(200);
    expect(completeApprovedPersonaRunMock).toHaveBeenCalledWith(expect.objectContaining({
      status: 'capped',
      cappedReason: 'maxTurns',
      outputText: 'Recovered cap.',
      error: undefined,
    }));
  });
});
