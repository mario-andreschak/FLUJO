/** A new chat begins with what this person chose last, and nobody gets "Don't ask" who did not choose it. */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sendMessage } from '@/backend/execution/flow/chatMessages';
import { emptyChat } from '@/backend/execution/flow/chatSetup/createChat';
import { noteWhoWasHere, rememberChoices } from '@/backend/execution/flow/chatSetup/lastChoices';
import { setupOfNewChat } from '@/backend/execution/flow/chatSetup/newChat';
import { setupOfChat } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { copyConversation } from '@/backend/execution/flow/copyConversation';
import { saveConversationFile } from '@/backend/execution/flow/conversationFiles';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import { runWithAccountPrincipal } from '@/backend/services/accounts/context';
import { setAtLeast } from '@/backend/services/approvals/permissions';
import { modelService } from '@/backend/services/model';
import { addProject } from '@/backend/services/projects/projectStore';
import type { ChatSetup, SendMessage } from '@/shared/types/chatPage';
import { StorageKey } from '@/shared/types/storage';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(120_000);

let isDiskFull = false;
let canGitTell = true;
jest.mock('@/backend/services/projects/chatFolder', () => {
  const real = jest.requireActual('@/backend/services/projects/chatFolder');
  return { ...real, folderToShow: async (...folder: unknown[]) => {
    if (!canGitTell) throw new Error('Git cannot tell');
    return real.folderToShow(...folder);
  } };
});
jest.mock('@/utils/storage/backend', () => {
  const real = jest.requireActual('@/utils/storage/backend');
  return { ...real, saveItem: async (key: string, value: unknown) => {
    if (isDiskFull && key === 'last_choices') throw Object.assign(new Error('No room'), { code: 'ENOSPC' });
    return real.saveItem(key, value);
  } };
});

let chats: ChatsWithAis;
afterEach(() => {
  isDiskFull = false;
  canGitTell = true;
  return chats.stop();
});

const claude = { kind: 'ai', id: 'one', name: 'AI one' } as const;
const newChat = () => setupOfNewChat({}, { mayUseMemory: true });
const as = <T>(userId: string, work: () => Promise<T>) => runWithAccountPrincipal({ userId } as Parameters<typeof runWithAccountPrincipal>[0], work);

async function begin(setup: Partial<ChatSetup> = {}, more: Partial<SendMessage> = {}): Promise<string> {
  const chat = randomUUID();
  await sendMessage(chat, { clientId: randomUUID(), text: 'Hello', when: 'now', setup: { answerer: claude, apps: [], level: 'matters', ...setup }, ...more });
  await waitUntil(async () => {
    const { status, title } = (await openConversationIndex()).get(chat) ?? {};
    return status === 'completed' && title === 'A chat with AIs';
  }, { waitingFor: 'the answer and the name of the chat in the list' });
  await chats.settle();
  return chat;
}
const broughtIn = async (more: Partial<SharedState> = {}) => {
  const chat = randomUUID();
  await saveConversationFile(chat, { ...emptyChat(chat, 'Old'), source: 'chat', broughtIn: { app: 'claude-code', chat: 'x' } as unknown as SharedState['broughtIn'], ...more });
  return chat;
};
const setupNow = async (chat: string) => setupOfChat(chat, (await loadConversationState(chat))!);

describe('in a new FLUJO', () => {
  beforeEach(async () => { chats = await ChatsWithAis.start(); });

  it('asks when it matters, and nobody answers while there is no AI', async () => {
    expect(await newChat()).toEqual({ answerer: { kind: 'ai', id: '', name: '' }, level: 'matters' });
  });

  it('begins with what the person chose last in a chat they began, and not with what others chose', async () => {
    await chats.connectAi('one');
    await chats.connectAi('two');
    const mine = await as('ravi', () => begin({ level: 'never', answerer: { kind: 'ai', id: 'two', name: 'AI two' } }));
    expect(await as('ravi', newChat)).toMatchObject({ level: 'never', answerer: { id: 'two' } });
    expect(await as('sara', newChat)).toMatchObject({ level: 'matters', answerer: { id: 'one' } });

    await as('sara', () => chats.setup(mine, { level: 'ask' }));
    expect(await as('sara', newChat)).toMatchObject({ level: 'matters' });
    expect(await as('ravi', newChat)).toMatchObject({ level: 'never' });
    await as('ravi', () => chats.setup(mine, { level: 'matters' }));
    expect(await as('ravi', newChat)).toMatchObject({ level: 'matters', answerer: { id: 'two' } });
  });

  it('forgets who answered last when the person puts another AI first, and keeps the rest', async () => {
    await chats.connectAi('one');
    await chats.connectAi('two');
    await begin({ level: 'ask', answerer: { kind: 'ai', id: 'two', name: 'AI two' } });
    await rememberChoices({ answerer: undefined });
    expect(await newChat()).toMatchObject({ level: 'ask', answerer: { id: 'one' } });
  });

  it('says who was deleted and who answers instead, until the person chooses somebody', async () => {
    await chats.connectAi('one');
    await chats.connectAi('two');
    await begin({ answerer: { kind: 'ai', id: 'two', name: 'AI two' } });
    expect((await newChat()).missing).toBeUndefined();
    await modelService.deleteModel('two');
    expect(await newChat()).toMatchObject({
      answerer: { id: 'one' }, missing: { kind: 'ai', id: 'two', name: 'AI two', trashId: expect.any(String), goesOnWith: { kind: 'ai', name: 'AI one' } },
    });
    await begin();
    expect((await newChat()).missing).toBeUndefined();
  });

  it('takes nothing from a chat that was brought in, and nothing from one that only tries an agent', async () => {
    await chats.connectAi('one');
    await begin({ level: 'never' }, { isTrial: true });
    expect((await newChat()).level).toBe('matters');
    await chats.setup(await broughtIn(), { level: 'never' });
    expect((await newChat()).level).toBe('matters');
  });

  it('works in the folder itself and not in the separate copy, and in none when the person chose none', async () => {
    await chats.connectAi('one');
    const folder = await fs.mkdtemp(path.join(process.env.FLUJO_DATA_DIR!, 'shop-'));
    await addProject(folder, false);
    await begin({ folder: { path: folder, name: 'shop' } });
    expect((await newChat()).folder?.path).toBe(folder);
    expect((await setupOfNewChat({ folder: null }, { mayUseMemory: true })).folder).toBeUndefined();
    await begin();
    expect((await newChat()).folder).toBeUndefined();
  });

  it('keeps when it asks and who answers, also while Git cannot tell about the folder', async () => {
    await chats.connectAi('one');
    await begin({ level: 'never' });
    canGitTell = false;
    await begin({ level: 'ask' });
    expect(await newChat()).toMatchObject({ level: 'ask', answerer: claude });
  });

  it('can begin while the file with these choices cannot be read, and changes nothing in it', async () => {
    await chats.connectAi('one');
    const file = path.join(getWorkspaceDbDir(), `${StorageKey.LAST_CHOICES}.json`);
    await fs.mkdir(file);
    expect(await newChat()).toEqual({ answerer: claude, level: 'matters' });
    expect(await loadConversationState(await begin({ level: 'never' }))).toMatchObject({ status: 'completed' });
    expect((await setupNow(await broughtIn())).answerer).toEqual(claude);
    expect((await fs.stat(file)).isDirectory()).toBe(true);
  });

  it('can begin while the disk is full, and a chat begun then is none from before', async () => {
    await chats.connectAi('one');
    isDiskFull = true;
    expect((await newChat()).level).toBe('matters');
    expect(await loadConversationState(await begin({ level: 'matters' }))).toMatchObject({ status: 'completed' });
    isDiskFull = false;
    expect((await newChat()).level).toBe('matters');
  });

  it('says how often this computer asks at least', async () => {
    await chats.connectAi('one');
    const chat = await begin({ level: 'never' });
    await setAtLeast('ask');
    expect(await newChat()).toMatchObject({ level: 'never', atLeast: 'ask' });
    expect(await setupNow(chat)).toMatchObject({ level: 'never', atLeast: 'ask' });
  });
});

describe('a chat that was brought in before an AI was connected', () => {
  beforeEach(async () => { chats = await ChatsWithAis.start(); });

  it('asks when it matters, also when an earlier FLUJO brought it in', async () => {
    expect((await setupNow(await broughtIn())).level).toBe('matters');
    expect((await setupNow(await broughtIn({ requireApproval: false }))).level).toBe('never');
  });

  it('asks when it matters in a copy too', async () => {
    const chat = await broughtIn();
    const copy = await copyConversation((await loadConversationState(chat))!, []);
    expect((await setupNow(copy)).level).toBe('matters');
  });

  it('has the usual one of new chats as soon as there is one, and goes on with it', async () => {
    const chat = await broughtIn();
    expect((await setupNow(chat)).answerer.id).toBe('');
    await chats.connectAi('one');
    expect((await setupNow(chat)).answerer).toEqual(claude);
    await sendMessage(chat, { clientId: randomUUID(), text: 'Go on', when: 'now' });
    await waitUntil(async () => (await loadConversationState(chat))?.status === 'completed', { waitingFor: 'the answer' });
    expect((await loadConversationState(chat))!.messages.at(-1)!.content).toBe('Answer of one');
    expect(await loadConversationState(chat)).toMatchObject({ requireApproval: true, chosen: { level: 'matters' } });
  });
});

describe('in a FLUJO that was there before one could choose', () => {
  beforeEach(async () => {
    chats = await ChatsWithAis.start();
    await chats.connectAi('one');
  });

  it('a chat still does not ask and works in the folder set before, until the person chooses', async () => {
    const folder = await fs.mkdtemp(path.join(process.env.FLUJO_DATA_DIR!, 'shop-'));
    await addProject(folder, true);
    await chats.newChat('from-before');
    await noteWhoWasHere();
    expect(await newChat()).toMatchObject({ level: 'never', folder: { path: folder } });
    await chats.setup('from-before', { level: 'matters' });
    expect(await newChat()).toMatchObject({ level: 'matters' });
  });

  it('chats that were only brought in say nothing about how often it asked', async () => {
    await broughtIn();
    await noteWhoWasHere();
    expect((await newChat()).level).toBe('matters');
  });
});
