/** A corrected message stays in the same chat: one entry in the list, and every version of the message is there. */
import { POST as FORK } from '@/app/v1/chat/conversations/[conversationId]/fork/route';
import { POST as DELETE } from '@/app/v1/chat/conversations/delete/route';
import { POST as RESTORE } from '@/app/v1/chat/conversations/restore/route';
import { GET as LOOK_BACK, POST as GO_BACK } from '@/app/v1/chat/conversations/[conversationId]/revert/route';
import { PATCH as MARK } from '@/app/v1/chat/conversations/marks/route';
import { PATCH as CHANGE } from '@/app/v1/chat/conversations/[conversationId]/route';
import { createChat } from '@/backend/execution/flow/chatSetup/createChat';
import { chatsInList, rowMaker } from '@/backend/execution/flow/conversationList';
import { loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { appendAsOne } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { saveBetweenRuns } from '@/backend/execution/flow/conversationChange';
import { closeConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { chatSearchOfUrl, searchChats } from '@/backend/execution/flow/conversationSearch';
import { answersToMessage, versionsOfMessage, type ChatListQuery, type ConversationListItem } from '@/shared/types/chatPage';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';
import { makeLocalRequest } from '../utils/localRequest';

jest.setTimeout(120_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
});
afterAll(async () => {
  await closeConversationSearch();
  await chats.stop();
});

const at = (conversationId: string) => ({ params: Promise.resolve({ conversationId }) });
const rowsOf = async (query: ChatListQuery = {}): Promise<ConversationListItem[]> => (await chatsInList(query, true)).rows;
const rowIn = async (family: readonly string[], query?: ChatListQuery) => (await rowsOf(query)).filter(({ id }) => family.includes(id));
const rowOfVersion = async (id: string) => {
  const { chats: all } = await chatsInList({}, true);
  return rowMaker(all, await loadConversationMarks())(id);
};
const saidIn = async (chat: string) => (await chats.read(chat)).messages.map(({ content }) => content);
const messageIn = async (chat: string, words: string) => (await chats.read(chat)).messages.find(({ content }) => content === words)!.id;

const isNamedByItsAi = (chat: string) =>
  waitUntil(async () => (await loadConversationState(chat))!.title === 'A chat with AIs', { waitingFor: 'the name of the chat' });

async function begin(chat: string, ...words: string[]) {
  await chats.newChat(chat, { title: 'New Conversation' });
  await chats.setup(chat, { answerer: { kind: 'ai', id: 'one' } });
  for (const said of words) await chats.ask(chat, said);
  if (words.length) await isNamedByItsAi(chat);
}
async function makeVersion(chat: string, words: string, id: string) {
  const messageId = await messageIn(chat, words);
  expect((await FORK(makeLocalRequest({ body: { messageId, corrects: true, id } }), at(chat))).status).toBe(201);
}
async function correct(chat: string, before: string, after: string, id: string) {
  await makeVersion(chat, before, id);
  await chats.ask(id, after);
}

it('stays a try of the agent, and so out of the list of chats, when a message in a try is corrected', async () => {
  await createChat('tried', { answerer: { kind: 'ai', id: 'one', name: '' }, apps: [], level: 'matters', isTry: true }, 'New Conversation');
  await chats.ask('tried', 'Say hello');
  await correct('tried', 'Say hello', 'Say good morning', 'tried-b');

  expect(await rowIn(['tried', 'tried-b'])).toEqual([]);
  expect((await loadConversationState('tried-b'))!.isTry).toBe(true);
});

it('is one chat in the list however often a message is corrected, with its own name, and leads to every version', async () => {
  const family = ['trip', 'trip-b', 'trip-c', 'trip-d'];
  await begin('trip', 'To Rome', 'By train');
  await correct('trip', 'By train', 'By bus', 'trip-b');
  await correct('trip-b', 'By bus', 'By bike', 'trip-c');
  await correct('trip-c', 'To Rome', 'To Paris', 'trip-d');

  expect(await saidIn('trip')).toEqual(['To Rome', 'Answer of one', 'By train', 'Answer of one']);
  expect(await saidIn('trip-c')).toEqual(['To Rome', 'Answer of one', 'By bike', 'Answer of one']);
  expect(await saidIn('trip-d')).toEqual(['To Paris', 'Answer of one']);
  const [row, ...others] = await rowIn(family);
  expect(others).toEqual([]);
  expect(row).toMatchObject({ id: 'trip-d', title: 'A chat with AIs' });
  const names = await Promise.all(family.map(async id => (await loadConversationState(id))!.title));
  expect(new Set(names)).toEqual(new Set(['A chat with AIs']));

  const older = await rowOfVersion('trip');
  expect(older).toMatchObject({ shownAs: 'trip-d', versions: row.versions });
  const said = async (chat: string, words: string) => Promise.all(
    versionsOfMessage((await rowOfVersion(chat)).versions!, await messageIn(chat, words))
      .map(async version => (await chats.read(version.chat)).messages.find(({ id }) => id === version.message)!.content));
  expect(await said('trip-b', 'By bus')).toEqual(['By train', 'By bus', 'By bike']);
  expect(await said('trip', 'By train')).toEqual(['By train', 'By bus', 'By bike']);
  expect(await said('trip-d', 'To Paris')).toEqual(['To Rome', 'To Paris']);

  await chats.ask('trip', 'And back?');
  expect((await rowIn(family)).map(({ id }) => id)).toEqual(['trip']);
});

it('counts the answers of a message that was asked again apart from its versions, until other words stand there', async () => {
  const askAgain = async (chat: string, words: string, id: string) => {
    const body = { messageId: await messageIn(chat, words), corrects: true, again: true, id };
    expect((await FORK(makeLocalRequest({ body }), at(chat))).status).toBe(201);
    await chats.ask(id, words);
  };
  const family = ['pie', 'pie-b', 'pie-c', 'pie-d'];
  await begin('pie', 'Bake a pie');
  await askAgain('pie', 'Bake a pie', 'pie-b');
  await correct('pie-b', 'Bake a pie', 'Bake a cake', 'pie-c');
  await askAgain('pie-c', 'Bake a cake', 'pie-d');

  const [row, ...others] = await rowIn(family);
  expect(others).toEqual([]);
  const chatsWith = async (found: typeof versionsOfMessage, chat: string, words: string) =>
    found((await rowOfVersion(chat)).versions!, await messageIn(chat, words)).map(version => version.chat);
  expect(row.id).toBe('pie-d');
  expect(await chatsWith(answersToMessage, 'pie', 'Bake a pie')).toEqual(['pie', 'pie-b']);
  expect(await chatsWith(versionsOfMessage, 'pie', 'Bake a pie')).toEqual(['pie', 'pie-d']);
  expect(await chatsWith(answersToMessage, 'pie-c', 'Bake a cake')).toEqual(['pie-c', 'pie-d']);
  expect(await chatsWith(versionsOfMessage, 'pie-c', 'Bake a cake')).toEqual(['pie-b', 'pie-c']);

  await goBackBefore('pie-d', 'Bake a cake');
  await chats.ask('pie-d', 'Bake bread');
  expect(await chatsWith(answersToMessage, 'pie-c', 'Bake a cake')).toEqual([]);
  expect(await chatsWith(versionsOfMessage, 'pie-d', 'Bake bread')).toEqual(['pie-b', 'pie-c', 'pie-d']);
});

it('carries the files of the earlier answer into the new answer when the same question is asked again', async () => {
  await begin('answer-files', 'Change a file');
  await appendAsOne((await loadConversationState('answer-files'))!, [{
    type: 'files:changed', files: [{ path: 'a.ts', file: '/work/a.ts', status: 'M', call: 7 }],
  }]);
  const body = { messageId: await messageIn('answer-files', 'Change a file'), corrects: true, again: true, id: 'answer-files-b' };
  expect((await FORK(makeLocalRequest({ body }), at('answer-files'))).status).toBe(201);
  await chats.ask('answer-files-b', 'Change a file');

  const repeated = (await loadConversationState('answer-files-b'))!.messages.find(message => message.content === 'Change a file')!;
  const file = { path: 'a.ts', file: '/work/a.ts', status: 'M' };
  expect(repeated.answerAgainFiles).toEqual([{ ...file, call: 7 }]);

  const offered = async (chat: string) => (await chats.read(chat)).messages.find(({ content }) => content === 'Change a file')!;
  const next = { messageId: await messageIn('answer-files-b', 'Change a file'), corrects: true, again: true, id: 'answer-files-c' };
  expect((await FORK(makeLocalRequest({ body: next }), at('answer-files-b'))).status).toBe(201);
  await chats.ask('answer-files-c', 'Change a file');
  expect((await offered('answer-files-c')).answerAgainFiles).toEqual([{ ...file, call: 7 }]);

  const branch = { messageId: (await chats.read('answer-files-b')).messages.at(-1)!.id, id: 'answer-files-branch' };
  expect((await FORK(makeLocalRequest({ body: branch }), at('answer-files-b'))).status).toBe(201);
  expect((await offered('answer-files-branch')).answerAgainFiles).toBeUndefined();

  await appendAsOne((await loadConversationState('answer-files-b'))!, [{ type: 'files:back', files: ['/work/a.ts'], calls: [7], by: 9 }]);
  expect((await offered('answer-files-b')).answerAgainFiles).toEqual([{ ...file, call: 7, back: 9 }]);
});

async function goBackBefore(chat: string, words: string) {
  const messageId = await messageIn(chat, words);
  const nextUrl = new URL(`http://localhost:4200/?messageId=${messageId}`);
  const { previewId } = await (await LOOK_BACK(Object.assign(makeLocalRequest(), { nextUrl }), at(chat))).json();
  expect((await GO_BACK(makeLocalRequest({ body: { messageId, previewId, mode: 'chat-only' } }), at(chat))).status).toBe(200);
}

it('never shows a version without its corrected message in place of one with words, and every version leads to the others', async () => {
  const family = ['shop', 'shop-b'];
  const versions = [{ chat: 'shop' }, { chat: 'shop-b' }];
  await begin('shop', 'Buy milk');
  await makeVersion('shop', 'Buy milk', 'shop-b');
  expect(await rowIn(family)).toEqual([expect.objectContaining({ id: 'shop', versions })]);

  await chats.ask('shop-b', 'Buy bread');
  expect(await rowIn(family)).toEqual([expect.objectContaining({ id: 'shop-b' })]);
  await goBackBefore('shop-b', 'Buy bread');
  expect(await rowIn(family)).toEqual([expect.objectContaining({ id: 'shop', versions })]);
  expect(await rowOfVersion('shop-b')).toMatchObject({ shownAs: 'shop', versions });
});

it.each([
  ['the run of an automation', 'run', { source: 'schedule', plannedExecutionId: 'daily' }],
  ['a helper', 'helper', { source: 'subflow', parentConversationId: 'boss' }],
])('begins a chat of its own when the message stands in %s, and that one keeps its place', async (_what, id, place) => {
  await begin('boss', 'Do it');
  await begin(id, 'Say hello');
  await saveBetweenRuns(id, state => { Object.assign(state, place); return true; });
  const listedBefore = (await rowIn([id])).map(chat => chat.id);
  await correct(id, 'Say hello', 'Say good morning', `${id}-b`);
  await saveBetweenRuns(id, state => { state.lastUserMessageAt = Date.now(); return true; });

  expect((await rowIn([id, `${id}-b`])).map(chat => chat.id).sort()).toEqual([...listedBefore, `${id}-b`]);
  const before = await rowOfVersion(id);
  expect([before.shownAs, before.versions]).toEqual([undefined, undefined]);
  await DELETE(makeLocalRequest({ body: { ids: [`${id}-b`] } }));
  expect(await loadConversationState(id)).toBeDefined();
});

it('is pinned, renamed, found, deleted and brought back as one', async () => {
  const family = ['plan', 'plan-b'];
  await begin('plan', 'Buy apples');
  await MARK(makeLocalRequest({ body: { updates: [{ id: 'plan', marks: { pinned: true } }] } }));
  await correct('plan', 'Buy apples', 'Buy pears', 'plan-b');
  expect(await rowIn(family)).toEqual([expect.objectContaining({ id: 'plan-b', pinned: true })]);

  await CHANGE(makeLocalRequest({ body: { title: 'Shopping' } }), at('plan-b'));
  const names = () => Promise.all(family.map(async id => (await loadConversationState(id))!.title));
  await waitUntil(async () => (await names()).every(name => name === 'Shopping'), { waitingFor: 'the name of every version' });
  await withConversationExecutionLock('plan', async () => {
    expect((await CHANGE(makeLocalRequest({ body: { title: 'Market' } }), at('plan-b'))).status).toBe(200);
  });
  await waitUntil(async () => (await names()).every(name => name === 'Market'), { waitingFor: 'the name of a version that was busy' });

  const find = () => searchChats(chatSearchOfUrl(new URLSearchParams({ q: 'apples' })), true, new AbortController().signal);
  await waitUntil(async () => (await find()).indexed === undefined, { waitingFor: 'the search to know the chats' });
  expect((await find()).hits).toEqual([expect.objectContaining({ chat: expect.objectContaining({ id: 'plan-b' }), hit: expect.objectContaining({ chat: 'plan' }) })]);

  const { deleted } = await (await DELETE(makeLocalRequest({ body: { ids: ['plan-b'] } }))).json();
  expect(deleted.sort()).toEqual(family);
  expect([await rowIn(family), (await rowIn(family, { view: 'deleted' })).map(({ id }) => id)]).toEqual([[], ['plan-b']]);
  await RESTORE(makeLocalRequest({ body: { ids: ['plan-b'] } }));
  expect((await rowIn(family)).map(({ id }) => id)).toEqual(['plan-b']);
  expect(await rowOfVersion('plan')).toMatchObject({ shownAs: 'plan-b' });
});

it('ends what the corrected message had begun, and nobody has to look at it any more', async () => {
  await begin('slow');
  chats.holdAnswers();
  const asked = chats.asked.length;
  const answer = chats.send('slow', 'Paint it blue');
  await waitUntil(() => chats.asked.length > asked, { waitingFor: 'the AI to be asked' });
  await makeVersion('slow', 'Paint it blue', 'slow-b');
  chats.letAnswer();
  await answer;
  await chats.settle();
  await chats.ask('slow-b', 'Paint it red');
  expect(await rowIn(['slow', 'slow-b'])).toEqual([expect.objectContaining({ id: 'slow-b', status: 'completed' })]);
  expect((await rowOfVersion('slow')).waitingFor).toBeUndefined();
});

it('a chat the person branches off is a chat of its own that knows where it began, and gets a name of its own', async () => {
  await begin('garden', 'Plan my garden');
  await CHANGE(makeLocalRequest({ body: { title: 'Garden' } }), at('garden'));
  const branch = async (from: string) => {
    const { messages } = await chats.read(from);
    const response = await FORK(makeLocalRequest({ body: { messageId: messages.at(-1)!.id } }), at(from));
    return (await response.json()).conversationId as string;
  };
  const second = await branch('garden');
  const third = await branch(second);
  const named = async () => (await rowIn(['garden', second, third])).map(({ id, title, branchOf }) => [id, title, branchOf]);
  expect(new Set(await named())).toEqual(new Set([
    ['garden', 'Garden', undefined],
    [second, 'Garden 2', { chat: 'garden', title: 'Garden' }],
    [third, 'Garden 3', { chat: second, title: 'Garden 2' }],
  ]));
  await chats.ask(second, 'And the pond?');
  await isNamedByItsAi(second);
  await DELETE(makeLocalRequest({ body: { ids: ['garden'] } }));
  expect((await rowOfVersion(second)).branchOf).toEqual({ title: 'Garden' });
});
