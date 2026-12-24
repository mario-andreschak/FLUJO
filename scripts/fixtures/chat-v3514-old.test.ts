import { promises as fs } from 'node:fs';
import path from 'node:path';

jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({ persistConversationSummary: jest.fn(async () => {}) }));
jest.mock('@/backend/services/workspace/workspaceMutationGate', () => ({
  withWorkspaceMutation: async (task: () => Promise<unknown>) => task(),
  assertWorkspaceMutationOwned: async () => {},
}));
jest.mock('@/backend/services/security/bundledFlujoWorkload', () => ({ assertBundledFlujoWorkloadEffectCurrent: async () => {} }));
jest.mock('@/utils/encryption/credentialMigrationState', () => ({ assertCredentialStoreReady: async () => {} }));
jest.mock('@/utils/workspace', () => {
  const actual = jest.requireActual('@/utils/workspace');
  const root = () => process.env.E3_COMPAT_ROOT!;
  return { ...actual, getWorkspaceDataDir: root, getWorkspaceDbDir: () => path.join(root(), 'db') };
});

import { appendRawForState, recoverMessagesFromLog, _setConversationLogDirForTests } from '@/backend/execution/flow/conversationLog';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';

const conversationId = 'v3514-compat';
const root = process.env.E3_COMPAT_ROOT;
const stage = process.env.E3_COMPAT_STAGE;
if (!root || !['create', 'reopen'].includes(stage ?? '')) throw new Error('E3 compatibility stage requires E3_COMPAT_ROOT and create or reopen');

const message = (id: string): FlujoChatMessage => ({ id, role: 'user', content: id, timestamp: 1 });
const storageKey = `conversations/${conversationId}` as StorageKey;
let previousLogDirectory: string;

beforeAll(async () => {
  await fs.mkdir(path.join(root, 'db', 'conversation-logs'), { recursive: true });
  previousLogDirectory = _setConversationLogDirForTests(path.join(root, 'db', 'conversation-logs'));
});

afterAll(() => {
  _setConversationLogDirForTests(previousLogDirectory);
});

test(`v3.51.4 ${stage} stage`, async () => {
  if (stage === 'create') {
    const state = {
      conversationId,
      messages: [message('from-3.51.4')],
      flowId: 'flow',
      title: 'compatibility',
      createdAt: 1,
      updatedAt: 1,
      trackingInfo: { executionId: 'compatibility', startTime: 1, nodeExecutionTracker: [] },
    } as SharedState;
    await appendRawForState(state, [{ type: 'message', message: state.messages[0] }]);
    await persistConversationState(storageKey, state);
    const saved = await loadItem<SharedState>(storageKey, undefined as never);
    expect(saved.messages.map(item => item.id)).toEqual(['from-3.51.4']);
    expect((saved as SharedState & { messageSegments?: unknown }).messageSegments).toBeUndefined();
    return;
  }

  const state = await loadItem<SharedState>(storageKey, undefined as never);
  expect(state.messages).toEqual([]);
  expect(await recoverMessagesFromLog(state)).toBe(true);
  expect(state.messages.map(item => item.id)).toEqual(['from-3.51.4', 'from-current']);
  await persistConversationState(storageKey, state);
  const saved = await loadItem<SharedState>(storageKey, undefined as never);
  expect(saved.messages.map(item => item.id)).toEqual(['from-3.51.4', 'from-current']);
});
