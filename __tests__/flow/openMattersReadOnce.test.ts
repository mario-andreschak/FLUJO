/** What waits for a person is asked by every page, so a chat that waits is opened once and not again before it changes. */
import { promises as fs } from 'node:fs';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import { listOpenMatters } from '@/backend/services/pendingInputs/matterNews';
import type { StorageKey } from '@/shared/types/storage';
import { runWithWorkspace } from '@/utils/workspace';

jest.mock('@/backend/services/fleet/shownServerName', () => ({ shownAppNames: async () => new Map() }));

const ask = (chat: string, text: string, title = chat) => persistConversationState(`conversations/${chat}` as StorageKey, {
  conversationId: chat, flowId: 'flow', title, messages: [], status: 'running', trackingInfo: { executionId: 'x', startTime: 0, nodeExecutionTracker: [] },
  pendingInputs: [{ askedBy: { kind: 'model' }, id: 'question', kind: 'question', toolCallId: 'call', askedAt: 1, text, questions: [] }],
} as unknown as SharedState);
const asked = async () => (await listOpenMatters({ personas: true, machines: false })).matters.map(({ title, text }) => `${title}: ${text}`);

it('opens no chat for the second look, and shows what was saved since', () => runWithWorkspace(`open-matters-read-once-${process.pid}`, async () => {
  await ask('one', 'Which day?');
  await ask('two', 'Which town?');
  expect(await asked()).toEqual(['one: Which day?', 'two: Which town?']);

  const opens = [jest.spyOn(fs, 'open'), jest.spyOn(fs, 'readFile')];
  expect(await asked()).toEqual(['one: Which day?', 'two: Which town?']);
  const files = opens.flatMap((spy) => spy.mock.calls.map(([file]) => String(file)));
  opens.forEach((spy) => spy.mockRestore());
  expect(files.filter((file) => /[\\/]conversations[\\/]/.test(file))).toEqual([]);

  await ask('two', 'Which street?', 'Moving');
  expect(await asked()).toEqual(['one: Which day?', 'Moving: Which street?']);
}));
