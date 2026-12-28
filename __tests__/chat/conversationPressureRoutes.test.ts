import { makeLocalRequest } from '../utils/localRequest';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map(), clearFlowCache: jest.fn() },
}));
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(), deleteCollectionItem: jest.fn(),
  saveCollectionItem: jest.fn(), assertSafeCollectionId: jest.fn(),
}));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn() }));
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({ executionEventBus: { emit: jest.fn(), emitterFor: jest.fn() } }));
jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({ cancelPersonaFlowDispatch: jest.fn(), submitPersonaFlowDispatch: jest.fn() }));
jest.mock('@/backend/execution/flow/steeringInbox', () => ({ enqueueSteeringMessage: jest.fn(), clearSteeringInbox: jest.fn() }));
jest.mock('@/backend/execution/flow/conversationLog', () => ({ repairDanglingToolCalls: jest.fn(), appendRawForState: jest.fn() }));
jest.mock('@/backend/execution/flow/conversationFiles', () => {
  const files = jest.requireActual('@/backend/execution/flow/conversationFiles');
  return { ...files, withConversationFile: jest.fn(files.withConversationFile) };
});
jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({}));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  openConversationIndex: async () => ({ get: () => undefined, helpersOf: () => [], ids: () => [] }),
}));
jest.mock('@/backend/execution/flow/conversationTrash', () => ({ putConversationsInTrash: jest.fn(), undoFailedDeletion: async (id: string) => unmarkConversationDeleted(id) }));
jest.mock('@/backend/services/flow', () => ({ flowService: {} }));
jest.mock('@/backend/services/enduringAgents', () => ({}));

import { POST as cancel } from '@/app/v1/chat/conversations/[conversationId]/cancel/route';
import { POST as inject } from '@/app/v1/chat/conversations/[conversationId]/inject/route';
import { DELETE as bulkDelete } from '@/app/v1/chat/conversations/route';
import { loadItem } from '@/utils/storage/backend';
import { withConversationFile } from '@/backend/execution/flow/conversationFiles';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { cancelPersonaFlowDispatch, submitPersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { enqueueSteeringMessage } from '@/backend/execution/flow/steeringInbox';
import { putConversationsInTrash } from '@/backend/execution/flow/conversationTrash';
import { isConversationDeleted, unmarkConversationDeleted } from '@/backend/execution/flow/cancellation';

const ids = Array.from({ length: 11 }, (_, i) => `pressure-delete-${i}`);
beforeEach(() => {
  jest.clearAllMocks();
  FlowExecutor.conversationStates.clear();
  ids.forEach(unmarkConversationDeleted);
  (loadItem as jest.Mock).mockReset();
});
afterEach(() => ids.forEach(unmarkConversationDeleted));

it('cold cancel and inject change nothing when the chat cannot be read', async () => {
  const read = jest.mocked(withConversationFile);
  for (const handler of [cancel, inject]) {
    read.mockClear();
    read.mockRejectedValueOnce(new Error('cannot be read'));
    const response = await handler(makeLocalRequest({ body: { content: 'steer' } }), {
      params: Promise.resolve({ conversationId: 'cold-pressure' }),
    });
    expect(response.ok).toBe(false);
    expect(read).toHaveBeenCalledTimes(1);
  }
  expect(FlowExecutor.conversationStates.size).toBe(0);
  for (const effect of [persistConversationState, executionEventBus.emit, cancelPersonaFlowDispatch,
    submitPersonaFlowDispatch, enqueueSteeringMessage, putConversationsInTrash]) expect(effect).not.toHaveBeenCalled();
});

it('bulk deletion is one step for all chats', async () => {
  (loadItem as jest.Mock).mockResolvedValue({ messages: [] });
  const response = await bulkDelete(makeLocalRequest({ body: { ids } }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ deleted: ids.length, errors: 0 });
  expect((putConversationsInTrash as jest.Mock).mock.calls.map(([chats]) => chats)).toEqual([ids]);
  expect(ids.filter(isConversationDeleted)).toEqual(ids);
});

it('bulk deletion deletes what it can and counts the chats it could not', async () => {
  const unreadable = ids.slice(2, 4);
  (loadItem as jest.Mock).mockImplementation(async key => {
    if (unreadable.some(id => key === `conversations/${id}`)) throw new Error('disk trouble');
    return { messages: [] };
  });
  const response = await bulkDelete(makeLocalRequest({ body: { ids: [...ids, '../unsafe'] } }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ deleted: 9, errors: 3 });
  expect(unreadable.filter(isConversationDeleted)).toEqual([]);
  expect((putConversationsInTrash as jest.Mock).mock.calls.map(([chats]) => chats)).toEqual([ids.filter(id => !unreadable.includes(id))]);
});
