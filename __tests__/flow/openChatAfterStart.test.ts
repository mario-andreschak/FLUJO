/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import type { SharedState } from '@/backend/execution/flow/types';
import { inDb, newChatFolder, putChatFile, removeChatFolder, startServer, type ChatServer } from '../helpers/chatServer';
import { waitUntil } from '../helpers/waitFor';

const everyMatter = { personas: true, machines: false };
const FAILED: Partial<SharedState> = { source: 'chat', status: 'error', lastError: { message: 'The AI could not be reached.' } as SharedState['lastError'] };

const parts = {
  get snapshot() { return jest.requireActual<typeof import('@/backend/execution/flow/chatSnapshot')>('@/backend/execution/flow/chatSnapshot'); },
  get storage() { return jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend'); },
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
let server: ChatServer;
beforeEach(async () => {
  await newChatFolder();
  await putChatFile('mine');
  await putChatFile('failed', FAILED);
  await putChatFile('also-failed', FAILED);
  const { index, indexes } = startServer();
  await index.openWholeConversationIndex();
  await indexes.saveIndexesNow();
  server = startServer();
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

describe('a chat with an agent with memory', () => {
  const list = () => server.list.readChatList({}, { limit: 50 }, true);
  const agentNow = async () => (await list()).rows.find(({ id }) => id === 'with-luna')?.agentName;

  beforeEach(async () => {
    await putChatFile('with-luna', { source: 'chat', flowId: 'luna-core', personaTargetId: 'luna', flowSnapshot: { id: 'luna-core', name: 'Luna Core', nodes: [], edges: [] } as never });
    for (const [place, item] of [['flows', { id: 'luna-core', name: 'Luna Core' }], ['personas', { id: 'luna', name: 'Luna' }]] as const) {
      await fs.mkdir(inDb(place), { recursive: true });
      await fs.writeFile(inDb(place, `${item.id}.json`), JSON.stringify(item));
    }
    await server.index.openWholeConversationIndex();
    await server.indexes.saveIndexesNow();
    server = startServer();
  });

  it('never shows the name of its inner workflow after a start, and open pages are told its own name once that is read', async () => {
    letGo = holdDisk('db/personas');
    const before = await list();
    expect(before.rows.find(({ id }) => id === 'with-luna')).toMatchObject({ id: 'with-luna' });
    expect(before.rows.map(({ agentName }) => agentName).filter(Boolean)).toEqual([]);
    letGo();
    await waitUntil(async () => await agentNow() === 'Luna', { waitingFor: 'the chat to show the name of the agent with memory' });
    expect(server.index.conversationsChangedSince(before.version)).toContain('with-luna');
  });

  it('keeps its own name when its inner workflow is saved', async () => {
    await waitUntil(async () => await agentNow() === 'Luna', { waitingFor: 'the chat to show the name of the agent with memory' });
    await parts.storage.saveCollectionItem('flows', 'luna-core', { id: 'luna-core', name: 'Luna Core', description: 'learned something' });
    expect((await server.index.openConversationIndex()).get('with-luna')?.agentName).toBe('Luna');
  });

  it('is offered by its own name in the filter of the chat list, which waits for that name', async () => {
    letGo = holdDisk('db/personas');
    const choices = server.list.readChatFilterChoices(true);
    await list();
    letGo();
    expect((await choices).agent).toEqual([{ value: 'Luna', name: 'Luna' }]);
  });
});
