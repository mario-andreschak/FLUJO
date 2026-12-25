/** An agent with memory has an inbox of its own. Its chat takes messages in the same safe step as every other chat. */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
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

describe.each(['queue', 'related_only'] as const)('a message that waits for him while he is switched off (%s)', policy => {
  let tests = 0;

  beforeEach(async () => {
    tests += 1;
    jim.chat = `off-${policy}-${tests}`;
    jim.setup = jim.setups[policy];
    await jim.send('hello');
    await jim.isSaid('hello');
    await jim.isDone();
    await jim.turn('disabled');
    await jim.send('waits');
    await jim.isInHisInbox();
    await jim.send('second');
    expect(await jim.waiting()).toEqual(['waits waiting', 'second waiting']);
  });
  afterEach(() => jim.turn('idle'));

  it('comes to him once, also after a restart', async () => {
    await jim.flujo.restart();
    expect(await jim.waiting()).toEqual(['waits waiting', 'second waiting']);
    await jim.turn('idle');
    await jim.isSaid('hello', 'waits', 'second');
    await jim.flujo.rest();
    expect(await jim.said()).toEqual(['hello', 'waits', 'second']);
    expect(await jim.waiting()).toEqual([]);
  });

  it('goes on waiting after Stop until the person says something', async () => {
    await jim.flujo.api().stopChat(jim.chat, { messages: ['waits'] });
    await jim.flujo.restart();
    await jim.turn('idle');
    await jim.flujo.rest();
    expect(await jim.said()).toEqual(['hello']);
    expect(await jim.waiting()).toEqual(['waits waiting', 'second waiting']);
    await jim.flujo.api().patchMessage(jim.chat, 'waits', { when: 'now' });
    await jim.isSaid('hello', 'waits', 'second');
  });
});

describe.each(['queue', 'related_only'] as const)('a message that waits for him while he works elsewhere (%s)', policy => {
  let elsewhere: string;
  let tests = 0;

  beforeEach(async () => {
    tests += 1;
    jim.chat = `here-${policy}-${tests}`;
    elsewhere = `elsewhere-${policy}-${tests}`;
    jim.setup = jim.setups[policy];
    jim.flujo.ai.thinks = true;
    await jim.send(elsewhere, {}, elsewhere);
    await jim.isThinkingAbout(`${elsewhere} for Jim`);
    await jim.send('waits');
    await jim.isInHisInbox();
    expect(await jim.waiting()).toEqual(['waits waiting']);
  });

  it('is held by Stop, and he works on in the other chat', async () => {
    await jim.flujo.api().stopChat(jim.chat, { messages: ['waits'] });
    expect(await jim.waiting()).toEqual(['waits waiting']);
    expect(jim.flujo.ai.isThinkingAbout(`${elsewhere} for Jim`)).toBe(true);
    jim.flujo.ai.finishAll();
    await jim.flujo.rest();
    expect(await jim.said()).toEqual([]);
    await jim.send('again');
    await jim.isSaid('again', 'waits');
  });

  it('can be changed and taken back', async () => {
    await jim.send('second');
    await jim.flujo.api().patchMessage(jim.chat, 'waits', { text: 'Other words for Jim' });
    await jim.flujo.api().deleteMessage(jim.chat, 'second');
    await jim.isInHisInbox();
    expect((await jim.open()).outbox).toEqual([expect.objectContaining({ clientId: 'waits', text: 'Other words for Jim', state: 'waiting' })]);
    jim.flujo.ai.finishAll();
    await jim.isSaid('waits');
    await jim.flujo.rest();
    expect(await jim.said()).toEqual(['waits']);
    expect((await jim.open()).messages[0].content).toBe('Other words for Jim');
  });

  it('is sent again when his work on it was called off', async () => {
    const entry = (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id)).find(({ state }) => state === 'queued')!;
    await jim.dispatcher().cancelPersonaFlowDispatchById({ personaId: jim.setup.answerer.id, dispatchId: entry.id, reason: 'Called off.' });
    await waitUntil(async () => (await jim.waiting()).join() === 'waits failed', { waitingFor: 'the message to say so' });
    await jim.flujo.api().patchMessage(jim.chat, 'waits', { when: 'after' });
    jim.flujo.ai.finishAll();
    await jim.isSaid('waits');
  });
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
