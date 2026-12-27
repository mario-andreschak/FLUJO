import type { SharedState } from '@/backend/execution/flow/types';

const mockPersistConversationState = jest.fn();
jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: (...args: unknown[]) => mockPersistConversationState(...args),
  persistConversationAtRest: (...args: unknown[]) => mockPersistConversationState(...args),
}));

import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { askQuestions } from '@/backend/execution/flow/handlers/runQuestionTool';
import { clearPendingQuestions, listPendingQuestions, resolvePendingQuestion } from '@/backend/services/questionRegistry';
import { waitUntil } from '../helpers/waitFor';

const conversationId = 'question-on-a-full-disk';

afterEach(() => {
  clearPendingQuestions(conversationId);
  getConversationStates().delete(conversationId);
});

it('keeps a question open when its chat cannot be saved, and saves it by itself once there is room', async () => {
  getConversationStates().set(conversationId, {
    conversationId, flowId: 'flow', status: 'running', trackingInfo: { executionId: 'run', startTime: 1, nodeExecutionTracker: [] },
    messages: [], title: 'Chat', createdAt: 1, updatedAt: 2, unattended: false,
  } as SharedState);
  const written: unknown[] = [];
  mockPersistConversationState.mockImplementation(async (_key: unknown, state: SharedState) => {
    if (mockPersistConversationState.mock.calls.length < 3) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    written.push(state.pendingInputs?.map(({ id }) => id));
  });

  const asked = askQuestions([{ prompt: 'Choose', options: ['A'], multiple: false }], { conversationId, questionId: 'question' });
  await waitUntil(() => written.length > 0);

  expect(written).toEqual([['question']]);
  expect(listPendingQuestions(conversationId)).toHaveLength(1);
  resolvePendingQuestion(conversationId, 'question', [['A']]);
  await expect(asked).resolves.toMatchObject({ action: 'answer' });
});
