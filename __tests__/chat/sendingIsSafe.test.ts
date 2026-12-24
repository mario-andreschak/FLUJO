/**
 * Sending a message is a small, safe step: once FLUJO said it has a message, the message comes to the agent exactly once,
 * whatever happens to the network, the computer or the disk. Everything here runs through the real routes, real runs and
 * real files; only the AI is played.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { addProject, removeProject } from '@/backend/services/projects/projectStore';
import type { ChatSetup, SendMessage } from '@/shared/types/chatPage';
import { RealChatServer, realSetup, type Cut } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
let chat: string;
let chats = 0;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());
beforeEach(() => { chat = `chat-${chats += 1}`; });
afterEach(async () => {
  jest.restoreAllMocks();
  flujo.ai.finishAll();
  await flujo.rest();
});

const message = (clientId: string, more: Partial<SendMessage> = {}): SendMessage =>
  ({ clientId, text: `${clientId} of ${chat}`, when: 'after', setup: realSetup, ...more });
const send = (clientId: string, more?: Partial<SendMessage>) => flujo.api().sendMessage(chat, message(clientId, more));
const open = () => flujo.api().openChat(chat, { limit: 1_000 });
const said = async () => (await open()).messages.filter(({ role }) => role === 'user').map(({ id }) => id);
const waiting = async () => (await open()).outbox.map(({ clientId, state }) => `${clientId} ${state}`);
const isSaid = (...ids: string[]) => waitUntil(async () => (await said()).join() === ids.join(), { waitingFor: `${ids.join()} in the talk` });
const isWorkingOn = (clientId: string) =>
  waitUntil(() => flujo.ai.isThinkingAbout(`${clientId} of ${chat}`), { waitingFor: `the AI to think about ${clientId}` });
const finish = (clientId: string) => flujo.ai.goOn(`${clientId} of ${chat}`);
const howOftenTold = (text: string) => flujo.ai.told.at(-1)!.split(text).length - 1;

describe('the connection', () => {
  const everyStep: Cut[] = [
    { way: 'there', share: 0 }, { way: 'there', share: 0.2 }, { way: 'there', share: 0.99 }, { way: 'there', share: 1 },
    { way: 'back', share: 0 }, { way: 'back', share: 0.5 }, { way: 'back', share: 0.99 },
  ];

  it.each(['now', 'after'] as const)('is cut at every step of 100 messages (%s): each arrives once, in order', async when => {
    const ids = Array.from({ length: 100 }, (_, index) => `message-${String(index).padStart(3, '0')}`);
    for (const [index, id] of ids.entries()) {
      const cuts = index < everyStep.length ? everyStep : [everyStep[index % everyStep.length]];
      for (const cut of cuts) {
        flujo.way.cuts.push(cut);
        await expect(send(id, { when })).rejects.toMatchObject({ name: 'TypeError' });
      }
      expect((await send(id, { when })).entry.clientId).toBe(id);
    }
    expect(flujo.way.cuts).toEqual([]);
    await waitUntil(async () => (await said()).length === 100, { waitingFor: '100 messages in the talk' });
    await flujo.rest();
    expect(await said()).toEqual(ids);
    expect(await waiting()).toEqual([]);
    for (const id of ids) expect(howOftenTold(`${id} of ${chat}`)).toBe(1);
  });
});

it.each(['ask', 'matters', 'never'] as const)('sets a chat with an AI of its own up as its first message says (%s)', async level => {
  const setup: ChatSetup = { answerer: { kind: 'ai', id: 'played', name: '' }, instructions: 'Answer in one word.', apps: [], level };
  await send('first', { setup });
  await isSaid('first');
  expect((await open()).setup).toMatchObject({ answerer: { kind: 'ai', id: 'played', name: 'played' }, instructions: 'Answer in one word.', level });
});

it('works in no folder when its first message names none, also where programs get one of the workspace', async () => {
  const folder = path.join(process.env.FLUJO_DATA_DIR!, '..', 'folder-of-the-workspace');
  await fs.mkdir(folder, { recursive: true });
  const project = await addProject(folder);
  await send('first');
  await isSaid('first');
  expect((await open()).setup).not.toHaveProperty('folder');
  await removeProject(project);
});

it('gives a chat its first words as a name, and later the one its AI thinks of', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  expect((await open()).row.title).toBe(`first of ${chat}`);
  await finish('first');
  await waitUntil(async () => (await open()).row.title === 'Named by its AI', { waitingFor: 'the name from the AI' });
});

describe('two senders at once', () => {
  it('make one chat with both messages', async () => {
    const ids = ['mine', 'yours'];
    await Promise.all(ids.map(id => send(id)));
    await waitUntil(async () => (await said()).length === 2, { waitingFor: 'both messages' });
    expect((await said()).sort()).toEqual(ids);
  });

  it('get the same message in once, and each keeps the order of its own', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    const sender = async (name: string) => {
      for (let index = 0; index < 10; index += 1) await Promise.all([send(`${name}-${index}`), send('both')]);
    };
    await Promise.all([sender('mine'), sender('yours')]);
    const inLine = (await waiting()).map(entry => entry.replace(' waiting', ''));
    expect(inLine.filter(id => id === 'both')).toHaveLength(1);
    for (const name of ['mine', 'yours']) {
      expect(inLine.filter(id => id.startsWith(name))).toEqual(Array.from({ length: 10 }, (_, index) => `${name}-${index}`));
    }
    flujo.ai.finishAll();
    await waitUntil(async () => (await said()).length === 22, { waitingFor: 'all messages in the talk' });
    expect(await said()).toEqual(['first', ...inLine]);
  });
});

it('a message that is written just when the agent has ended goes behind the ones that wait', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  const { withConversationExecutionLock } = flujo.part<typeof import('@/backend/execution/flow/conversationExecutionLock')>(
    'backend/execution/flow/conversationExecutionLock');
  const between = withConversationExecutionLock(chat, () => send('third'));
  await finish('first');
  await between;
  await isWorkingOn('second');
  expect(await said()).toEqual(['first', 'second']);
  flujo.ai.finishAll();
  await isSaid('first', 'second', 'third');
});

describe('a message for now', () => {
  it('reaches the agent while it works, before the ones that wait', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('later');
    await send('now', { when: 'now' });
    await flujo.ai.goOn(`first of ${chat}`, 'So far so good.');
    await isWorkingOn('now');
    await isSaid('first', 'now');
    expect(await waiting()).toEqual(['later waiting']);
    await finish('now');
    await isSaid('first', 'now', 'later');
    await finish('later');
  });

  it('takes the place of an answer the agent waits for, and not of one it is asked for later', async () => {
    const { registerPendingQuestion, listPendingQuestions } =
      flujo.part<typeof import('@/backend/services/questionRegistry')>('backend/services/questionRegistry');
    const ask = (id: string) => registerPendingQuestion(chat, id, [{ prompt: 'Which colour?', options: ['Blue', 'Red'] }]);
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    const answer = ask('colour');
    const { entry } = await send('now', { when: 'now' });
    expect(await answer).toEqual({ action: 'cancel' });
    await waitUntil(() => Date.now() > entry.acceptedAt);
    const later = ask('size');
    await send('last');
    await finish('first');
    await isWorkingOn('now');
    expect(listPendingQuestions(chat).map(({ questionId }) => questionId)).toEqual(['size']);
    await flujo.api().stopChat(chat, { messages: ['now'] });
    expect(await later).toEqual({ action: 'decline' });
  });

  it('can be taken back as long as the agent did not take it', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('now', { when: 'now' });
    await flujo.api().deleteMessage(chat, 'now');
    await finish('first');
    await flujo.rest();
    expect(await said()).toEqual(['first']);
  });
});

describe('a restart', () => {
  it('loses no waiting message and brings none twice', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    for (const id of ['second', 'third']) await send(id);
    await flujo.restart();
    await isWorkingOn('second');
    await isSaid('first', 'second');
    await flujo.restart();
    await isWorkingOn('third');
    await finish('third');
    await flujo.rest();
    expect(await said()).toEqual(['first', 'second', 'third']);
    expect(existsSync(flujo.inDb('chat-outbox', `${chat}.json`))).toBe(false);
  });

  it('between the talk and the list of what waits brings the message once', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('second');
    const file = flujo.inDb('chat-outbox', `${chat}.json`);
    const asItWaited = await fs.readFile(file);
    await finish('first');
    await isWorkingOn('second');
    await finish('second');
    await flujo.rest();
    await fs.writeFile(file, asItWaited);
    await flujo.restart();
    expect(await waiting()).toEqual([]);
    await flujo.rest();
    expect(await said()).toEqual(['first', 'second']);
  });

  it('after Stop leaves the rest waiting', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('second');
    const { run } = await open();
    await flujo.api().stopChat(chat, { run: run!.id, messages: [] });
    await flujo.restart();
    await flujo.rest();
    expect(await waiting()).toEqual(['second waiting']);
    await flujo.api().patchMessage(chat, 'second', { when: 'now' });
    await isWorkingOn('second');
    await finish('second');
    await isSaid('first', 'second');
  });
});

it('Stop ends work that is only about to begin', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await flujo.api().stopChat(chat, { messages: ['first'] });
  await waitUntil(async () => (await open()).run === undefined, { waitingFor: 'the end of the work' });
  await flujo.rest();
  expect(flujo.ai.isThinkingAbout(`first of ${chat}`) && (await open()).run !== undefined).toBe(false);
  expect([...await said(), ...(await waiting()).map(entry => entry.replace(' waiting', ''))]).toEqual(['first']);
});

it('a chat that is deleted takes its waiting messages along and brings them back', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  await flujo.api().deleteChats([chat]);
  await flujo.rest();
  expect(existsSync(flujo.inDb('chat-outbox', `${chat}.json`))).toBe(false);
  await expect(send('third')).rejects.toMatchObject({ status: 410 });
  await flujo.restart();
  await flujo.api().restoreChats([chat]);
  expect(await said()).toEqual(['first']);
  expect(await waiting()).toEqual(['second waiting']);
  await flujo.api().patchMessage(chat, 'second', { when: 'now' });
  await isWorkingOn('second');
});

describe('a full disk', () => {
  /** Every file that is written breaks off in the middle. */
  function fillDisk() {
    const { open: openFile } = fs;
    jest.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const file = await openFile(...args);
      const isWritten = typeof args[1] === 'string' && /[wa]/.test(args[1]);
      if (!isWritten) return file;
      const full = async () => {
        await file.write('{"half').catch(() => undefined);
        throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
      };
      return Object.assign(file, { writeFile: full, appendFile: full, writev: full });
    });
  }

  it('is told to the sender, and nothing is half written', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('second');
    const folder = flujo.inDb('chat-outbox');
    const before = [await fs.readdir(folder), await fs.readFile(`${folder}/${chat}.json`, 'utf8')];
    fillDisk();
    const told = { status: 507, message: 'The disk of the computer FLUJO runs on is full. Nothing was saved.' };
    await expect(send('third')).rejects.toMatchObject(told);
    await expect(flujo.api().patchMessage(chat, 'second', { text: 'Other words' })).rejects.toMatchObject(told);
    await expect(flujo.api().deleteMessage(chat, 'second')).rejects.toMatchObject(told);
    jest.restoreAllMocks();
    expect([await fs.readdir(folder), await fs.readFile(`${folder}/${chat}.json`, 'utf8')]).toEqual(before);
    expect((await open()).outbox).toEqual([expect.objectContaining({ clientId: 'second', text: `second of ${chat}`, state: 'waiting' })]);
    await send('third');
    flujo.ai.finishAll();
    await isSaid('first', 'second', 'third');
  });

  it('makes no chat', async () => {
    fillDisk();
    await expect(send('first')).rejects.toMatchObject({ status: 507 });
    jest.restoreAllMocks();
    await expect(open()).rejects.toMatchObject({ status: 404 });
    expect(existsSync(flujo.inDb('chat-outbox', `${chat}.json`))).toBe(false);
    await send('first');
    await isSaid('first');
  });
});

describe('files', () => {
  const upload = async (name: string, content: string, type = 'text/plain') => {
    const id = randomUUID();
    const response = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, { method: 'PUT', body: content });
    expect(response.status).toBe(200);
    return response.json() as Promise<NonNullable<SendMessage['files']>[number]>;
  };

  it('go along by their name, once, and stay with the chat', async () => {
    const file = await upload('plan.txt', 'Dig the hole on Tuesday.');
    expect(file).toMatchObject({ name: 'plan.txt', size: 24, note: { code: 'text' } });
    flujo.way.cuts.push({ way: 'back', share: 0 });
    await expect(send('first', { files: [file] })).rejects.toMatchObject({ name: 'TypeError' });
    const { entry } = await send('first', { files: [file] });
    expect(entry.files).toEqual([expect.objectContaining({ id: file.id, name: 'plan.txt', uri: expect.stringContaining(file.id) })]);
    await isSaid('first');
    await flujo.rest();
    expect(howOftenTold('Dig the hole on Tuesday.')).toBe(1);
    expect(howOftenTold('plan.txt')).toBeGreaterThan(0);
    const [sent] = (await open()).messages;
    expect(sent.content).toBe(`first of ${chat}`);
    expect(sent.media).toEqual([expect.objectContaining({ name: 'plan.txt', url: entry.files![0].href })]);
    await flujo.restart();
    expect(await (await fetch(entry.files![0].href!)).text()).toBe('Dig the hole on Tuesday.');
  });

  it('that are too long for a message go with their start, and the AI learns where the rest is', async () => {
    const file = await upload('long.txt', 'A long line of words. '.repeat(200_000));
    expect(file.note).toMatchObject({ code: 'text', shortened: { total: 4_400_000 } });
    const { entry } = await send('first', { files: [file] });
    await isSaid('first');
    await flujo.rest();
    expect(flujo.ai.told.at(-1)).toContain(`The whole text is kept with this chat as ${entry.files![0].uri}`);
  });

  it('that never arrived are named, and nothing is sent', async () => {
    const missing = { id: randomUUID(), name: 'lost.pdf' };
    await expect(send('first', { files: [missing] })).rejects.toMatchObject({ status: 400, message: 'lost.pdf is not here.' });
    await expect(open()).rejects.toMatchObject({ status: 404 });
  });
});

it('a message works for the person who sent it, also after a restart', async () => {
  const { currentAutomationStarter } = flujo.part<typeof import('@/backend/services/accounts/context')>('backend/services/accounts/context');
  const { readChatNews } = flujo.part<typeof import('@/backend/execution/flow/chatNews')>('backend/execution/flow/chatNews');
  const { sendMessage } = flujo.part<typeof import('@/backend/execution/flow/chatMessages')>('backend/execution/flow/chatMessages');
  const starters: Array<string | undefined> = [];
  readChatNews('test', event => {
    if (event.type === 'run:start' && event.conversationId === chat) starters.push(currentAutomationStarter());
  });
  await sendMessage(chat, message('hers'), 'anna');
  await sendMessage(chat, message('his'), 'ben');
  await sendMessage(chat, message('nobodys'));
  await isSaid('hers', 'his', 'nobodys');
  await flujo.rest();
  expect(starters).toEqual(['anna', 'ben', undefined]);

  flujo.ai.thinks = true;
  await sendMessage(chat, message('again-hers'), 'anna');
  await isWorkingOn('again-hers');
  await sendMessage(chat, message('again-his'), 'ben');
  expect(JSON.parse(await fs.readFile(flujo.inDb('chat-outbox', `${chat}.json`), 'utf8'))).toMatchObject({ messages: [{ clientId: 'again-his', sentBy: 'ben' }] });
});

it('when the AI refuses, the message stays in the talk and the rest waits for the person', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  flujo.ai.refusesWith = 'This account has no money.';
  await flujo.ai.goOn(`first of ${chat}`, [{ name: 'question', args: { questions: [{ prompt: 'Go on?', options: ['Yes'] }] } }]);
  await waitUntil(async () => (await open()).matters.length === 1, { waitingFor: 'the question' });
  await flujo.api().answerMatter((await open()).matters[0].id, { action: 'answer', answers: [['Yes']] });
  await waitUntil(async () => (await open()).row.status === 'error', { waitingFor: 'the error' });
  await flujo.rest();
  expect(await said()).toEqual(['first']);
  expect(await waiting()).toEqual(['second waiting']);
  await flujo.api().patchMessage(chat, 'second', { when: 'now' });
  await isWorkingOn('second');
  await finish('second');
  await isSaid('first', 'second');
});

it('the way of the old chat page works beside it, and no message appears twice', async () => {
  await send('first');
  await waitUntil(async () => (await open()).messages.length === 2, { waitingFor: 'the answer' });
  await flujo.rest();
  const { row } = await open();
  const response = await fetch('/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'flow-Agent', flujo: true, processNodeId: null, conversation_id: chat, stream: false, metadata: { flujo: 'true', conversationId: chat },
      messages: [{ id: 'old-way', role: 'user', content: `old-way of ${chat}`, timestamp: Date.now() }],
    }),
  });
  expect({ status: response.status, chat: row.id }).toEqual({ status: 200, chat });
  await send('third');
  await isSaid('first', 'old-way', 'third');
  expect((await send('old-way')).entry).toMatchObject({ clientId: 'old-way', state: 'delivered' });
  await flujo.rest();
  expect(await said()).toEqual(['first', 'old-way', 'third']);
});
