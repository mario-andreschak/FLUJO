jest.mock('@/utils/storage/backend', () => ({ loadItem: jest.fn(), withConversationSnapshot: async (id: string, consume: (state: unknown) => Promise<unknown>) => jest.requireActual('@/backend/execution/flow/conversationLogReadAdmission').withConversationLogReadAdmission(100, async () => consume(await jest.requireMock('@/utils/storage/backend').loadItem(`conversations/${id}`))), assertSafeCollectionId: jest.fn() }));
jest.mock('@/backend/execution/flow/conversationLog', () => ({ recoverMessagesFromLog: jest.fn(), repairDanglingToolCalls: jest.fn(), appendRawForState: jest.fn() }));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({ persistConversationState: jest.fn() }));
jest.mock('@/backend/execution/flow/recoveryCheckpoint', () => ({ markDanglingToolEffectsUnknown: jest.fn() }));
jest.mock('@/backend/execution/flow/interruptedRun', () => ({ takeOverInterruptedRun: async (_key: string, state: unknown) => state }));
jest.mock('@/backend/execution/flow/conversationStateCache', () => ({ coalesceLoad: (_id: string, load: () => unknown) => load(), noteRead: jest.fn(), noteLoaded: jest.fn(), forgetOutdatedCopy: jest.fn() }));
jest.mock('@/backend/execution/extensions', () => ({ assertExecutionConversationAccess: jest.fn(), assertExecutionStateAccess: jest.fn(), isExecutionProtectedState: () => false }));
import { loadConversationState, loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import { loadItem } from '@/utils/storage/backend';
import { recoverMessagesFromLog } from '@/backend/execution/flow/conversationLog';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
it('keeps nothing in memory of a chat whose history could not be read', async () => {
  jest.mocked(loadItem).mockResolvedValueOnce({ conversationId: 'cold', messages: [] });
  const failure = new Error('disk trouble');
  jest.mocked(recoverMessagesFromLog).mockRejectedValueOnce(failure);
  await expect(loadConversationState('cold', { throwOnReadError: true })).rejects.toBe(failure);
  expect(getConversationStates().has('cold')).toBe(false);
});

it('tells a failed read from an unknown chat when the caller asks for it', async () => {
  const failure = Object.assign(new Error('busy'), { code: 'EBUSY' });
  jest.mocked(loadItem).mockRejectedValue(failure);
  await expect(loadConversationStateReadOnly('unreadable')).resolves.toBeUndefined();
  await expect(loadConversationStateReadOnly('unreadable', undefined, { throwOnReadError: true })).rejects.toBe(failure);
});
