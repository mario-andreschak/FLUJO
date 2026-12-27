import type { SharedState } from '@/backend/execution/flow/types';
import { NextRequest } from 'next/server';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));
jest.mock('@/utils/http/localRequest', () => ({ assertLocalRequest: jest.fn(() => null) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({ FlowExecutor: { conversationStates: new Map() } }));
const loadConversationState = jest.fn(async (conversationId: string) => ({ conversationId, status: 'running', messages: [] } as unknown as SharedState));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: (id: string) => loadConversationState(id) }));
jest.mock('@/backend/execution/flow/toolApprovalRegistry', () => ({ resolvePendingApproval: jest.fn(() => false), listPendingToolCalls: jest.fn(() => []) }));
jest.mock('@/backend/execution/flow/toolCancelRegistry', () => ({ cancelToolCall: jest.fn(() => false) }));
jest.mock('@/backend/execution/flow/resumeAfterApproval', () => ({ applyApprovalDecision: jest.fn() }));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn() }));
jest.mock('@/app/v1/chat/completions/chatCompletionService', () => ({ processChatCompletion: jest.fn() }));
jest.mock('@/backend/services/flow/index', () => ({ flowService: { getFlow: jest.fn() } }));
jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({ resumePersonaFlowDispatch: jest.fn() }));
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({ executionEventBus: { emitterFor: () => jest.fn() } }));

import { POST } from '@/app/v1/chat/conversations/[conversationId]/respond/route';
import { registerPendingQuestion, clearPendingQuestions, listPendingQuestions } from '@/backend/services/questionRegistry';
import { registerPendingElicitation, clearAllElicitations, listPendingElicitations, resolveElicitation } from '@/backend/services/mcp/elicitationRegistry';
import { resumePersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';

async function respond(conversationId: string, body: unknown) {
  return POST(new NextRequest(`http://localhost/v1/chat/conversations/${conversationId}/respond`, {
    method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { params: Promise.resolve({ conversationId }) });
}
afterEach(() => { clearPendingQuestions('input-one'); clearAllElicitations(); });

it('hands the answer to a restarted Persona through the Activity that owns its chat, once', async () => {
  const chat = {
    conversationId: 'input-one', status: 'awaiting_tool_approval',
    personaAttribution: { personaId: 'persona-1', activityId: 'activity-1', behaviorRevisionId: 'revision-1' },
    messages: [{ id: 'ask', role: 'assistant', content: '', tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'question', arguments: '{}' } }] }],
    pendingInputs: [{ id: 'question-1', kind: 'question', toolCallId: 'call-1', askedAt: 1, askedBy: { kind: 'persona', personaId: 'persona-1' }, text: 'Pick',
      questions: [{ prompt: 'Pick', options: ['A'], custom: false }] }],
  } as unknown as SharedState;
  loadConversationState.mockResolvedValue(chat);
  let goesOn: unknown;
  jest.mocked(resumePersonaFlowDispatch).mockImplementation(async (input) => {
    goesOn = await input.prepare?.({ installExecutionAuthority: (state: SharedState) => {
      state.executionAuthority = { assertCurrent: async () => undefined, commitWhileCurrent: (commit: () => Promise<unknown>) => commit() } as SharedState['executionAuthority'];
    } } as never);
    Object.assign(chat, { status: 'running', pendingInputs: undefined });
    return { id: 'dispatch-1', state: 'running' } as never;
  });
  try {
    const body = { action: 'question-answer', questionId: 'question-1', answers: [['A']] };
    const [first, second] = [await respond('input-one', body), await respond('input-one', body)];
    expect([first.status, second.status]).toEqual([200, 200]);
    expect((await second.json()).answer).toEqual((await first.json()).answer);
    expect(goesOn).toBe('resume');
    expect(resumePersonaFlowDispatch).toHaveBeenCalledTimes(1);
    expect(resumePersonaFlowDispatch).toHaveBeenCalledWith(expect.objectContaining({
      personaId: 'persona-1', activityId: 'activity-1', behaviorRevisionId: 'revision-1', conversationId: 'input-one',
    }));
    expect(chat.messages.slice(1)).toEqual([expect.objectContaining({ role: 'tool', tool_call_id: 'call-1', content: expect.stringContaining('"Pick" = "A"') })]);
  } finally {
    loadConversationState.mockImplementation(async (conversationId: string) => ({ conversationId, status: 'running', messages: [] } as unknown as SharedState));
  }
});

it('says that a chat whose run is gone still waits while one of its questions is open', async () => {
  const question = (id: string) => ({ id, kind: 'question', toolCallId: `call-${id}`, askedAt: 1, askedBy: { kind: 'chat' }, text: 'Pick', questions: [{ prompt: 'Pick', options: ['A'], custom: false }] });
  const chat = { conversationId: 'input-one', status: 'awaiting_tool_approval', messages: [], pendingInputs: [question('first'), question('second')] } as unknown as SharedState;
  loadConversationState.mockResolvedValue(chat);
  try {
    const answer = async (questionId: string) => (await respond('input-one', { action: 'question-answer', questionId, answers: [['A']] })).json();
    await expect(answer('first')).resolves.toMatchObject({ status: 'awaiting_tool_approval', answer: { inputId: 'first' } });
    chat.pendingInputAnswers = [];
    chat.isCancelled = true;
    await expect(answer('second')).resolves.toMatchObject({ status: 'running', answer: { inputId: 'second' } });
  } finally {
    loadConversationState.mockImplementation(async (conversationId: string) => ({ conversationId, status: 'running', messages: [] } as unknown as SharedState));
  }
});

it('gives the first answer again to a late one, and says that the chat is finished', async () => {
  const first = { inputId: 'first', kind: 'question', action: 'answer', value: [['A']], answeredAt: 1 };
  loadConversationState.mockResolvedValue({ conversationId: 'input-one', status: 'completed', messages: [], pendingInputAnswers: [first] } as unknown as SharedState);
  try {
    const late = await respond('input-one', { action: 'question-answer', questionId: 'first', answers: [['B']] });
    expect(late.status).toBe(200);
    await expect(late.json()).resolves.toMatchObject({ answer: { value: [['A']] }, repeat: true, chat_status: 'completed' });
  } finally {
    loadConversationState.mockImplementation(async (conversationId: string) => ({ conversationId, status: 'running', messages: [] } as unknown as SharedState));
  }
});

it.each(['completed', 'error', 'capped'] as const)('rejects orphaned inputs from a %s run without releasing its server', async (status) => {
  const question = registerPendingQuestion('input-one', 'orphan-question', [{ prompt: 'Pick', options: ['A'], custom: false }]);
  const form = registerPendingElicitation('orphan-form', {
    conversationId: 'input-one', message: 'Pick', requestedSchema: { type: 'object', properties: {} },
  });
  try {
    const terminal = { conversationId: 'input-one', status, messages: [] } as unknown as SharedState;
    loadConversationState.mockResolvedValue(terminal);
    for (const body of [
      { action: 'question-answer', questionId: 'orphan-question', answers: [['A']] },
      { action: 'question-decline', questionId: 'orphan-question' },
      { action: 'elicitation-submit', elicitationId: 'orphan-form', content: {} },
      { action: 'elicitation-cancel', elicitationId: 'orphan-form' },
    ]) {
      expect((await respond('input-one', body)).status).toBe(404);
    }
    expect(listPendingQuestions('input-one')).toHaveLength(1);
    expect(listPendingElicitations('input-one')).toHaveLength(1);
  } finally {
    loadConversationState.mockImplementation(async (conversationId: string) => ({ conversationId, status: 'running', messages: [] } as unknown as SharedState));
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
  const pending = registerPendingElicitation('form-1', { conversationId: 'input-one', message: 'Amount', requestedSchema: {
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
