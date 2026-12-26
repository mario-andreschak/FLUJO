import { promises as fs } from 'node:fs';
import type { ChatPageApi } from '@/frontend/chat/api';
import type { ChatPageWord } from '@/shared/types/chatPage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

/** As on a full disk, files can be made but nothing fits into them, until the returned function is called. */
function fillDisk(): () => void {
  const open = fs.open.bind(fs);
  const refuse = async () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
  const spy = jest.spyOn(fs, 'open').mockImplementation(async (file, flags = 'r', mode) => {
    const handle = await open(file, flags, mode);
    if (flags !== 'r') Object.assign(handle, { write: refuse, writev: refuse, writeFile: refuse, appendFile: refuse });
    return handle;
  });
  return () => spy.mockRestore();
}

let server: RealChatServer;
let api: ChatPageApi;
let makeRoom = () => {};
const saving = () => server.part<typeof import('@/utils/durableSave')>('utils/durableSave');
beforeAll(async () => {
  server = await RealChatServer.start();
  server.ai.thinks = true;
  api = server.api();
});
afterEach(async () => {
  makeRoom();
  await saving().everythingSaved();
});
afterAll(() => server.close());

const said = async (chat: string) => (await api.openChat(chat, {})).messages.map(({ content }) => content);

async function stop(chat: string): Promise<void> {
  const { run } = await api.openChat(chat, {});
  await api.stopChat(chat, { run: run!.id, messages: [] });
  await waitUntil(async () => (await api.openChat(chat, {})).run === undefined, { waitingFor: 'the end of the work' });
}

/** The disk is full from the moment in which the AI thinks about the first message. */
async function askWithFullDisk(chat: string): Promise<ChatPageWord[]> {
  await api.sendMessage(chat, { clientId: chat, text: `about ${chat}`, when: 'after', setup: realSetup });
  const { at } = await api.openChat(chat, {});
  const heard: ChatPageWord[] = [];
  api.stream({ chat, from: at.chat }, { onWord: word => heard.push(word), onLost: () => undefined });
  await waitUntil(() => server.ai.isThinkingAbout(`about ${chat}`));
  makeRoom = fillDisk();
  return heard;
}

it('a page gets the whole answer although nothing of it can be saved, and hears that the disk is full', async () => {
  const heard = await askWithFullDisk('answer');
  await server.ai.goOn('about answer', 'The whole answer.');
  await waitUntil(async () => (await api.openChat('answer', {})).run === undefined);
  expect((await api.openChat('answer', {})).row.status).toBe('completed');
  expect(JSON.stringify(heard)).toContain('The whole answer.');
  expect(saving().waitingSaves()).toEqual([{ kind: 'chat', id: 'answer', problem: 'full' }]);
  makeRoom();
  await saving().everythingSaved();
  await server.restart();
  expect(await said('answer')).toEqual(['about answer', 'The whole answer.']);
});

const askThePerson = [{ name: 'question', args: { questions: [{ prompt: 'Which colour?', options: ['Blue', 'Red'] }] } }];
const waitsForTheDisk = (chat: string) => waitUntil(() => saving().waitingSaves().some(({ id }) => id === chat), { waitingFor: 'the notice' });

it('a tool starts once the disk took a note of it', async () => {
  await askWithFullDisk('tool');
  await server.ai.goOn('about tool', askThePerson);
  await waitsForTheDisk('tool');
  expect((await api.openChat('tool', {})).run).toBeDefined();
  expect((await api.needsYou()).matters).toEqual([]);
  makeRoom();
  await waitUntil(async () => (await api.needsYou()).matters.length === 1, { waitingFor: 'the question' });
  await stop('tool');
});

it('Stop ends an answer that waits for the disk', async () => {
  await askWithFullDisk('stopped');
  await server.ai.goOn('about stopped', askThePerson);
  await waitsForTheDisk('stopped');
  await stop('stopped');
  expect((await said('stopped')).at(-1)).toContain("Tool 'question' call was cancelled. The person stopped it.");
});
