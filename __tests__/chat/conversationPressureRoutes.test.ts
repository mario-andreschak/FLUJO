import { makeLocalRequest } from '../utils/localRequest';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => undefined) }));
jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map(), clearFlowCache: jest.fn() },
}));
jest.mock('@/utils/storage/backend', () => ({
  loadItem: jest.fn(), loadCollectionItem: jest.fn(), deleteCollectionItem: jest.fn(),
  saveCollectionItem: jest.fn(), assertSafeCollectionId: jest.fn(),
}));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn() }));
jest.mock('@/backend/execution/flow/engine/ExecutionEventBus', () => ({ executionEventBus: { emit: jest.fn(), emitterFor: jest.fn() } }));
jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({ cancelPersonaFlowDispatch: jest.fn(), submitPersonaFlowDispatch: jest.fn() }));
jest.mock('@/backend/execution/flow/steeringInbox', () => ({ enqueueSteeringMessage: jest.fn(), clearSteeringInbox: jest.fn() }));
jest.mock('@/backend/execution/flow/conversationLog', () => ({ repairDanglingToolCalls: jest.fn(), appendRawForState: jest.fn() }));
jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({}));
jest.mock('@/backend/execution/flow/conversationIndex', () => ({
  openConversationIndex: async () => ({ get: () => undefined, helpersOf: () => [], ids: () => [] }),
}));
jest.mock('@/backend/execution/flow/conversationTrash', () => ({ moveConversationToTrash: jest.fn() }));
jest.mock('@/backend/services/flow', () => ({ flowService: {} }));
jest.mock('@/backend/services/enduringAgents', () => ({}));
jest.mock('@/frontend/components/Chat', () => ({}));

import { POST as cancel } from '@/app/v1/chat/conversations/[conversationId]/cancel/route';
import { POST as inject } from '@/app/v1/chat/conversations/[conversationId]/inject/route';
import { DELETE as bulkDelete } from '@/app/v1/chat/conversations/route';
import { loadItem, loadCollectionItem } from '@/utils/storage/backend';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { cancelPersonaFlowDispatch, submitPersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { enqueueSteeringMessage } from '@/backend/execution/flow/steeringInbox';
import { moveConversationToTrash } from '@/backend/execution/flow/conversationTrash';
import { isConversationDeleted, unmarkConversationDeleted } from '@/backend/execution/flow/cancellation';
import { CONVERSATION_LOG_READ_CONCURRENCY } from '@/backend/execution/flow/conversationLogReadAdmission';

const ids = Array.from({ length: 11 }, (_, i) => `pressure-delete-${i}`);
beforeEach(() => {
  jest.clearAllMocks();
  FlowExecutor.conversationStates.clear();
  ids.forEach(unmarkConversationDeleted);
  (loadItem as jest.Mock).mockReset();
  (loadCollectionItem as jest.Mock).mockReset();
});
afterEach(() => ids.forEach(unmarkConversationDeleted));

it('cold cancel and inject change nothing when the chat cannot be read', async () => {
  (loadItem as jest.Mock).mockRejectedValue(new Error('disk trouble'));
  for (const handler of [cancel, inject]) {
    const response = await handler(makeLocalRequest({ body: { content: 'steer' } }), {
      params: Promise.resolve({ conversationId: 'cold-pressure' }),
    });
    expect(response.ok).toBe(false);
  }
  expect(loadItem).toHaveBeenCalledTimes(2);
  expect(FlowExecutor.conversationStates.size).toBe(0);
  for (const effect of [persistConversationState, executionEventBus.emit, cancelPersonaFlowDispatch,
    submitPersonaFlowDispatch, enqueueSteeringMessage, moveConversationToTrash]) expect(effect).not.toHaveBeenCalled();
});

it('bulk deletion works on many chats, only as many at the same time as the machine reads chats at once', async () => {
  let active = 0, maximum = 0, started = 0;
  (moveConversationToTrash as jest.Mock).mockImplementation(async () => {
    maximum = Math.max(maximum, ++active);
    started++;
    // Each deletion stays busy until as many as allowed run at once (or no more are left to start),
    // so one more at the same time would show in `maximum`. Fewer at once
    // never get there: they give up and the count below shows it.
    await waitUntil(() => active >= CONVERSATION_LOG_READ_CONCURRENCY || started === ids.length, { timeoutMs: 1_000, waitingFor: 'enough deletions at once' })
      .catch(() => undefined);
    active--;
  });
  const response = await bulkDelete(makeLocalRequest({ body: { ids } }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ deleted: ids.length, errors: 0 });
  expect(maximum).toBe(Math.min(ids.length, CONVERSATION_LOG_READ_CONCURRENCY));
  expect(active).toBe(0);
  for (const id of ids) {
    expect(moveConversationToTrash).toHaveBeenCalledWith(id, expect.any(Number));
    expect(isConversationDeleted(id)).toBe(true);
  }
});

it('bulk deletion deletes what it can and counts the chats it could not', async () => {
  const unreadable = ids.slice(2, 4);
  (loadCollectionItem as jest.Mock).mockImplementation(async (_collection, id) => {
    if (unreadable.includes(id)) throw new Error('disk trouble');
    return undefined;
  });
  const response = await bulkDelete(makeLocalRequest({ body: { ids: [...ids, '../unsafe'] } }));
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ deleted: 9, errors: 3 });
  for (const id of unreadable) {
    expect(isConversationDeleted(id)).toBe(false);
    expect(moveConversationToTrash).not.toHaveBeenCalledWith(id, expect.anything());
  }
  expect(moveConversationToTrash).toHaveBeenCalledTimes(9);
});
