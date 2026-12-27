/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import type { SharedState } from '@/backend/execution/flow/types';
import { newChatFolder, putChatFile, removeChatFolder, startServer } from '../helpers/chatServer';

const everyMatter = { personas: true, machines: false };
const FAILED: Partial<SharedState> = { source: 'chat', status: 'error', lastError: { message: 'The AI could not be reached.' } as SharedState['lastError'] };

const parts = {
  get snapshot() { return jest.requireActual<typeof import('@/backend/execution/flow/chatSnapshot')>('@/backend/execution/flow/chatSnapshot'); },
  get news() { return jest.requireActual<typeof import('@/backend/services/pendingInputs/matterNews')>('@/backend/services/pendingInputs/matterNews'); },
};
const open = (id: string) => parts.snapshot.readChatSnapshot(id, { limit: 60 }, true);

/** From here on the disk does not answer about these places until the test lets it. */
function holdDisk(...places: string[]): () => void {
  let letGo = () => {};
  const held = new Promise<void>(resolve => { letGo = resolve; });
  const isHeld = (at: unknown) => places.some(place => String(at).replaceAll('\\', '/').includes(place));
  for (const name of ['open', 'readFile', 'readdir'] as const) {
    const real = fs[name].bind(fs) as (...args: unknown[]) => Promise<unknown>;
    jest.spyOn(fs, name).mockImplementation((async (...args: unknown[]) => {
      if (isHeld(args[0])) await held;
      return real(...args);
    }) as never);
  }
  return letGo;
}

let letGo = () => {};
beforeEach(async () => {
  await newChatFolder();
  await putChatFile('mine');
  await putChatFile('failed', FAILED);
  await putChatFile('also-failed', FAILED);
  const { index, indexes } = startServer();
  await index.openWholeConversationIndex();
  await indexes.saveIndexesNow();
  startServer();
});
afterEach(async () => {
  letGo();
  await parts.news.followMatters(everyMatter);
  jest.restoreAllMocks();
  await removeChatFolder();
});

it('opens a chat after a start without waiting for the notes of all agents and the questions of all chats', async () => {
  letGo = holdDisk('conversations/failed.json', 'db/personas');
  const { row, matters, at } = await open('mine');
  expect([row.id, matters]).toEqual(['mine', []]);
  letGo();
  const all = await parts.news.followMatters(everyMatter);
  expect(all.since(at.matters)!.opened.map(({ chat }) => chat)).toEqual(expect.arrayContaining(['failed', 'also-failed']));
});

it('shows at once what the opened chat itself asks', async () => {
  letGo = holdDisk('conversations/also-failed.json', 'db/personas');
  const { matters, row } = await open('failed');
  expect(matters.map(({ chat }) => chat)).toEqual(['failed']);
  expect(row.waitingFor).toBe('decision');
});
