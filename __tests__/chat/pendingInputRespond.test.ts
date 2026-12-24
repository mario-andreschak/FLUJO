import type { SharedState } from '@/backend/execution/flow/types';
import { NextRequest } from 'next/server';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));
jest.mock('@/utils/http/localRequest', () => ({ assertLocalRequest: jest.fn(() => null) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
const loadConversationState = jest.fn(async (conversationId: string): Promise<SharedState | undefined> => ({ conversationId, status: 'running', messages: [] } as unknown as SharedState));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: (id: string) => loadConversationState(id) }));
jest.mock('@/backend/execution/flow/toolApprovalRegistry', () => ({ resolvePendingApproval: jest.fn(() => false), listPendingToolCalls: jest.fn(() => []) }));
jest.mock('@/backend/execution/flow/toolCancelRegistry', () => ({ cancelToolCall: jest.fn(() => false) }));
jest.mock('@/backend/execution/flow/resumeAfterApproval', () => ({ applyApprovalDecision: jest.fn() }));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn() }));
jest.mock('@/backend/execution/flow/conversationLog', () => ({ appendRawForState: jest.fn() }));
jest.mock('@/backend/execution/flow/conversationExecutionLock', () => ({
  withConversationExecutionLock: async (_conversationId: string, work: () => Promise<unknown>) => work(),
}));
jest.mock('@/app/v1/chat/completions/chatCompletionService', () => ({ processChatCompletion: jest.fn() }));
jest.mock('@/backend/services/flow/index', () => ({ flowService: { getFlow: jest.fn() } }));
jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({ resumePersonaFlowDispatch: jest.fn() }));
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({ executionEventBus: { emitterFor: () => jest.fn() } }));

import { POST } from '@/app/v1/chat/conversations/[conversationId]/respond/route';
import { registerPendingQuestion, clearPendingQuestions, listPendingQuestions } from '@/backend/services/questionRegistry';
import { registerPendingElicitation, clearAllElicitations, listPendingElicitations, resolveElicitation } from '@/backend/services/mcp/elicitationRegistry';
import { processChatCompletion } from '@/app/v1/chat/completions/chatCompletionService';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import { resumePersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';

const questionInput = (id: string, toolCallId: string, askedBy: { kind: 'model' } | { kind: 'helper'; conversationId: string; helperId: string } = { kind: 'model' }) => ({
  id,
  kind: 'question' as const,
  toolCallId,
  askedAt: Date.now(),
  askedBy,
  text: 'Pick',
  questions: [{ prompt: 'Pick', options: ['A'], custom: false }],
});

function waitingState(pendingInputs: ReturnType<typeof questionInput>[], extra: Partial<SharedState> = {}): SharedState {
  return {
    conversationId: 'input-one',
    flowId: 'flow-one',
    flowSnapshot: { id: 'flow-one', name: 'Flow one', nodes: [], edges: [] },
    status: 'waiting',
    messages: [],
    pendingInputs,
    ...extra,
  } as unknown as SharedState;
}

async function respond(conversationId: string, body: unknown) {
  return POST(new NextRequest(`http://localhost/v1/chat/conversations/${conversationId}/respond`, {
    method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ conversationId }) });
}
beforeEach(() => {
  jest.clearAllMocks();
  loadConversationState.mockImplementation(async (conversationId: string) => ({
    conversationId, status: 'running', messages: [],
  } as unknown as SharedState));
  jest.mocked(processChatCompletion).mockResolvedValue(new Response(JSON.stringify({ status: 'completed' }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  }) as never);
});
afterEach(() => { clearPendingQuestions('input-one'); clearAllElicitations(); });

it('answers a restarted helper at the exact asking call and accepts the same answer only once', async () => {
  const state = waitingState([
    questionInput('helper-question', 'helper-call-7', { kind: 'helper', conversationId: 'input-one', helperId: 'helper-1' }),
  ], { subflowLane: { conversationId: 'input-one', parentNodeId: 'helper-1' } as SharedState['subflowLane'] });
  loadConversationState.mockResolvedValue(state);

  expect((await respond('input-one', {
    action: 'question-answer', questionId: 'helper-question', answers: [['A']],
  })).status).toBe(200);
  expect(state.messages).toEqual([expect.objectContaining({
    role: 'tool', tool_call_id: 'helper-call-7', content: expect.stringContaining('"Pick" = "A"'),
  })]);
  expect(jest.mocked(processChatCompletion)).toHaveBeenCalledTimes(1);

  expect((await respond('input-one', {
    action: 'question-answer', questionId: 'helper-question', answers: [['A']],
  })).status).toBe(200);
  expect(jest.mocked(processChatCompletion)).toHaveBeenCalledTimes(1);
  expect(state.pendingInputAnswers).toHaveLength(1);
});

it('answers a restarted Persona through its owning Activity dispatcher', async () => {
  const state = waitingState([questionInput('persona-question', 'persona-call')], {
    personaAttribution: { personaId: 'persona-1', activityId: 'activity-1', behaviorRevisionId: 'revision-1' },
  });
  loadConversationState.mockResolvedValue(state);
  jest.mocked(resumePersonaFlowDispatch).mockImplementation(async input => {
    await input.prepare?.({
      dispatch: { id: 'dispatch-1' },
      executionAuthority: {},
      installExecutionAuthority: jest.fn(),
    } as never);
    return { id: 'dispatch-1', state: 'completed', outcome: { status: 'completed' } } as never;
  });

  expect((await respond('input-one', {
    action: 'question-answer', questionId: 'persona-question', answers: [['A']],
  })).status).toBe(200);
  expect(jest.mocked(resumePersonaFlowDispatch)).toHaveBeenCalledWith(expect.objectContaining({
    personaId: 'persona-1',
    activityId: 'activity-1',
    behaviorRevisionId: 'revision-1',
    conversationId: 'input-one',
  }));
  expect(jest.mocked(processChatCompletion)).not.toHaveBeenCalled();
  expect(state.messages).toEqual([expect.objectContaining({ tool_call_id: 'persona-call' })]);
});

it('keeps two restarted questions separate and resumes only after both are answered', async () => {
  const state = waitingState([
    questionInput('question-a', 'call-a'),
    questionInput('question-b', 'call-b'),
  ]);
  loadConversationState.mockResolvedValue(state);

  const first = await respond('input-one', { action: 'question-answer', questionId: 'question-a', answers: [['A']] });
  expect(await first.json()).toMatchObject({ status: 'waiting', pendingInputs: [expect.objectContaining({ id: 'question-b' })] });
  expect(state.messages).toEqual([expect.objectContaining({ tool_call_id: 'call-a' })]);
  expect(jest.mocked(processChatCompletion)).not.toHaveBeenCalled();

  expect((await respond('input-one', {
    action: 'question-answer', questionId: 'question-b', answers: [['A']],
  })).status).toBe(200);
  expect(state.messages).toEqual([
    expect.objectContaining({ tool_call_id: 'call-a' }),
    expect.objectContaining({ tool_call_id: 'call-b' }),
  ]);
  expect(jest.mocked(processChatCompletion)).toHaveBeenCalledTimes(1);
});

it('runs an approved tool once when the same saved answer arrives twice', async () => {
  const toolCall = { id: 'approval-call', type: 'function' as const, function: { name: 'write', arguments: '{}' } };
  const state = waitingState([], {
    pendingInputs: [{
      id: toolCall.id,
      kind: 'approval',
      toolCallId: toolCall.id,
      askedAt: Date.now(),
      askedBy: { kind: 'model' },
      text: 'write',
      toolCall,
    }],
    pendingToolCalls: [toolCall],
  });
  const toolResult = { id: 'tool-result', role: 'tool' as const, tool_call_id: toolCall.id, content: 'done', timestamp: Date.now() };
  loadConversationState.mockResolvedValue(state);
  jest.mocked(applyApprovalDecision).mockImplementation(async current => {
    current.pendingToolCalls = undefined;
    current.status = 'running';
    current.messages.push(toolResult);
    return { outcome: 'ready', appendedMessages: [toolResult] };
  });

  expect((await respond('input-one', { action: 'approve', toolCallId: toolCall.id })).status).toBe(200);
  expect((await respond('input-one', { action: 'approve', toolCallId: toolCall.id })).status).toBe(200);
  expect(jest.mocked(applyApprovalDecision)).toHaveBeenCalledTimes(1);
  expect(jest.mocked(processChatCompletion)).toHaveBeenCalledTimes(1);
});

it.each([
  ['stopped', { conversationId: 'input-one', status: 'error', messages: [], pendingInputs: [] }],
  ['deleted', undefined],
] as const)('does not accept an answer after the waiting chat was %s', async (_reason, state) => {
  loadConversationState.mockResolvedValue(state as SharedState | undefined);
  expect((await respond('input-one', {
    action: 'question-answer', questionId: 'old-question', answers: [['A']],
  })).status).toBe(404);
  expect(jest.mocked(processChatCompletion)).not.toHaveBeenCalled();
});

it.each(['completed', 'error', 'capped'] as const)('rejects orphaned inputs from a %s run without releasing its server', async (status) => {
  const question = registerPendingQuestion('input-one', 'orphan-question', [{ prompt: 'Pick', options: ['A'], custom: false }]);
  const form = registerPendingElicitation('orphan-form', undefined, {
    conversationId: 'input-one', message: 'Pick', requestedSchema: { type: 'object', properties: {} },
  });
  try {
    const terminal = { conversationId: 'input-one', status, messages: [] } as unknown as SharedState;
    for (const body of [
      { action: 'question-answer', questionId: 'orphan-question', answers: [['A']] },
      { action: 'question-decline', questionId: 'orphan-question' },
      { action: 'elicitation-submit', elicitationId: 'orphan-form', content: {} },
      { action: 'elicitation-cancel', elicitationId: 'orphan-form' },
    ]) {
      loadConversationState.mockResolvedValueOnce(terminal);
      expect((await respond('input-one', body)).status).toBe(404);
    }
    expect(listPendingQuestions('input-one')).toHaveLength(1);
    expect(listPendingElicitations('input-one')).toHaveLength(1);
  } finally {
    clearPendingQuestions('input-one'); clearAllElicitations();
    await Promise.all([question, form]);
  }
});

it('validates the action-specific input ID even when an unrelated valid ID is supplied', async () => {
  expect((await respond('input-one', { action: 'question-answer', questionId: 7,
    toolCallId: 'unrelated', answers: [['A']] })).status).toBe(400);
  expect((await respond('input-one', { action: 'elicitation-cancel', elicitationId: {},
    toolCallId: 'unrelated' })).status).toBe(400);
});

it('returns 400 for invalid answers without clearing the request, then rejects the stale answer after completion', async () => {
  const pending = registerPendingQuestion('input-one', 'question-1', [{ prompt: 'Pick', options: ['A'], custom: false }]);
  expect((await respond('input-one', { action: 'question-answer', questionId: 'question-1', answers: [['A', 'B']] })).status).toBe(400);
  expect(listPendingQuestions('input-one')).toHaveLength(1);
  expect((await respond('input-two', { action: 'question-answer', questionId: 'question-1', answers: [['A']] })).status).toBe(404);
  expect((await respond('input-one', { action: 'question-answer', questionId: 'question-1', answers: [['A']] })).status).toBe(200);
  await expect(pending).resolves.toEqual({ action: 'answer', answers: [['A']] });
  expect((await respond('input-one', { action: 'question-answer', questionId: 'question-1', answers: [['A']] })).status).toBe(404);
});

it('checks schema and conversation ownership before releasing an elicitation or unbound authorization', async () => {
  const pending = registerPendingElicitation('form-1', undefined, { conversationId: 'input-one', message: 'Amount', requestedSchema: {
    type: 'object', properties: { amount: { type: 'integer', minimum: 1 } }, required: ['amount'],
  } });
  expect((await respond('input-one', { action: 'elicitation-submit', elicitationId: 'form-1', content: { amount: 0 } })).status).toBe(400);
  expect(listPendingElicitations('input-one')).toHaveLength(1);
  expect((await respond('input-two', { action: 'elicitation-cancel', elicitationId: 'form-1' })).status).toBe(404);
  expect((await respond('input-one', { action: 'elicitation-submit', elicitationId: 'form-1', content: { amount: 3 } })).status).toBe(200);
  await expect(pending).resolves.toEqual({ action: 'accept', content: { amount: 3 } });
  const authorization = registerPendingElicitation('authorization');
  expect((await respond('input-one', { action: 'elicitation-cancel', elicitationId: 'authorization' })).status).toBe(404);
  expect(resolveElicitation('authorization', { action: 'accept' })).toBe(true);
  await authorization;
});
