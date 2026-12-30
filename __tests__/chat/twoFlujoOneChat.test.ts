/** Two FLUJO use the same data, and a person writes to the same chat in both. What one of them has under way stays with it. */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { OwnerMark } from '@/backend/execution/flow/runOwner';
import type { SavedOutbox, WaitingMessage } from '@/backend/execution/flow/chatOutboxStore';
import type { SharedState } from '@/backend/execution/flow/types';
import { goneProcess } from '../helpers/goneProcess';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let chat: string;
let chats = 0;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());
beforeEach(() => { chat = `shared-${chats += 1}`; });
afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
});

const theOther: OwnerMark = { ownerId: 'the-other-flujo', owner: { pid: process.ppid, processInstanceId: 'the-other-flujo' } };
const theOtherOnceItIsGone: OwnerMark = { ...theOther, owner: goneProcess(1) };
const theirs = (clientId: string, more: Partial<WaitingMessage> = {}): WaitingMessage =>
  ({ clientId, text: `${clientId} of ${chat}`, when: 'after', state: 'waiting', acceptedAt: Date.now(), ...more });

const file = () => flujo.inDb('chat-outbox', `${chat}.json`);
const inFile = async () => JSON.parse(await fs.readFile(file(), 'utf8')) as SavedOutbox & OwnerMark;
const save = async (outbox: Partial<SavedOutbox> & Partial<OwnerMark>) => {
  await fs.mkdir(path.dirname(file()), { recursive: true });
  await fs.writeFile(`${file()}.new`, JSON.stringify({ messages: [], takenBack: [], ...outbox }));
  await fs.rename(`${file()}.new`, file());
};
const theyGoOn = (owner: Partial<OwnerMark>, change: (saved: SharedState) => void = () => undefined) => async () => {
  const saved = JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8')) as SharedState;
  Object.assign(saved.recovery!, owner);
  change(saved);
  await fs.writeFile(flujo.inDb('conversations', `${chat}.json`), JSON.stringify(saved));
};

const send = (clientId: string) => flujo.api().sendMessage(chat, { clientId, text: `${clientId} of ${chat}`, when: 'after', setup: realSetup });
const open = () => flujo.api().openChat(chat, {});
const said = async () => (await open()).messages.filter(({ role }) => role === 'user').map(({ id }) => id);
const waiting = async () => (await open()).outbox.map(({ clientId, state }) => `${clientId} ${state}`);
const isSaid = (...ids: string[]) => waitUntil(async () => (await said()).join() === ids.join(), { waitingFor: `${ids.join()} in the talk` });
const lookAgain = async () => { await flujo.goOnWithLeftWork(); await flujo.rest(); };

const hasTalked = async () => {
  await send('first');
  await isSaid('first');
  await flujo.rest();
};

const filesOfChat = () => [['conversations', `${chat}.json`], ['conversation-messages', chat], ['conversation-logs', `${chat}.jsonl`]];
const copyFiles = async (from: (...file: string[]) => string, to: (...file: string[]) => string) => {
  for (const file of filesOfChat()) {
    await fs.rm(to(...file), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    await fs.cp(from(...file), to(...file), { recursive: true });
  }
};
const inDb = (...file: string[]) => flujo.inDb(...file);
const beside = (name: string) => (...file: string[]) => flujo.inDb('..', name, ...file);

const openHere = async () => {
  const { getConversationStates } = flujo.part<typeof import('@/backend/execution/flow/conversationStateRegistry')>('backend/execution/flow/conversationStateRegistry');
  await open();
  await waitUntil(() => getConversationStates().has(chat), { waitingFor: 'the chat to be read' });
};

it.each([
  ['was only opened here', async () => { await flujo.restart(); await openHere(); }],
  ['was answered here', async () => undefined],
])('keeps the name the other one gave a chat that %s', async (_, use) => {
  await hasTalked();
  await waitUntil(async () => (await open()).row.title === 'Named by its AI', { waitingFor: 'the chat to be named' });
  await use();
  await theyGoOn({}, (saved) => { saved.title = 'Named there'; })();
  await send('second');
  await isSaid('first', 'second');
  await flujo.rest();
  expect((await open()).row.title).toBe('Named there');
  expect(JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8'))).toMatchObject({ title: 'Named there' });
});

it('tells the AI nothing that was taken out at the other one while the chat was open here', async () => {
  await hasTalked();
  await send('taken-out');
  await isSaid('first', 'taken-out');
  await flujo.rest();
  await copyFiles(inDb, beside('open-here'));
  const { previewId } = await flujo.api().previewGoBack(chat, 'taken-out');
  await flujo.api().goBack(chat, 'taken-out', previewId, 'chat-only', randomUUID());
  await flujo.rest();
  await copyFiles(inDb, beside('taken-out-there'));

  await flujo.restart(() => copyFiles(beside('open-here'), inDb));
  await openHere();
  await copyFiles(beside('taken-out-there'), inDb);
  await send('last');
  await isSaid('first', 'last');
  await flujo.rest();
  expect(flujo.ai.told.at(-1)).toContain(`first of ${chat}`);
  expect(flujo.ai.told.at(-1)).not.toContain(`taken-out of ${chat}`);
});

it('takes a message in a chat where the other one only remembers what was taken back', async () => {
  await hasTalked();
  await save({ takenBack: ['gone'], ...theOther });
  await send('second');
  await isSaid('first', 'second');
  expect((await inFile()).takenBack).toEqual(['gone']);
});

it('gives a message to the other one while that has messages under way here, and loses none of both', async () => {
  await hasTalked();
  await open();
  await save({ messages: [theirs('of-the-other')], ...theOther });
  await send('mine');
  await lookAgain();
  expect(await waiting()).toEqual(['of-the-other waiting', 'mine waiting']);
  expect(await inFile()).toMatchObject({ ...theOther, messages: [{ clientId: 'of-the-other' }, { clientId: 'mine' }] });
  await expect(flujo.api().deleteMessage(chat, 'mine')).rejects.toMatchObject({ status: 409 });

  await save({ ...await inFile(), ...theOtherOnceItIsGone });
  await lookAgain();
  await isSaid('first', 'of-the-other', 'mine');
});

it('delivers what the other one adds to its own messages', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await waitUntil(() => flujo.ai.isThinkingAbout(`first of ${chat}`));
  await send('mine');
  const mine = await inFile();
  await save({ ...mine, messages: [...mine.messages, theirs('added')], takenBack: ['taken-back-there'] });
  await flujo.goOnWithLeftWork();
  expect(await waiting()).toEqual(['mine waiting', 'added waiting']);
  await send('taken-back-there');
  await send('last');
  expect(await waiting()).toEqual(['mine waiting', 'added waiting', 'last waiting']);
  flujo.ai.finishAll();
  await isSaid('first', 'mine', 'added', 'last');
});

it('waits with a message until the work of the other one in this chat is over', async () => {
  await hasTalked();
  await flujo.restart(theyGoOn(theOther, (saved) => { saved.status = 'running'; }));
  await send('mine');
  await lookAgain();
  expect(await waiting()).toEqual(['mine waiting']);

  await theyGoOn(theOther, (saved) => { saved.status = 'completed'; })();
  await lookAgain();
  await isSaid('first', 'mine');
});

it('sends again what failed at the other one', async () => {
  await hasTalked();
  await save({ messages: [theirs('failed-there', { state: 'failed' })], ...theOther });
  expect(await waiting()).toEqual(['failed-there failed']);
  await flujo.api().patchMessage(chat, 'failed-there', {});
  await isSaid('first', 'failed-there');
});
