/**
 * @jest-environment node
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { inDb, newChatFolder, removeChatFolder, saveChat, startServer, type ChatServer } from '../helpers/chatServer';

let server: ChatServer;
const marksOf = async (id: string) => (await server.marks.loadConversationMarks()).marks[id];
const set = (id: string, marks: object) => server.marks.changeConversationMarks([{ id, marks }]);
const marksFile = async () => {
  const [name] = (await fs.readdir(inDb('conversation-marks'))).filter(file => file.endsWith('.json'));
  return path.join(inDb('conversation-marks'), name);
};

beforeEach(async () => {
  await newChatFolder();
  server = startServer();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await removeChatFolder();
});

it('changes only the marks that are named, and null takes one away', async () => {
  await set('chat', { pinned: true, archivedAt: 5 });
  await set('chat', { seenAt: 7 });
  expect(await marksOf('chat')).toEqual({ pinned: true, archivedAt: 5, seenAt: 7 });
  await set('chat', { archivedAt: null });
  expect(await marksOf('chat')).toEqual({ pinned: true, seenAt: 7 });
  await set('chat', { pinned: false });
  expect(await marksOf('chat')).toEqual({ seenAt: 7 });
  await set('chat', {});
  server = startServer();
  expect(await marksOf('chat')).toEqual({ seenAt: 7 });
});

it('keeps every one of many changes at the same time', async () => {
  await Promise.all(Array.from({ length: 30 }, (_none, at) => set(`chat-${at}`, { pinned: true })));
  server = startServer();
  expect(Object.keys((await server.marks.loadConversationMarks()).marks)).toHaveLength(30);
});

it('counts for all versions of a chat, also as the first thing after a start', async () => {
  await saveChat(server, 'chat');
  await saveChat(server, 'corrected', { versionOf: { first: 'chat', chat: 'chat', replaces: 'm', message: 'n' } });
  await server.indexes.saveIndexesNow();
  server = startServer();
  await set('corrected', { archivedAt: 5 });
  expect(await marksOf('chat')).toEqual({ archivedAt: 5 });
});

it('does not show a change that could not be saved', async () => {
  await set('chat', { pinned: true });
  const rename = jest.spyOn(fs, 'rename').mockRejectedValue(Object.assign(new Error('full'), { code: 'ENOSPC' }));
  await expect(set('chat', { archivedAt: 5 })).rejects.toThrow('full');
  rename.mockRestore();
  expect(await marksOf('chat')).toEqual({ pinned: true });
  await set('chat', { archivedAt: 5 });
  expect(await marksOf('chat')).toEqual({ pinned: true, archivedAt: 5 });
});

it('sets damaged marks aside and goes on', async () => {
  await set('chat', { pinned: true });
  const file = await marksFile();
  await fs.writeFile(file, '{"person":');
  server = startServer();
  expect((await server.marks.loadConversationMarks()).marks).toEqual({});
  await set('chat', { pinned: true });
  expect((await fs.readdir(inDb('conversation-marks'))).some(name => name.includes('.corrupted.'))).toBe(true);
  expect(JSON.parse(await fs.readFile(file, 'utf8')).marks).toEqual({ chat: { pinned: true } });
});

it('shows the list without marks while they cannot be read, and does not write over them', async () => {
  await set('chat', { pinned: true });
  server = startServer();
  const readFile = fs.readFile.bind(fs);
  const read = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
    if (String(args[0]).includes('conversation-marks')) throw Object.assign(new Error('locked'), { code: 'EACCES' });
    return readFile(...args);
  }) as typeof fs.readFile);
  expect((await server.marks.loadConversationMarks()).marks).toEqual({});
  await expect(set('chat', { seenAt: 1 })).rejects.toThrow('locked');
  read.mockRestore();
  expect(await marksOf('chat')).toEqual({ pinned: true });
});

it('takes the pins of the browser once', async () => {
  await server.marks.changeConversationMarks([], ['a', 'b']);
  await set('a', { pinned: false });
  await server.marks.changeConversationMarks([], ['a', 'b']);
  expect((await server.marks.loadConversationMarks()).marks).toEqual({ b: { pinned: true } });
});

it.each([{ pinned: 'yes' }, { seenAt: -1 }, { archivedAt: 'now' }, { snoozedUntil: 5 }, [], null])('refuses %j', value => {
  expect(server.marks.isChatMarks(value)).toBe(false);
});
