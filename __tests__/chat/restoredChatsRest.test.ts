/**
 * A backup is brought back into an empty FLUJO, perhaps on another computer: no chat in it goes on by itself, because
 * its work was done long ago or still goes on where the backup was made. The person goes on with it when they want to.
 */
import { promises as fs } from 'node:fs';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());

const send = (chat: string, clientId = 'task') => flujo.api().sendMessage(chat, { clientId, text: `${clientId} of ${chat}`, when: 'after', setup: realSetup });
const rowOf = async (chat: string) => (await flujo.api().openChat(chat, {})).row;

async function backUp(): Promise<Blob> {
  const answer = await fetch('/api/backup', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selections: ['chatHistory'], password: '' }),
  });
  expect(answer.headers.get('X-Flujo-Backup-Status')).toBe('complete');
  return answer.blob();
}

async function bringBack(backup: Blob): Promise<void> {
  const form = new FormData();
  form.append('file', new File([await backup.arrayBuffer()], 'backup.zip', { type: 'application/zip' }));
  form.append('selections', JSON.stringify(['chatHistory']));
  const answer = await fetch('/api/restore', { method: 'POST', body: form });
  expect([answer.status, await answer.json()]).toEqual([200, expect.objectContaining({ status: 'complete' })]);
}

async function forgetAllChats(): Promise<void> {
  const chatFiles = (await fs.readdir(flujo.inDb())).filter(name => /chat|conversation/.test(name));
  await Promise.all(chatFiles.map(name => fs.rm(flujo.inDb(name), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })));
}

it('brings chats back that worked or waited for their AI, and none of them asks an AI by itself', async () => {
  flujo.ai.refusesWith = 'You have reached your usage limit. Try again in 1 second.';
  await send('paused');
  await waitUntil(async () => (await rowOf('paused')).resumesAt !== undefined, { waitingFor: 'the chat to wait for its AI' });
  const { resumesAt } = await rowOf('paused');
  flujo.ai.thinks = true;
  await send('working');
  await waitUntil(() => flujo.ai.isThinkingAbout('task of working'), { waitingFor: 'the AI to think' });
  const backup = await backUp();

  await flujo.restart(forgetAllChats);
  await waitUntil(() => Date.now() > resumesAt!, { waitingFor: 'the time at which the AI takes work again' });
  const asked = flujo.ai.told.length;
  await bringBack(backup);
  await flujo.goOnWithLeftWork();

  for (const chat of ['paused', 'working']) {
    const row = await rowOf(chat);
    expect([row.status, row.resumesAt]).toEqual(['error', undefined]);
  }
  expect(flujo.ai.told).toHaveLength(asked);

  await send('working', 'go-on');
  await waitUntil(() => flujo.ai.isThinkingAbout('go-on of working'), { waitingFor: 'the AI to go on' });
  expect(flujo.ai.told.at(-1)).toContain('task of working');
  flujo.ai.finishAll();
  await flujo.rest();
});
