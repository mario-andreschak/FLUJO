/** An agent with memory has an inbox of its own. Its chat takes messages in the same safe step as every other chat. */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { matterOfEnd } from '@/shared/types/chatPage';
import { chatWithJim, policies } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();

it.each(policies)('takes each message once, now or when its work is done (%s)', async policy => {
  jim.chat = `with-jim-${policy}`;
  jim.setup = jim.setups[policy];
  jim.flujo.ai.thinks = true;
  await jim.send('first');
  await jim.isSaid('first');
  expect((await jim.open()).setup.answerer).toEqual({ kind: 'memory', id: jim.setup.answerer.id, name: 'Jim' });
  await jim.isThinkingAbout('first for Jim');
  await jim.send('later');
  await jim.send('back');
  await jim.send('now', { when: 'now' });
  await jim.send('now', { when: 'now' });
  await jim.flujo.api().deleteMessage(jim.chat, 'back');
  expect((await jim.open()).outbox.map(({ clientId }) => clientId)).toContain('later');
  jim.flujo.ai.finishAll();
  await waitUntil(async () => (await jim.said()).length === 3 && (await jim.open()).outbox.length === 0, { waitingFor: 'all messages in the talk' });
  await jim.flujo.rest();
  expect(await jim.said()).toEqual(['first', 'now', 'later']);
  expect((await jim.send('later')).entry.state).toBe('delivered');
  expect(await jim.said()).toHaveLength(3);
});

it('Stop ends his work in the chat, and what waits stays', async () => {
  jim.chat = 'stopped';
  jim.setup = jim.setups.queue;
  jim.flujo.ai.thinks = true;
  await jim.send('first');
  await jim.isThinkingAbout('first for Jim');
  await jim.send('second');
  await jim.flujo.api().stopChat(jim.chat, { messages: ['first'] });
  await jim.flujo.rest();
  expect((await jim.open()).run).toBeUndefined();
  expect(await jim.waiting()).toEqual(['second waiting']);
  await jim.send('third');
  await jim.isThinkingAbout('third for Jim');
  jim.flujo.ai.finishAll();
  await jim.isSaid('first', 'third', 'second');
});

it('Stop does not wait for a file that is read for him', async () => {
  jim.chat = 'stopped-while-reading';
  jim.setup = jim.setups.queue;
  jim.flujo.ai.thinks = true;
  const id = randomUUID();
  const upload = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name: 'plan.txt', type: 'text/plain' })}`, { method: 'PUT', body: 'Dig the hole.' });
  let goOn: () => void = () => undefined;
  const isRead = new Promise<void>(resolve => { goOn = resolve; });
  let isBeingRead = false;
  const { readFile } = fs;
  const reading = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
    if (String(args[0]).includes(jim.chat) && String(args[0]).includes(id)) {
      isBeingRead = true;
      await isRead;
    }
    return readFile(...args);
  }) as typeof readFile);
  await jim.send('first', { files: [await upload.json()] });
  await waitUntil(() => isBeingRead, { waitingFor: 'the file to be read' });
  await jim.flujo.api().stopChat(jim.chat, { messages: ['first'] });
  expect(await jim.waiting()).toEqual(['first waiting']);
  await jim.send('second');
  await jim.isThinkingAbout('second for Jim');
  goOn();
  jim.flujo.ai.finishAll();
  await jim.isSaid('second', 'first');
  reading.mockRestore();
});

it('tries again after an error without a new message', async () => {
  jim.chat = 'failed';
  jim.setup = jim.setups.queue;
  jim.flujo.ai.refusesWith = 'No money.';
  await jim.send('first');
  await waitUntil(async () => (await jim.open()).matters.length === 1, { waitingFor: 'the error' });
  await jim.isDone();
  const [{ id, source }] = (await jim.open()).matters;
  expect({ id, source }).toEqual({ id: matterOfEnd(jim.chat), source: 'persona' });
  await jim.flujo.api().answerMatter(id, { action: 'retry' });
  await waitUntil(async () => (await jim.open()).messages.some(({ role }) => role === 'assistant'), { waitingFor: 'his answer' });
  await jim.isDone();
  expect(await jim.said()).toEqual(['first']);
  expect((await jim.open()).matters).toEqual([]);
});

it('says again why it could not finish when the person takes "Try again" back', async () => {
  jim.chat = 'taken-back';
  jim.setup = jim.setups.queue;
  jim.flujo.ai.refusesWith = 'No money.';
  await jim.send('first');
  await waitUntil(async () => (await jim.open()).matters.length === 1, { waitingFor: 'the error' });
  await jim.isDone();
  jim.flujo.ai.thinks = true;
  await jim.flujo.api().answerMatter(matterOfEnd(jim.chat), { action: 'retry', id: 'one-press' });
  await jim.isThinkingAbout('first for Jim');
  await jim.flujo.api().answerMatter(matterOfEnd(jim.chat), { action: 'take-back', id: 'one-press' });
  const { row, matters } = await jim.open();
  expect(row).toMatchObject({ status: 'error', lastError: { message: expect.stringContaining('No money.') } });
  expect(matters.map(({ id }) => id)).toEqual([matterOfEnd(jim.chat)]);
});
