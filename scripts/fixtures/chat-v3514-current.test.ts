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

import { appendRawForState, _setConversationLogDirForTests } from '@/backend/execution/flow/conversationLog';
import { loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';

const conversationId = 'v3514-compat';
const root = process.env.E3_COMPAT_ROOT;
const stage = process.env.E3_COMPAT_STAGE;
if (!root || !['upgrade', 'final'].includes(stage ?? '')) throw new Error('E3 compatibility stage requires E3_COMPAT_ROOT and upgrade or final');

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

test(`current ${stage} stage`, async () => {
  const state = await loadConversationFile<SharedState>(conversationId, undefined as never);
  if (stage === 'final') {
    expect(state.messages.map(item => item.id)).toEqual(['from-3.51.4', 'from-current']);
    return;
  }

  expect(state.messages.map(item => item.id)).toEqual(['from-3.51.4']);
  const added = message('from-current');
  state.messages.push(added);
  await appendRawForState(state, [{ type: 'message', message: added }]);
  await persistConversationState(storageKey, state);
  const raw = JSON.parse(await fs.readFile(path.join(root, 'db', 'conversations', `${conversationId}.json`), 'utf8')) as SharedState;
  expect(raw.messages).toEqual([]);
  expect(raw.messageSegments?.length).toBe(1);
});
