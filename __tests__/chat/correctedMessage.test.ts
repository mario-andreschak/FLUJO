/** A corrected message stays in the same chat: one entry in the list, and every version of the message is there. */
import { POST as FORK } from '@/app/v1/chat/conversations/[conversationId]/fork/route';
import { POST as DELETE } from '@/app/v1/chat/conversations/delete/route';
import { POST as RESTORE } from '@/app/v1/chat/conversations/restore/route';
import { PATCH as MARK } from '@/app/v1/chat/conversations/marks/route';
import { PATCH as CHANGE } from '@/app/v1/chat/conversations/[conversationId]/route';
import { createChat } from '@/backend/execution/flow/chatSetup/createChat';
import { chatsInList, rowMaker } from '@/backend/execution/flow/conversationList';
import { loadConversationMarks } from '@/backend/execution/flow/conversationMarks';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { closeConversationSearch } from '@/backend/execution/flow/conversationSearchWorker';
import { chatSearchOfUrl, searchChats } from '@/backend/execution/flow/conversationSearch';
import { versionsOfMessage, type ChatListQuery, type ConversationListItem } from '@/shared/types/chatPage';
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

it('is pinned, renamed, found, deleted and brought back as one', async () => {
  const family = ['plan', 'plan-b'];
  await begin('plan', 'Buy apples');
  await MARK(makeLocalRequest({ body: { updates: [{ id: 'plan', marks: { pinned: true } }] } }));
  await correct('plan', 'Buy apples', 'Buy pears', 'plan-b');
  expect(await rowIn(family)).toEqual([expect.objectContaining({ id: 'plan-b', pinned: true })]);

  await CHANGE(makeLocalRequest({ body: { title: 'Shopping' } }), at('plan-b'));
  expect(await Promise.all(family.map(async id => (await loadConversationState(id))!.title))).toEqual(['Shopping', 'Shopping']);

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
