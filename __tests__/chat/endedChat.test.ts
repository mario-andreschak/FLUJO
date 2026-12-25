/** Work that ended before it was done: the chat says why, and goes on where it stopped when the person wants that. */
import { matterOfEnd, type SendMessage } from '@/shared/types/chatPage';
import { summarizeConversation } from '@/backend/execution/flow/summarizeConversation';
import type { SharedState } from '@/backend/execution/flow/types';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let chat: string;
let chats = 0;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());
beforeEach(() => { chat = `ended-${chats += 1}`; });
afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
});

const send = (clientId: string, more: Partial<SendMessage> = {}) =>
  flujo.api().sendMessage(chat, { clientId, text: `${clientId} of ${chat}`, when: 'after', setup: realSetup, ...more });
const open = () => flujo.api().openChat(chat, { limit: 1_000 });
const talk = async () => (await open()).messages.map(({ role, id }) => role === 'user' ? id : role);
const answer = (action: string) => flujo.api().answerMatter(matterOfEnd(chat), { action });
const isWorkingOn = (clientId: string) =>
  waitUntil(() => flujo.ai.isThinkingAbout(`${clientId} of ${chat}`), { waitingFor: `the AI to think about ${clientId}` });
const has = (status: string) => waitUntil(async () => {
  const { row } = await open();
  return row.status === status && !row.run;
}, { waitingFor: `the chat to be ${status}` });
const askedSomewhere = async () => (await flujo.api().needsYou()).matters.filter(matter => matter.chat === chat);

async function failsWith(message: string): Promise<void> {
  flujo.ai.refusesWith = message;
  await send('first');
  await has('error');
  await flujo.rest();
}

it('asks how it goes on after an error, everywhere the same, and tries again without a new message', async () => {
  await failsWith('Your key is not valid.');
  const { row, matters } = await open();
  expect(row).toMatchObject({ waitingFor: 'decision', waitingSince: expect.any(Number), lastError: { message: expect.stringContaining('Your key is not valid.') } });
  expect(matters).toEqual([expect.objectContaining({
    id: matterOfEnd(chat), kind: 'decision', source: 'chat', chat, askedAt: row.waitingSince, actions: ['retry', 'put-away'],
    options: expect.objectContaining({ error: expect.objectContaining({ httpStatus: 400, message: row.lastError!.message }) }),
  })]);
  expect(await askedSomewhere()).toEqual(matters);

  flujo.ai.thinks = true;
  await answer('retry');
  await answer('retry');
  await isWorkingOn('first');
  expect((await open()).row).not.toHaveProperty('waitingFor');
  expect(await askedSomewhere()).toEqual([]);
  const asked = flujo.ai.told.length;
  flujo.ai.finishAll();
  await has('completed');
  await flujo.rest();
  expect(await talk()).toEqual(['first', 'assistant']);
  expect(flujo.ai.told).toHaveLength(asked);
  expect((await open()).row).not.toHaveProperty('lastError');
});

it('says anew what is wrong when it fails again', async () => {
  await failsWith('No money.');
  flujo.ai.refusesWith = 'Still no money.';
  await answer('retry');
  await waitUntil(async () => (await open()).row.lastError?.message.includes('Still no money.') ?? false, { waitingFor: 'the second error' });
  await flujo.rest();
  expect((await askedSomewhere()).map(({ text }) => text)).toEqual([expect.stringContaining('Still no money.')]);
});

it('asks still after a restart, and what waited behind the error goes out once the work is done', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  flujo.ai.refusesWith = 'Too long.';
  await flujo.ai.goOn(`first of ${chat}`, [{ name: 'question', args: { questions: [{ prompt: 'Go on?', options: ['Yes'] }] } }]);
  await waitUntil(async () => (await open()).matters.length === 1, { waitingFor: 'the question' });
  await flujo.api().answerMatter((await open()).matters[0].id, { action: 'answer', answers: [['Yes']] });
  await has('error');
  await flujo.rest();
  await flujo.restart();
  await waitUntil(async () => (await askedSomewhere()).some(({ id }) => id === matterOfEnd(chat)), { waitingFor: 'the chat to be read again' });
  await answer('retry');
  await isWorkingOn('first');
  expect(flujo.ai.told.at(-1)).toContain('Yes');
  await flujo.ai.goOn(`first of ${chat}`);
  await isWorkingOn('second');
});

it('leaves it at that when the person puts the error away, and still goes on later', async () => {
  await failsWith('No money.');
  await answer('put-away');
  const { row, matters } = await open();
  expect(row).toMatchObject({ status: 'completed', recovery: { classification: 'cancelled' } });
  expect(row).not.toHaveProperty('waitingFor');
  expect(matters).toEqual([]);
  expect(await askedSomewhere()).toEqual([]);
  await answer('retry');
  await has('completed');
  await waitUntil(async () => (await talk()).length === 2, { waitingFor: 'the answer' });
});

it('goes on after Stop, and so does what waits behind it', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  await flujo.api().stopChat(chat, { run: (await open()).run!.id, messages: ['first'] });
  await has('completed');
  await flujo.rest();
  flujo.ai.forgetOpen();
  expect((await open()).matters).toEqual([]);
  await answer('retry');
  await isWorkingOn('first');
  await flujo.ai.goOn(`first of ${chat}`);
  await isWorkingOn('second');
});

it('goes on after FLUJO was closed in the middle of the work', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await flujo.restart();
  const { row } = await open();
  expect(row).toMatchObject({ status: 'error', recovery: { classification: 'interrupted' } });
  await answer('retry');
  await isWorkingOn('first');
  await flujo.ai.goOn(`first of ${chat}`);
  await has('completed');
  expect(await talk()).toEqual(['first', 'assistant']);
});

it('has nothing to go on with while it works or when it is done', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await answer('put-away');
  expect((await open()).run).toBeDefined();
  flujo.ai.finishAll();
  await has('completed');
  await expect(answer('retry')).rejects.toMatchObject({ status: 404 });
  await expect(answer('dance')).rejects.toMatchObject({ status: 400 });
});

it.each<[string, Partial<SharedState>]>([
  ['an automation', { source: 'schedule', plannedExecutionId: 'daily', unattended: true }],
  ['a helper', { source: 'subflow', parentConversationId: 'chat' }],
  ['a voice of a meeting', { source: 'chat', meetingParticipant: {} as SharedState['meetingParticipant'] }],
  ['another program', { source: 'api' }],
])('does not ask the person for the work of %s, and still says why it ended', (_who, more) => {
  const state = { conversationId: 'c', messages: [], status: 'error', lastError: { message: 'No' }, ...more } as unknown as SharedState;
  const summary = summarizeConversation(state, 'c');
  expect(summary).not.toHaveProperty('waitingFor');
  expect(summary.lastError).toEqual({ message: 'No' });
});
