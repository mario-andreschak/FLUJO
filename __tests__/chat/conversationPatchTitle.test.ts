/** Renaming a chat (#134): a change of its settings, which never moves the chat in the list. */
import { PATCH } from '@/app/v1/chat/conversations/[conversationId]/route';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { makeLocalRequest } from '../utils/localRequest';

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  await chats.saveAgent('first', 'one', 'I am the first agent.');
  await chats.saveAgent('second', 'one', 'I am the second agent.');
});
afterAll(() => chats.stop());

const titleOnDisk = async (chat: string) => {
  await chats.restart(chat);
  return (await chats.read(chat)).title;
};

it.each(['null', '"text"', '[]'])('answers 400 for the body %s', async rawBody => {
  const response = await PATCH(makeLocalRequest({ rawBody }), { params: Promise.resolve({ conversationId: 'any' }) });
  expect(response.status).toBe(400);
});

it('renames the chat, says the new title and saves it', async () => {
  await chats.newChat('renamed');
  const response = await chats.patch('renamed', { title: 'A much better title' });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ title: 'A much better title', updatedAt: 1 });
  expect(await titleOnDisk('renamed')).toBe('A much better title');
});

it('takes the spaces around a title away and keeps a title of any length', async () => {
  await chats.newChat('long');
  const response = await chats.patch('long', { title: `  ${'x'.repeat(2500)}  ` });
  expect((await response.json()).title).toBe('x'.repeat(2500));
});

it.each([123, '   '])('keeps the old title for %p', async title => {
  const chat = `kept-${typeof title}`;
  await chats.newChat(chat);
  expect((await chats.patch(chat, { title })).status).toBe(400);
  expect(await titleOnDisk(chat)).toBe(chat);
});

it('renames and chooses another agent in one go, without moving the chat', async () => {
  await chats.newChat('both');
  const response = await chats.patch('both', { title: 'Renamed', flowId: 'second' });
  expect(await response.json()).toMatchObject({ title: 'Renamed', flowId: 'second', updatedAt: 1 });
});
