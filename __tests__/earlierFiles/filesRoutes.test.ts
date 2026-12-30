/** @jest-environment node */
/** The files of a chat over HTTP: the list, the steps of one file, the file as it is now, and bringing back. */
jest.mock('@/backend/services/mcp/isolation', () => ({
  ...jest.requireActual('@/backend/services/mcp/isolation'),
  assertMcpIsolationDispatch: jest.fn(async () => undefined),
}));

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { GET as contentOf } from '@/app/v1/chat/conversations/[conversationId]/files/content/route';
import { GET, POST } from '@/app/v1/chat/conversations/[conversationId]/files/route';
import { GET as LOOK_BACK, POST as GO_BACK } from '@/app/v1/chat/conversations/[conversationId]/revert/route';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { copyConversation } from '@/backend/execution/flow/copyConversation';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import type { FileChanges } from '@/shared/types/earlierFiles';
import { chatInFolder, startApps, type ChatInFolder } from '../helpers/chatInFolder';
import { keepLogsNextToChats } from '../helpers/chatOnDisk';

startApps();
beforeAll(keepLogsNextToChats);

let chat: ChatInFolder;
beforeAll(async () => {
  chat = await chatInFolder('files-routes');
  await chat.write('Notiz.txt', 'alt\n');
  await chat.write('Geheim.txt', 'das geht den Chat nichts an');
  await chat.calls('filesystem', 'write_file', { path: 'Notiz.txt', content: 'neu ü\n', overwrite: true });
});
afterAll(() => fs.rm(path.dirname(chat.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const of = (conversationId = chat.id) => ({ params: Promise.resolve({ conversationId }) });
const asks = (query = '', init: { method?: string; body?: string; headers?: Record<string, string> } = {}) =>
  new NextRequest(`http://localhost:4200/v1/chat/conversations/${chat.id}/files${query}`, { headers: { host: 'localhost:4200' }, ...init });
const pathOf = (name: string) => `?${new URLSearchParams({ path: chat.at(name) })}`;

it('lists the files and what each step made of one', async () => {
  const { files, isElsewhere } = await (await GET(asks(), of())).json() as FileChanges;
  expect(files.map(({ shown, kind }) => [shown, kind])).toEqual([['Notiz.txt', 'changed']]);
  expect(isElsewhere).toBe(false);
  const { steps } = await (await GET(asks(pathOf('Notiz.txt')), of())).json();
  expect(steps).toEqual([expect.objectContaining({ kind: 'changed', added: 1, removed: 1 })]);
  expect((await GET(asks(), of('no-such-chat'))).status).toBe(404);
});

it('serves a file the chat changed and no other one', async () => {
  const served = await contentOf(asks(`/content${pathOf('Notiz.txt')}`), of());
  expect(served.headers.get('content-type')).toBe('text/plain; charset=utf-8');
  expect(await served.text()).toBe('neu ü\n');
  expect((await contentOf(asks(`/content${pathOf('Geheim.txt')}`), of())).status).toBe(404);
  expect((await contentOf(asks('/content'), of())).status).toBe(404);
});

it('brings back the files a request names, and refuses one that names none', async () => {
  const send = (body: unknown) => POST(asks('', { method: 'POST', body: JSON.stringify(body) }), of());
  for (const body of [{}, { paths: [] }, { paths: [1] }, { paths: [chat.at('Notiz.txt')], calls: [] }, { paths: [chat.at('Notiz.txt')], calls: ['x'] }, { calls: [] }]) {
    expect((await send(body)).status).toBe(400);
  }
  expect(await chat.read('Notiz.txt')).toBe('neu ü\n');
  const { id, files } = await (await send({ paths: [chat.at('Notiz.txt')] })).json();
  expect(files).toEqual([{ path: chat.at('Notiz.txt'), shown: 'Notiz.txt', outcome: 'back' }]);
  expect(await chat.read('Notiz.txt')).toBe('alt\n');
  await send({ paths: [chat.at('Notiz.txt')], calls: [id] });
  expect(await chat.read('Notiz.txt')).toBe('neu ü\n');
});

it('brings back all of a call without naming its files', async () => {
  await chat.calls('filesystem', 'move', { source: 'Notiz.txt', destination: 'Alt.txt' });
  const files = shownMessages((await loadConversationState(chat.id))!).flatMap(({ changedFiles }) => changedFiles ?? []);
  const answer = await POST(asks('', { method: 'POST', body: JSON.stringify({ calls: [files.at(-1)!.call] }) }), of());
  expect(answer.status).toBe(200);
  expect(await chat.read('Alt.txt')).toBeUndefined();
  expect(await chat.read('Notiz.txt')).toBe('neu ü\n');
});

it('takes back what every version of a chat did after the message it goes back to, and does all of it again', async () => {
  const first = await chatInFolder('files-versions');
  const corrected = 'files-versions-corrected';
  await first.write('Liste.txt', 'Äpfel');
  await first.calls('filesystem', 'write_file', { path: 'Liste.txt', content: 'Äpfel, Birnen', overwrite: true });
  await flushConversationLog(first.id);
  const [question, answer] = shownMessages(first.state);
  await copyConversation(first.state, [question], { id: corrected, corrects: answer.id });
  await loadConversationState(corrected);
  await first.calls('filesystem', 'write_file', { path: 'Neu.txt', content: 'neu' }, corrected);

  const send = (body: unknown) => GO_BACK(asks('', { method: 'POST', body: JSON.stringify(body) }), of(corrected));
  const isTakenBack = async () => shownMessages((await loadConversationState(first.id))!).flatMap(({ changedFiles }) => changedFiles ?? []).map(({ back }) => back !== undefined);
  const both = ['Liste.txt', 'Neu.txt'];
  const listed = await (await GET(asks(), of(corrected))).json() as FileChanges;
  expect(listed.files.map(({ shown }) => shown).sort()).toEqual(both);
  const { previewId, files } = await (await LOOK_BACK(asks(`?messageId=${question.id}`), of(corrected))).json();
  expect(files.map(({ shown }: { shown: string }) => shown).sort()).toEqual(both);

  const { operationId } = await (await send({ messageId: question.id, previewId, mode: 'chat-and-files' })).json();
  expect([await first.read('Liste.txt'), await first.read('Neu.txt')]).toEqual(['Äpfel', undefined]);
  expect(await isTakenBack()).toEqual([true]);
  expect((await send({ action: 'undo', operationId })).status).toBe(200);
  expect([await first.read('Liste.txt'), await first.read('Neu.txt')]).toEqual(['Äpfel, Birnen', 'neu']);
  expect(await isTakenBack()).toEqual([false]);
  await fs.rm(path.dirname(first.folder), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});
