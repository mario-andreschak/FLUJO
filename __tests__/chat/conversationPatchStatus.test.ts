import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
import { installOwnerFixture } from '../utils/ownerFixture';
let ownerFixture: Awaited<ReturnType<typeof installOwnerFixture>> | undefined;
afterEach(async () => { await ownerFixture?.restore(); ownerFixture = undefined; });
let privateFixture: Awaited<ReturnType<typeof installPrivateProfileFixture>>;
afterEach(async () => { await privateFixture?.restore(); });
/**
 * Regression test for the "Conversation completed badge on a fresh
 * conversation" bug.
 *
 * Root cause: the PATCH /v1/chat/conversations/:id handler built its response
 * summary with `status: updatedState.status || 'completed'`. A newly created
 * conversation has status undefined (it has never run), so the moment the user
 * selected a flow the PATCH response reported 'completed', the frontend list
 * adopted it, and the chat view showed a "Conversation completed" banner for a
 * conversation that never executed anything.
 *
 * The fix passes the stored status through unchanged.
 */
import type { SharedState } from '@/backend/execution/flow/types';
import type { ExecutionEvent } from '@/shared/types/execution/events';
import { NextRequest } from 'next/server';
import { makeLocalRequest } from '../utils/localRequest';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: {
    conversationStates: jest.requireActual('@/backend/execution/flow/conversationStateRegistry').getConversationStates(),
    clearFlowCache: jest.fn(),
  },
}));
jest.mock('@/backend/services/flow/index', () => ({
  flowService: { getFlow: async (id: string) => ({ id, name: id, nodes: [], edges: [] }) },
}));
jest.mock('@/backend/services/model', () => ({ modelService: { loadModels: async () => [] } }));
let mockPersonaDeleted = false;
const mockGetPersona = jest.fn(async (_personaId: string) => ({
  id: 'persona-target',
  provisioningState: 'ready',
  lifecycleState: 'idle',
}));
const mockGetPersonaDeletionTombstone = jest.fn(async (_personaId: string) =>
  mockPersonaDeleted ? { status: 'completed' } : null);
const mockListPersonaActivities = jest.fn(
  async (..._args: unknown[]): Promise<unknown[]> => [],
);
const mockListDispatches = jest.fn(async (): Promise<unknown[]> => []);
const mockPutAside = jest.fn(async (..._args: unknown[]) => undefined);
jest.mock('@/backend/services/enduringAgents', () => ({
  listPersonaFlowDispatches: () => mockListDispatches(),
  putPersonaFlowDispatchAside: (...args: unknown[]) => mockPutAside(...args),
  getPersona: (personaId: string) => mockGetPersona(personaId),
  getPersonaDeletionTombstone: (personaId: string) =>
    mockGetPersonaDeletionTombstone(personaId),
}));
jest.mock('@/backend/services/enduringAgents/store', () => ({
  listPersonaActivities: (...args: unknown[]) => mockListPersonaActivities(...args),
  listPersonas: async () => [],
  getPersona: (personaId: string) => mockGetPersona(personaId),
  getPersonaDeletionTombstone: (personaId: string) => mockGetPersonaDeletionTombstone(personaId),
}));
type RecoveredTranscriptMock = {
  messages: SharedState['messages'];
  source: 'snapshot' | 'durable-log';
};
const mockRecoverConversationTranscript = jest.fn<Promise<RecoveredTranscriptMock>, [SharedState]>(async (state) => ({
  messages: (state.messages ?? []).filter(message => message.role !== 'system') as SharedState['messages'],
  source: 'snapshot' as const,
}));
const mockReplaceConversationTranscript = jest.fn(async (
  state: SharedState,
  messages: SharedState['messages'],
) => {
  state.messages = messages;
  stored[`conversations/${state.conversationId}`] = state;
});
jest.mock('@/backend/execution/flow/conversationLog', () => ({
  recoverMessagesFromLog: jest.fn(),
  recoverConversationTranscript: (...args: [SharedState]) => mockRecoverConversationTranscript(...args),
  replaceConversationTranscript: (...args: [SharedState, SharedState['messages']]) =>
    mockReplaceConversationTranscript(...args),
  warmConversationSequence: jest.fn(async () => undefined),
  currentSequence: () => 0,
}));
jest.mock('@/backend/services/runResources', () => ({
  listRunResources: jest.fn(async () => []),
}));
jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({
  persistConversationSummary: jest.fn(),
  persistConversationSummaryStrict: jest.fn(),
}));

// In-memory storage backing the route's loadItem/saveItem.
const stored: Record<string, SharedState> = {};
jest.mock('@/utils/storage/backend', () => ({
  // The running-conversation save path (#1284) writes through persistConversationState.
  assertSafeCollectionId: jest.fn(),
  loadItem: jest.fn(async (key: string) => stored[key]),
  withConversationSnapshot: async (id: string, consume: (state: SharedState | undefined, token: unknown) => Promise<unknown>) =>
    jest.requireActual('@/backend/execution/flow/conversationLogReadAdmission')
      .withConversationLogReadAdmission(100, async (token: unknown) => consume(stored[`conversations/${id}`], token)),
  saveItem: jest.fn(async (key: string, value: SharedState) => {
    stored[key] = value;
  }),
  loadCollectionItem: jest.fn(async (collection: string, id: string) => stored[`${collection}/${id}`]),
}));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  openWholeConversationIndex: async () => ({ get: () => undefined, helpersOf: () => [], ids: () => [] }),
  touchConversationsInIndex: () => 1,
  chatVersionsOf: (id: string) => [id],
}));
jest.mock('@/backend/execution/flow/conversationTrash', () => ({
  putConversationsInTrash: jest.fn(async (ids: string[], _deletedAt: number, atRest: Promise<unknown>) => {
    for (const id of ids) void atRest.then(() => withConversationExecutionLock(id, async () => { delete stored[`conversations/${id}`]; }));
  }),
  undoFailedDeletion: jest.fn(async () => undefined),
}));

import {
  DELETE,
  GET,
  PATCH,
} from '@/app/v1/chat/conversations/[conversationId]/route';
import { GET as GET_MESSAGES } from '@/app/v1/chat/conversations/[conversationId]/messages/route';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { registerPendingQuestion, clearPendingQuestions } from '@/backend/services/questionRegistry';
import { registerPendingElicitation, clearPendingElicitations } from '@/backend/services/mcp/elicitationRegistry';
import { waitForLiveToolDecision } from '@/backend/execution/flow/toolApprovalGate';
import { clearPendingApprovals, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { approvalLevelNow } from '@/backend/execution/flow/approvalSetting';
import { registerCancellableRun } from '@/backend/execution/flow/cancellationCoordinator';
import { saveItem as mockedSaveItem } from '@/utils/storage/backend';

function seedConversation(id: string, status: SharedState['status']) {
  stored[`conversations/${id}`] = {
    conversationId: id,
    title: 'Test',
    flowId: 'flow-1',
    trackingInfo: { executionId: 'e1', startTime: 1, nodeExecutionTracker: [] },
    messages: [],
    status,
    createdAt: 1,
    updatedAt: 1,
  } as SharedState;
}

function patchRequest(body: unknown) {
  return makeLocalRequest({ body });
}

function strictPersonaPatchRequest(
  headers: Record<string, string> = {},
) {
  return new NextRequest('http://localhost/v1/chat/conversations/conv', {
    method: 'PATCH',
    headers: {
      host: 'localhost',
      origin: 'http://localhost',
      'content-type': 'application/json',
      ...ownerFixture?.headers,
      ...headers,
    },
    body: JSON.stringify({ personaTargetId: 'persona-target' }),
  });
}

async function patchFlow(conversationId: string) {
  const res = await PATCH(patchRequest({ flowId: 'flow-2' }), {
    params: Promise.resolve({ conversationId }),
  });
  expect(res.status).toBe(200);
  return res.json();
}

describe('PATCH of "Require tool approvals" while a run goes on (#1284, R8)', () => {
  /** A run of the conversation as runFlow starts one: registered, and holding the conversation. */
  const holdRun = async (conversationId: string) => {
    const registration = await registerCancellableRun({ conversationId });
    let release!: () => void;
    const held = withConversationExecutionLock(conversationId, () => new Promise<void>((resolve) => { release = resolve; }))
      .finally(() => registration.release());
    return { release: () => release(), held };
  };
  const live = (conversationId: string): SharedState => {
    seedConversation(conversationId, 'running');
    const state = structuredClone(stored[`conversations/${conversationId}`]);
    state.requireApproval = false;
    getConversationStates().set(conversationId, state);
    return state;
  };

  it('saves into the running conversation at once instead of after the run', async () => {
    const conversationId = 'conv-patch-during-run';
    const state = live(conversationId);
    const run = await holdRun(conversationId);
    try {
      const res = await PATCH(patchRequest({ requireApproval: true }), { params: Promise.resolve({ conversationId }) });

      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ id: conversationId, status: 'running' });
      expect(state.requireApproval).toBe(true);
      expect(stored[`conversations/${conversationId}`].requireApproval).toBe(true);
    } finally {
      run.release();
      await run.held;
      getConversationStates().delete(conversationId);
    }
  });

  it('asks while the change is being saved, and puts the old value back when the save fails', async () => {
    const conversationId = 'conv-patch-fails';
    const state = live(conversationId);
    const run = await holdRun(conversationId);
    let finishSave!: (error?: Error) => void;
    jest.mocked(mockedSaveItem).mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
      finishSave = (error) => (error ? reject(error) : resolve());
    }));
    try {
      state.requireApproval = true; // the box was ticked before
      const patching = PATCH(patchRequest({ requireApproval: false }), { params: Promise.resolve({ conversationId }) });
      // A PATCH that answers without saving ends the wait too, and fails below.
      await Promise.race([waitUntil(() => Boolean(finishSave), { waitingFor: 'the save to start' }), patching]);
      // Not saved yet: the next batch still asks.
      expect(approvalLevelNow(conversationId, 'never')).toBe('ask');
      finishSave(new Error('disk full'));
      const res = await patching;

      expect(res.status).toBe(500);
      expect(state.requireApproval).toBe(true);
      expect(approvalLevelNow(conversationId, 'never')).toBe('ask');
    } finally {
      run.release();
      await run.held;
      getConversationStates().delete(conversationId);
    }
  });
});

describe('PATCH /v1/chat/conversations/:id status pass-through', () => {
  it('names the calls waiting for a person, so a reopened chat can ask again', async () => {
    const conversationId = 'conv-waiting';
    const calls = [{ id: 'call-1', type: 'function', function: { name: 'write_it', arguments: '{}' } }];
    seedConversation(conversationId, 'awaiting_tool_approval');
    stored[`conversations/${conversationId}`].pendingToolCalls = calls as SharedState['pendingToolCalls'];
    const read = async () => (await GET(new NextRequest(`http://localhost/v1/chat/conversations/${conversationId}`, {
      headers: { host: 'localhost', origin: 'http://localhost' },
    }), { params: Promise.resolve({ conversationId }) })).json();

    expect((await read()).pendingToolCalls).toEqual(calls);

    // Calls left over in a finished run are not an open question.
    stored[`conversations/${conversationId}`].status = 'completed';
    expect((await read()).pendingToolCalls).toBeUndefined();
  });

  beforeEach(async () => {
    for (const key of Object.keys(stored)) delete stored[key];
    FlowExecutor.conversationStates.clear();
    jest.spyOn(executionEventBus, 'emit').mockImplementation((_id, raw) => Object.assign({ seq: 1 }, raw) as ExecutionEvent);
    mockPersonaDeleted = false;
    mockGetPersona.mockClear();
    mockGetPersonaDeletionTombstone.mockClear();
    mockListPersonaActivities.mockReset().mockResolvedValue([]);
    mockRecoverConversationTranscript.mockClear();
    mockRecoverConversationTranscript.mockImplementation(async (state: SharedState) => ({
      messages: (state.messages ?? []).filter(message => message.role !== 'system') as SharedState['messages'],
      source: 'snapshot' as const,
    }));
    privateFixture = await installPrivateProfileFixture(metadata => { Object.assign(stored, { encryption_key: metadata }); });
  });

  it('hydrates only currently owned input mailboxes and removes cancelled prompts on the next read', async () => {
    const conversationId = 'conv-pending-inputs';
    seedConversation(conversationId, 'running');
    const question = registerPendingQuestion(conversationId, 'live-question', [{ prompt: 'Pick', options: ['A'], custom: false }]);
    const elicitation = registerPendingElicitation('live-form', {
      conversationId, message: 'Information', requestedSchema: { type: 'object', properties: {} },
    });
    const sibling = registerPendingElicitation('sibling-form', {
      conversationId: 'conv-pending-sibling', message: 'Other conversation', requestedSchema: { type: 'object', properties: {} },
    });
    const read = async () => (await GET(new NextRequest(`http://localhost/v1/chat/conversations/${conversationId}`, {
      headers: { host: 'localhost', origin: 'http://localhost' },
    }), { params: Promise.resolve({ conversationId }) })).json();
    try {
      const live = await read();
      expect(live.pendingInputs).toEqual({
        nextSeq: expect.any(Number),
        questions: [expect.objectContaining({ questionId: 'live-question' })],
        elicitations: [expect.objectContaining({ elicitationId: 'live-form' })],
      });
      clearPendingQuestions(conversationId); clearPendingElicitations(conversationId);
      await Promise.all([question, elicitation]);
      const cancelled = await read();
      expect(cancelled.pendingInputs.questions).toEqual([]);
      expect(cancelled.pendingInputs.elicitations).toEqual([]);
    } finally {
      clearPendingQuestions(conversationId); clearPendingElicitations(conversationId); clearPendingElicitations('conv-pending-sibling');
      await Promise.all([question, elicitation, sibling]);
    }
  });

  it.each(['completed', 'error', 'capped'] as const)('does not restore orphaned input cards after a %s run', async (status) => {
    const conversationId = 'conv-orphan-inputs';
    seedConversation(conversationId, status);
    const question = registerPendingQuestion(conversationId, 'orphan-question', [{ prompt: 'Pick', options: ['A'], custom: false }]);
    const form = registerPendingElicitation('orphan-form', {
      conversationId, message: 'Pick', requestedSchema: { type: 'object', properties: {} },
    });
    try {
      const response = await GET(new NextRequest(`http://localhost/v1/chat/conversations/${conversationId}`, {
        headers: { host: 'localhost', origin: 'http://localhost' },
      }), { params: Promise.resolve({ conversationId }) });
      expect(response.status).toBe(200);
      expect((await response.json()).pendingInputs).toEqual({ nextSeq: expect.any(Number), questions: [], elicitations: [] });
    } finally {
      clearPendingQuestions(conversationId); clearPendingElicitations(conversationId);
      await Promise.all([question, form]);
    }
  });

  it('shows the approvals of a chat and of its helpers together after a restart', async () => {
    const conversationId = 'conv-parked-calls';
    const call = (id: string) => ({ id, type: 'function' as const, function: { name: id, arguments: '{}' } });
    const approval = (id: string, helper?: { conversationId: string; askedIn: string }) => ({
      kind: 'approval' as const, id, toolCallId: id, toolCall: call(id), text: id, askedAt: 1, askedBy: { kind: 'model' as const }, ...(helper ? { helper } : {}),
    });
    seedConversation(conversationId, 'awaiting_tool_approval');
    Object.assign(stored[`conversations/${conversationId}`] as SharedState, {
      pendingToolCalls: [call('own')],
      pendingInputs: [approval('own'), approval('helpers', { conversationId: 'helper', askedIn: 'helper' })],
    });
    const response = await GET(new NextRequest(`http://localhost/v1/chat/conversations/${conversationId}`, {
      headers: { host: 'localhost', origin: 'http://localhost' },
    }), { params: Promise.resolve({ conversationId }) });
    expect((await response.json()).pendingToolCalls).toEqual([call('own'), call('helpers')]);
  });

  it.each(['running', 'completed'] as const)('brings back the card of a tool call an agent or team waits on in a %s chat, and drops it once answered (#1284, #1965)', async (status) => {
    const conversationId = 'conv-live-tool';
    seedConversation(conversationId, status);
    const decision = waitForLiveToolDecision(conversationId, { id: 'sdk-1', type: 'function', function: { name: 'send_email', arguments: '{"to":"a@b.c"}' } });
    const read = async () => (await GET(new NextRequest(`http://localhost/v1/chat/conversations/${conversationId}`, {
      headers: { host: 'localhost', origin: 'http://localhost' },
    }), { params: Promise.resolve({ conversationId }) })).json();
    try {
      expect((await read()).pendingInputs.toolCalls).toEqual([
        { id: 'sdk-1', type: 'function', function: { name: 'send_email', arguments: '{"to":"a@b.c"}' } },
      ]);
      resolvePendingApproval(conversationId, 'sdk-1', { approved: true });
      await expect(decision).resolves.toEqual({ approved: true });
      expect((await read()).pendingInputs.toolCalls).toBeUndefined();
    } finally {
      clearPendingApprovals(conversationId);
    }
  });

  it('answers the newest messages a chat shows and how many there are', async () => {
    seedConversation('conv-fast', 'completed');
    stored['conversations/conv-fast'].messages = [
      { id: 'system-1', role: 'system', content: 'model plumbing' },
      { id: 'message-1', role: 'user', content: 'first' },
      { id: 'message-2', role: 'assistant', content: 'second' },
      { id: 'message-3', role: 'user', content: 'third' },
    ] as SharedState['messages'];
    const response = await GET(new NextRequest(
      'http://localhost/v1/chat/conversations/conv-fast?compactToolPayloads=1&messageLimit=2',
      { headers: { host: 'localhost', origin: 'http://localhost' } },
    ), {
      params: Promise.resolve({ conversationId: 'conv-fast' }),
    });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.messages.map((message: { id: string }) => message.id)).toEqual(['message-2', 'message-3']);
    expect(body.transcriptWindow).toEqual({
      truncated: true,
      loadedCount: 2,
      totalCount: 3,
      source: 'snapshot',
    });
  });

  it.each([['abc', 600], ['0', 1], ['550', 550]])('answers messageLimit=%s with %i of 600 messages', async (limit, count) => {
    seedConversation('conv-limit', 'completed');
    stored['conversations/conv-limit'].messages = Array.from({ length: 600 }, (_, index) =>
      ({ id: `message-${index}`, role: 'user', content: 'text', timestamp: index })) as SharedState['messages'];
    const response = await GET(new NextRequest(
      `http://localhost/v1/chat/conversations/conv-limit?messageLimit=${limit}`,
      { headers: { host: 'localhost', origin: 'http://localhost' } },
    ), { params: Promise.resolve({ conversationId: 'conv-limit' }) });
    expect((await response.json()).messages).toHaveLength(count);
  });

  it('returns a message page around an exact message id', async () => {
    seedConversation('conv-pages', 'completed');
    stored['conversations/conv-pages'].messages = Array.from({ length: 7 }, (_, index) => ({
      id: `message-${index}`,
      role: index % 2 === 0 ? 'user' : 'assistant',
      content: `text-${index}`,
      timestamp: index,
    })) as SharedState['messages'];

    const response = await GET_MESSAGES(new NextRequest(
      'http://localhost/v1/chat/conversations/conv-pages/messages?around=message-3&limit=3',
      { headers: { host: 'localhost', origin: 'http://localhost' } },
    ), { params: Promise.resolve({ conversationId: 'conv-pages' }) });

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.messages.map((message: { id: string }) => message.id)).toEqual(['message-2', 'message-3', 'message-4']);
    expect(body).toMatchObject({ totalCount: 7, hasMoreBefore: true, hasMoreAfter: true });
  });

  it('returns the answer written so far while a chat is running', async () => {
    seedConversation('conv-open', 'running');
    const live = stored['conversations/conv-open'];
    live.messages = [{ id: 'message-1', role: 'user', content: 'question', timestamp: 1 }] as SharedState['messages'];
    live.openMessage = { id: 'answer-1', role: 'assistant', content: 'Still writing', timestamp: 2 };
    FlowExecutor.conversationStates.set('conv-open', live);

    const response = await GET(new NextRequest(
      'http://localhost/v1/chat/conversations/conv-open?messageLimit=2',
      { headers: { host: 'localhost', origin: 'http://localhost' } },
    ), { params: Promise.resolve({ conversationId: 'conv-open' }) });
    expect(await response.json()).toMatchObject({
      openMessage: { id: 'answer-1', content: 'Still writing' },
    });
  });

  it('reports terminal output tied to the completed run and leaves legacy snapshots without provenance', async () => {
    seedConversation('conv-output', 'completed');
    const state = stored['conversations/conv-output'];
    state.lastResponse = 'The final answer.';
    state.recovery = { version: 1, runId: 'run-output', attemptId: 'attempt', attempt: 1,
      classification: 'completed', startedAt: 1, updatedAt: 2, terminalAt: 2 };
    const read = async () => (await GET(new NextRequest('http://localhost/v1/chat/conversations/conv-output', {
      headers: { host: 'localhost', origin: 'http://localhost' },
    }), {
      params: Promise.resolve({ conversationId: 'conv-output' }),
    })).json();
    const body = await read();
    expect(body.messageProvenanceVersion).toBeUndefined();
    expect(body.terminalResponse).toEqual({ version: 1, runId: 'run-output', content: 'The final answer.' });
    for (const classification of ['cancelled', 'running', 'retryable_failure'] as const) {
      state.recovery!.classification = classification;
      expect((await read()).terminalResponse).toBeUndefined();
    }
    state.recovery!.classification = 'completed';
    state.logicalRunId = 'different-run';
    expect((await read()).terminalResponse).toBeUndefined();
    state.logicalRunId = 'run-output';
    state.status = 'capped';
    state.recovery!.classification = 'capped';
    expect((await read()).terminalResponse).toEqual({ version: 1, runId: 'run-output', content: 'The final answer.' });
    state.status = 'running';
    expect((await read()).terminalResponse).toBeUndefined();
  });

  it('does not report a never-run conversation as completed when its flow changes', async () => {
    seedConversation('conv-fresh', undefined);
    const summary = await patchFlow('conv-fresh');
    expect(summary.flowId).toBe('flow-2');
    expect(summary.status).toBeUndefined();
  });

  it('preserves a real terminal status', async () => {
    seedConversation('conv-done', 'completed');
    expect((await patchFlow('conv-done')).status).toBe('completed');

    seedConversation('conv-err', 'error');
    expect((await patchFlow('conv-err')).status).toBe('error');
  });

  it('gives a chat of a Persona to an agent, and remembers who answered in it', async () => {
    seedConversation('conv-persona', 'completed');
    stored['conversations/conv-persona'].personaAttribution = {
      personaId: 'persona-1',
      activityId: 'activity-1',
      behaviorRevisionId: 'revision-1',
    };

    const response = await PATCH(patchRequest({ flowId: 'flow-2' }), {
      params: Promise.resolve({ conversationId: 'conv-persona' }),
    });

    expect(response.status).toBe(200);
    expect(stored['conversations/conv-persona']).toMatchObject({ flowId: 'flow-2', memoryAgents: ['persona-1'] });
    expect(stored['conversations/conv-persona'].personaAttribution).toBeUndefined();
  });

  it('re-reads an anonymized draft after waiting and preserves its archive on rename', async () => {
    const id = 'conv-persona-draft-race';
    seedConversation(id, undefined);
    stored[`conversations/${id}`].flowId = '';
    stored[`conversations/${id}`].personaTargetId = 'persona-target';

    let release!: () => void;
    let entered!: () => void;
    const enteredLock = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const anonymization = withConversationExecutionLock(id, async () => {
      entered();
      await gate;
      const archived = { ...stored[`conversations/${id}`], personaArchived: true as const };
      delete archived.personaTargetId;
      stored[`conversations/${id}`] = archived;
    });
    await enteredLock;

    const patch = PATCH(patchRequest({ title: 'Renamed archive' }), {
      params: Promise.resolve({ conversationId: id }),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    release();
    await anonymization;

    const response = await patch;
    expect(response.status).toBe(200);
    expect(stored[`conversations/${id}`]).toMatchObject({
      title: 'Renamed archive',
      personaArchived: true,
    });
    expect(stored[`conversations/${id}`]).not.toHaveProperty('personaTargetId');
  });

  it('keeps Persona-target PATCH direct-loopback-only and rejects forwarding metadata', async () => {
    const previousMode = process.env.FLUJO_EXPOSURE_MODE;
    process.env.FLUJO_EXPOSURE_MODE = 'localhost';
    try {
      seedConversation('conv-direct-persona', undefined);
      const direct = await PATCH(strictPersonaPatchRequest(), {
        params: Promise.resolve({ conversationId: 'conv-direct-persona' }),
      });
      expect(direct.status).toBe(200);
      expect(stored['conversations/conv-direct-persona']).toMatchObject({
        flowId: '',
        personaTargetId: 'persona-target',
      });

      for (const header of [
        'forwarded',
        'x-forwarded-for',
        'x-forwarded-host',
        'x-forwarded-proto',
        'x-real-ip',
      ]) {
        const id = `conv-forwarded-${header}`;
        seedConversation(id, undefined);
        const response = await PATCH(strictPersonaPatchRequest({ [header]: 'for=203.0.113.10' }), {
          params: Promise.resolve({ conversationId: id }),
        });
        expect(response.status).toBe(403);
        expect(stored[`conversations/${id}`]).toMatchObject({ flowId: 'flow-1' });
        expect(stored[`conversations/${id}`]).not.toHaveProperty('personaTargetId');
      }
    } finally {
      if (previousMode === undefined) delete process.env.FLUJO_EXPOSURE_MODE;
      else process.env.FLUJO_EXPOSURE_MODE = previousMode;
    }
  });

  it.each([
    ['network exposure', 'network', { host: 'localhost', origin: 'http://localhost' }],
    ['public exposure', 'public', { host: 'localhost', origin: 'http://localhost' }],
    ['non-loopback Host', 'localhost', { host: 'flujo.example.com', origin: 'http://localhost' }],
    ['cross-origin Origin', 'localhost', { host: 'localhost', origin: 'https://attacker.example' }],
    ['malformed Origin', 'localhost', { host: 'localhost', origin: 'not a URL' }],
  ])('rejects Persona-target PATCH for %s', async (_label, mode, headers) => {
    const previousMode = process.env.FLUJO_EXPOSURE_MODE;
    process.env.FLUJO_EXPOSURE_MODE = mode;
    if (mode === 'network' || mode === 'public') ownerFixture = await installOwnerFixture(privateFixture.root);
    const id = `conv-rejected-${mode}-${headers.host}`;
    seedConversation(id, undefined);
    try {
      const response = await PATCH(strictPersonaPatchRequest(headers), {
        params: Promise.resolve({ conversationId: id }),
      });
      expect(response.status).toBe(403);
      expect(stored[`conversations/${id}`]).toMatchObject({ flowId: 'flow-1' });
      expect(stored[`conversations/${id}`]).not.toHaveProperty('personaTargetId');
    } finally {
      if (previousMode === undefined) delete process.env.FLUJO_EXPOSURE_MODE;
      else process.env.FLUJO_EXPOSURE_MODE = previousMode;
    }
  });

  it('revalidates deletion after waiting before converting a Flow draft to a Persona', async () => {
    const id = 'conv-flow-to-deleted-persona';
    seedConversation(id, undefined);

    let release!: () => void;
    let entered!: () => void;
    const enteredLock = new Promise<void>((resolve) => { entered = resolve; });
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const deletion = withConversationExecutionLock(id, async () => {
      entered();
      await gate;
    });
    await enteredLock;

    const patch = PATCH(patchRequest({ personaTargetId: 'persona-target' }), {
      params: Promise.resolve({ conversationId: id }),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    mockPersonaDeleted = true;
    release();
    await deletion;

    const response = await patch;
    expect(response.status).toBe(409);
    expect(stored[`conversations/${id}`]).toMatchObject({ flowId: 'flow-1' });
    expect(stored[`conversations/${id}`]).not.toHaveProperty('personaTargetId');
  });

  it('re-reads ownership after a paused Persona-target PATCH before deleting the resulting draft', async () => {
    const id = 'conv-delete-target-race';
    seedConversation(id, undefined);
    let lookupStarted!: () => void;
    let releaseLookup!: () => void;
    const startedLookup = new Promise<void>((resolve) => { lookupStarted = resolve; });
    const lookupGate = new Promise<void>((resolve) => { releaseLookup = resolve; });
    mockGetPersona.mockImplementationOnce(async () => {
      lookupStarted();
      await lookupGate;
      return {
        id: 'persona-target',
        provisioningState: 'ready',
        lifecycleState: 'idle',
      };
    });

    const patch = PATCH(patchRequest({ personaTargetId: 'persona-target' }), {
      params: Promise.resolve({ conversationId: id }),
    });
    await startedLookup;
    const deletion = DELETE(makeLocalRequest(), {
      params: Promise.resolve({ conversationId: id }),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    releaseLookup();

    expect((await patch).status).toBe(200);
    const deleteResponse = await deletion;
    expect(deleteResponse.status).toBe(204);
    await waitUntil(() => stored[`conversations/${id}`] === undefined);
  });

  it('does not show the chat of a Persona to another computer, and deletes it here', async () => {
    seedConversation('conv-persona', 'completed');
    stored['conversations/conv-persona'].personaAttribution = {
      personaId: 'persona-1',
      activityId: 'activity-1',
      behaviorRevisionId: 'revision-1',
    };

    const previousMode = process.env.FLUJO_EXPOSURE_MODE;
    process.env.FLUJO_EXPOSURE_MODE = 'public';
    ownerFixture = await installOwnerFixture(privateFixture.root);
    try {
      const getResponse = await GET(new NextRequest(
        'https://flujo.example.com/v1/chat/conversations/conv-persona',
        { headers: { host: 'flujo.example.com', ...ownerFixture.headers } },
      ), {
        params: Promise.resolve({ conversationId: 'conv-persona' }),
      });
      expect(getResponse.status).toBe(403);
    } finally {
      if (previousMode === undefined) delete process.env.FLUJO_EXPOSURE_MODE;
      else process.env.FLUJO_EXPOSURE_MODE = previousMode;
    }

    const deleteResponse = await DELETE(makeLocalRequest(), {
      params: Promise.resolve({ conversationId: 'conv-persona' }),
    });
    expect(deleteResponse.status).toBe(204);
    await waitUntil(() => stored['conversations/conv-persona'] === undefined);
  });

  it('ends what a Persona does or still has to do in this chat, and only that, before the chat goes', async () => {
    const id = 'conv-persona-works';
    seedConversation(id, 'running');
    stored[`conversations/${id}`].personaTargetId = 'persona-1';
    FlowExecutor.conversationStates.set(id, { ...stored[`conversations/${id}`], isCancelled: true });
    mockListDispatches.mockResolvedValueOnce([
      { id: 'running', state: 'running', outcome: { conversationId: id } },
      { id: 'queued', state: 'queued', flowInput: { conversationId: id } },
      { id: 'finished', state: 'completed', outcome: { conversationId: id } },
      { id: 'elsewhere', state: 'running', outcome: { conversationId: 'another-chat' } },
    ]);
    mockPutAside.mockImplementation(async () => { expect(stored[`conversations/${id}`]).toBeDefined(); });

    const response = await DELETE(makeLocalRequest(), { params: Promise.resolve({ conversationId: id }) });
    expect(response.status).toBe(204);
    expect(mockPutAside.mock.calls.map(([work]) => (work as { dispatchId: string }).dispatchId)).toEqual(['running', 'queued']);
    await waitUntil(() => stored[`conversations/${id}`] === undefined);
  });

  it('deletes a terminal Persona conversation after lifecycle verification', async () => {
    const id = 'conv-persona-terminal';
    seedConversation(id, 'error');
    stored[`conversations/${id}`].flowId = '';
    stored[`conversations/${id}`].personaTargetId = 'persona-1';
    mockListPersonaActivities.mockResolvedValueOnce([{
      id: 'activity-terminal',
      personaId: 'persona-1',
      conversationId: id,
      status: 'error',
    }]);

    const response = await DELETE(makeLocalRequest(), {
      params: Promise.resolve({ conversationId: id }),
    });

    expect(response.status).toBe(204);
    await waitUntil(() => stored[`conversations/${id}`] === undefined);
  });

});

