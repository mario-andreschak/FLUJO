/**
 * Sending a message is a small, safe step: once FLUJO said it has a message, the message comes to the agent exactly once,
 * whatever happens to the network, the computer or the disk. Everything here runs through the real routes, real runs and
 * real files; only the AI is played.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import { addProject, removeProject } from '@/backend/services/projects/projectStore';
import { filesOf } from '@/frontend/chat/talk/messageContent';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ChatSetup, SendMessage } from '@/shared/types/chatPage';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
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
const said = async () => (await open()).messages.filter(({ role, flujoNotice }) => role === 'user' && !flujoNotice).map(({ id }) => id);
const waiting = async () => (await open()).outbox.map(({ clientId, state }) => `${clientId} ${state}`);
const isSaid = (...ids: string[]) => waitUntil(async () => (await said()).join() === ids.join(), { waitingFor: `${ids.join()} in the talk` });
const isWorkingOn = (clientId: string) =>
  waitUntil(() => flujo.ai.isThinkingAbout(`${clientId} of ${chat}`), { waitingFor: `the AI to think about ${clientId}` });
const finish = (clientId: string) => flujo.ai.goOn(`${clientId} of ${chat}`);
const howOftenTold = (text: string) => flujo.ai.told.at(-1)!.split(text).length - 1;
const outboxFile = () => flujo.inDb('chat-outbox', `${chat}.json`);
const theAiAsks = (clientId: string) =>
  flujo.ai.goOn(`${clientId} of ${chat}`, [{ name: 'question', args: { questions: [{ prompt: 'Go on?', options: ['Yes'] }] } }]);
/** Like an app: what it shows goes along with the message. */
const appContexts = { 'map::ui://map/view': { structuredContent: { place: 'Bogota' } } };

const upload = async (name: string, content: string | Buffer<ArrayBuffer>, type = 'text/plain') => {
  const id = randomUUID();
  const response = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, { method: 'PUT', body: content });
  expect(response.status).toBe(200);
  return response.json() as Promise<NonNullable<SendMessage['files']>[number]>;
};

const sendAsOtherPrograms = (clientId: string, content: unknown = `${clientId} of ${chat}`) => fetch('/v1/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    model: 'flow-Agent', flujo: true, processNodeId: null, conversation_id: chat, stream: false, metadata: { flujo: 'true', conversationId: chat },
    messages: [{ id: clientId, role: 'user', content, timestamp: Date.now() }],
  }),
});

describe('the connection', () => {
  it('brings a large answer whole', async () => {
    const { href } = await upload('film.bin', Buffer.alloc(16 * 1024 * 1024, 7), 'application/octet-stream');
    for (let time = 0; time < 5; time += 1) {
      const answer = await fetch(href!);
      expect((await answer.arrayBuffer()).byteLength).toBe(16 * 1024 * 1024);
    }
  });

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

it.each(['ask', 'matters', 'never'] as const)('sets a chat up as its first message says (%s)', async level => {
  const setup: ChatSetup = {
    answerer: { kind: 'ai', id: 'played', name: '' }, instructions: 'Answer in one word.', apps: [], level, options: { temperature: 0.3 },
  };
  await send('first', { setup });
  await isSaid('first');
  expect((await open()).setup).toEqual({ ...setup, answerer: { kind: 'ai', id: 'played', name: 'played' } });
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

it('stops the work of the next message before its first step when the person asked for that, and only of that one', async () => {
  const test = (address: string) => fetch(`/v1/chat/conversations/${chat}/debug/${address}`, { method: 'POST' });
  await send('first');
  await isSaid('first');
  await flujo.rest();
  flujo.ai.thinks = true;
  expect((await test('attach')).status).toBe(200);
  await send('second');
  await waitUntil(async () => (await open()).row.status === 'paused_debug', { waitingFor: 'the pause' });
  expect(flujo.ai.isThinkingAbout(`second of ${chat}`)).toBe(false);
  const goesOn = test('continue');
  await isWorkingOn('second');
  finish('second');
  expect((await goesOn).status).toBe(200);
  await flujo.rest();
  await send('third');
  await isWorkingOn('third');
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

  it('is not held back by an older one that waits for work of its own', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('with-app', { when: 'now', appContexts });
    await send('now', { when: 'now' });
    await finish('first');
    await isWorkingOn('now');
    expect(await said()).toEqual(['first', 'now']);
    await finish('now');
    await isWorkingOn('with-app');
    expect(await said()).toEqual(['first', 'now', 'with-app']);
  });

  it('takes the place of an answer, also behind one that was written before the question', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('with-app', { when: 'now', appContexts });
    await theAiAsks('first');
    const saved = async () => JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8')) as SharedState;
    await waitUntil(async () => (await saved()).pendingInputs?.length === 1, { waitingFor: 'the question to be saved' });
    await flujo.restart();
    expect(await waiting()).toEqual(['with-app waiting']);
    expect((await open()).matters).toHaveLength(1);
    await send('now', { when: 'now' });
    await isWorkingOn('now');
    expect(await said()).toEqual(['first', 'now']);
    flujo.ai.finishAll();
    await isSaid('first', 'now', 'with-app');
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
    await finish('first');
    await isWorkingOn('second');
    await isSaid('first', 'second');
    await flujo.restart();
    await finish('second');
    await isWorkingOn('third');
    await finish('third');
    await flujo.rest();
    expect(await said()).toEqual(['first', 'second', 'third']);
    expect(existsSync(flujo.inDb('chat-outbox', `${chat}.json`))).toBe(false);
  });

  it('brings what waits in one chat also while another chat cannot be read', async () => {
    flujo.ai.thinks = true;
    const [stuck, other] = [chat, `${chat}-other`];
    for (chat of [stuck, other]) {
      await send('first');
      await isWorkingOn('first');
      await send('second');
    }
    jest.spyOn(flujo, 'goOnWithLeftWork').mockResolvedValueOnce(undefined);
    await flujo.restart();
    const { inOutboxLane } = flujo.part<typeof import('@/backend/execution/flow/chatOutboxStore')>('backend/execution/flow/chatOutboxStore');
    let letGo = () => {};
    void inOutboxLane(stuck, () => new Promise<void>(resolve => { letGo = resolve; }));
    flujo.ai.finishAll();
    await flujo.goOnWithLeftWork({ full: true });
    await isSaid('first', 'second');
    letGo();
    chat = stuck;
    await isSaid('first', 'second');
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

  it.each([
    ['a new message', () => send('third', { when: 'now' }), ['third', 'second']],
    ['a waiting message sent now', () => flujo.api().patchMessage(chat, 'second', { when: 'now' }), ['second']],
  ] as const)('after Stop brings %s, although the work on it had not begun', async (_what, goOn, brought) => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('second');
    await flujo.api().stopChat(chat, { messages: ['first'] });
    await flujo.rest();
    const { withConversationExecutionLock } = flujo.part<typeof import('@/backend/execution/flow/conversationExecutionLock')>(
      'backend/execution/flow/conversationExecutionLock');
    void withConversationExecutionLock(chat, () => new Promise(() => undefined));
    await goOn();
    await flujo.restart();
    await isWorkingOn(brought[0]);
    flujo.ai.finishAll();
    await isSaid('first', ...brought);
  });
});

describe('a damaged chat', () => {
  const chatFile = () => flujo.inDb('conversations', `${chat}.json`);
  const copies = async () => (await fs.readdir(flujo.inDb('conversations'))).filter(name => name.startsWith(`${chat}.json.corrupted.`));

  it('is copied once, and what waits in it goes out when it is whole again and the person goes on', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    await send('second');
    const whole = await fs.readFile(chatFile());
    await flujo.restart(() => fs.writeFile(chatFile(), whole.subarray(0, whole.length / 2)));
    await flujo.rest();
    await expect(send('third')).rejects.toBeDefined();
    await flujo.rest();
    expect(await copies()).toHaveLength(1);
    expect(await fs.readFile(flujo.inDb('conversations', (await copies())[0]))).toEqual(whole.subarray(0, whole.length / 2));
    await fs.writeFile(chatFile(), whole);
    await send('third');
    await flujo.goOnWithLeftWork();
    await finish('first');
    await isWorkingOn('second');
    flujo.ai.finishAll();
    await isSaid('first', 'second', 'third');
  });
});

describe('a damaged file with what waits', () => {
  const setAside = async () => (await fs.readdir(flujo.inDb('chat-outbox'))).filter(name => name.startsWith(`${chat}.json.corrupted.`));
  const damage = () => fs.writeFile(outboxFile(), Buffer.alloc(300));

  beforeEach(async () => {
    await send('first');
    await isSaid('first');
    await flujo.rest();
    await flujo.restart();
    await fs.mkdir(flujo.inDb('chat-outbox'), { recursive: true });
    await damage();
  });

  it('is set aside once, the person is told, and the chat goes on', async () => {
    expect(await waiting()).toEqual([]);
    expect(await setAside()).toHaveLength(1);
    await send('second');
    await isSaid('first', 'second');
    await flujo.rest();
    await flujo.restart();
    expect(await said()).toEqual(['first', 'second']);
    expect(await setAside()).toHaveLength(1);
    const { ticketService } = flujo.part<typeof import('@/backend/services/ticket')>('backend/services/ticket');
    const { items } = await ticketService.listTickets();
    expect(items.filter(({ conversationId }) => conversationId === chat)).toEqual([
      expect.objectContaining({ title: 'Waiting messages could not be read', message: expect.stringContaining((await setAside())[0]) }),
    ]);
  });

  it('refuses no message', async () => {
    await send('second');
    await isSaid('first', 'second');
  });

  it('does not keep Stop from working, nor the chat from being deleted', async () => {
    flujo.ai.thinks = true;
    const answer = sendAsOtherPrograms('of-another-program');
    await isWorkingOn('of-another-program');
    await flujo.api().stopChat(chat, { messages: ['of-another-program'] });
    await answer;
    await flujo.rest();
    expect((await open()).row.recovery?.classification).toBe('cancelled');
    await flujo.restart();
    await damage();
    await flujo.api().deleteChats([chat]);
    await expect(open()).rejects.toMatchObject({ status: 410 });
  });
});

it('Stop pressed while the work before is just ending keeps the message waiting', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  const { withConversationExecutionLock } = flujo.part<typeof import('@/backend/execution/flow/conversationExecutionLock')>(
    'backend/execution/flow/conversationExecutionLock');
  const between = withConversationExecutionLock(chat, async () => {
    expect((await open()).run).toBeUndefined();
    await flujo.api().stopChat(chat, { messages: ['second'] });
  });
  await finish('first');
  await between;
  await flujo.rest();
  expect(await said()).toEqual(['first']);
  expect(await waiting()).toEqual(['second waiting']);
  await send('third');
  await isWorkingOn('third');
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
  await finish('first');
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
    const told = { status: 507, words: 'The disk of the computer FLUJO runs on is full. Nothing was saved.' };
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

/** A Word document with this many lines. */
const documentOf = (lines: number) => new JSZip().file('word/document.xml', [
  '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>',
  ...Array.from({ length: lines }, (_, line) => `<w:p><w:r><w:t>Line ${line} of the plan</w:t></w:r></w:p>`),
  '</w:body></w:document>',
].join('')).generateAsync({ type: 'nodebuffer' }) as Promise<Buffer<ArrayBuffer>>;

describe('files', () => {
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

  it('of a long document stay as they are beside its whole text', async () => {
    await saveItem(StorageKey.SPEECH_SETTINGS, { chatAttachments: { maxTextCharacters: 10_000 } });
    const long = await documentOf(3_000);
    const { entry } = await send('first', { files: [await upload('plan.docx', long)] });
    await isSaid('first');
    await flujo.rest();
    await saveItem(StorageKey.SPEECH_SETTINGS, {});
    expect(flujo.ai.told.at(-1)).toContain('The whole text is kept with this chat as ');
    expect(Buffer.from(await (await fetch(entry.files![0].href!)).arrayBuffer()).equals(long)).toBe(true);
  });

  it.each(['goes on in another version of the chat', 'comes into the same chat again'])('go along when their message is corrected and %s', async where => {
    await send('first', { files: [await upload('plan.txt', 'Dig the hole on Tuesday.')] });
    await isSaid('first');
    await flujo.rest();
    const files = filesOf((await open()).messages[0]);
    if (where === 'goes on in another version of the chat') {
      const before = chat;
      chat = `${chat}-corrected`;
      await flujo.api().correctMessage(before, 'first', chat);
    }
    const { entry } = await send('better', { when: 'now', files });
    await isSaid(...where === 'goes on in another version of the chat' ? ['better'] : ['first', 'better']);
    await flujo.rest();
    expect(entry.files).toEqual([expect.objectContaining({ name: 'plan.txt', uri: expect.stringContaining(`flujo://run/${chat}/`) })]);
    expect(flujo.ai.told.at(-1)!.split(`better of ${chat}`)[1]).toContain('Dig the hole on Tuesday.');
    expect(await (await fetch(entry.files![0].href!)).text()).toBe('Dig the hole on Tuesday.');
  });

  it('of a message that holds the whole picture itself, as older chats do, go along with its correction', async () => {
    const picture = await fs.readFile(path.join(__dirname, '..', 'fixtures', 'chat-attachments', 'sample.bmp'));
    await send('first');
    await isSaid('first');
    await flujo.rest();
    await sendAsOtherPrograms('second', [
      { type: 'text', text: `second of ${chat}` },
      { type: 'image_url', image_url: { url: `data:image/bmp;base64,${picture.toString('base64')}` } },
    ]);
    await flujo.rest();
    const files = filesOf((await open()).messages.find(({ id }) => id === 'second')!);
    const before = chat;
    chat = `${chat}-corrected`;
    await flujo.api().correctMessage(before, 'second', chat);
    const { entry } = await send('better', { when: 'now', files });
    await isSaid('first', 'better');
    expect(entry.files).toEqual([expect.objectContaining({ name: 'image.bmp', mimeType: 'image/bmp', size: picture.length })]);
    expect(Buffer.from(await (await fetch(entry.files![0].href!)).arrayBuffer()).equals(picture)).toBe(true);
  });

  it('keep nobody waiting while they are read', async () => {
    flujo.ai.thinks = true;
    await send('first');
    await isWorkingOn('first');
    const file = await upload('plan.txt', 'Dig the hole on Tuesday.');
    let goOn: () => void = () => undefined;
    const isRead = new Promise<void>(resolve => { goOn = resolve; });
    let isBeingRead = false;
    const { readFile } = fs;
    jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
      if (String(args[0]).includes(chat) && String(args[0]).includes(file.id)) {
        isBeingRead = true;
        await isRead;
      }
      return readFile(...args);
    }) as typeof readFile);
    await send('now', { when: 'now', files: [file] });
    await waitUntil(() => isBeingRead, { waitingFor: 'the file to be read' });
    expect(await waiting()).toEqual(['now waiting']);
    await flujo.api().stopChat(chat, { messages: ['first'] });
    await waitUntil(async () => (await open()).run === undefined, { waitingFor: 'the end of the work' });
    goOn();
    await flujo.rest();
    expect(await said()).toEqual(['first']);
    expect(await waiting()).toEqual(['now waiting']);
  });

  it('that never arrived are named, and nothing is sent', async () => {
    const missing = { id: randomUUID(), name: 'lost.pdf' };
    await expect(send('first', { files: [missing] })).rejects.toMatchObject({ status: 400, words: 'lost.pdf is not here.' });
    await expect(open()).rejects.toMatchObject({ status: 404 });
  });
});

it('a file with what waits that cannot be read at this moment is tried again until its messages are delivered', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  const { readFile } = fs;
  let refusals = 3;
  jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
    if (refusals > 0 && String(args[0]) === outboxFile()) {
      refusals -= 1;
      throw Object.assign(new Error('EIO: i/o error, read'), { code: 'EIO' });
    }
    return readFile(...args);
  }) as typeof readFile);
  await flujo.restart();
  await finish('first');
  await isWorkingOn('second');
  expect(refusals).toBe(0);
});

it('one outbox scan retries a lasting storage error while later sweeps join it', async () => {
  const { startChatDelivery } = flujo.part<typeof import('@/backend/execution/flow/chatDelivery')>('backend/execution/flow/chatDelivery');
  const { readdir } = fs;
  const mayRead = Promise.withResolvers<void>();
  let scans = 0;
  jest.spyOn(fs, 'readdir').mockImplementation((async (...args: Parameters<typeof readdir>) => {
    if (String(args[0]) !== flujo.inDb('chat-outbox')) return readdir(...args);
    scans += 1;
    if (scans === 1) throw Object.assign(new Error('EIO: i/o error, scandir'), { code: 'EIO' });
    await mayRead.promise;
    return [];
  }) as typeof readdir);

  const first = startChatDelivery();
  await waitUntil(() => scans === 2, { waitingFor: 'the outbox scan to retry' });
  const later = startChatDelivery();
  try {
    await new Promise(resolve => setImmediate(resolve));
    expect(scans).toBe(2);
  } finally {
    mayRead.resolve();
    await Promise.all([first, later]);
  }
});

it('repairs a plain file in place of the outbox folder and releases the shared scan', async () => {
  const { startChatDelivery } = flujo.part<typeof import('@/backend/execution/flow/chatDelivery')>('backend/execution/flow/chatDelivery');
  const folder = flujo.inDb('chat-outbox');
  const parent = path.dirname(folder);
  const before = new Set(await fs.readdir(parent));
  await fs.rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await fs.writeFile(folder, 'not an outbox folder');

  const scan = startChatDelivery();
  try {
    await waitUntil(async () => fs.lstat(folder).then(stat => stat.isDirectory(), () => false), {
      waitingFor: 'the outbox folder to be repaired',
      timeoutMs: 2_000,
    });
    const moved = (await fs.readdir(parent)).filter(name =>
      !before.has(name) && name.startsWith('chat-outbox.corrupted.') && name.endsWith('.bak'));
    expect(moved).toHaveLength(1);
    expect(await fs.readFile(path.join(parent, moved[0]), 'utf8')).toBe('not an outbox folder');
    await expect(scan).resolves.toBeUndefined();
    await expect(startChatDelivery()).resolves.toBeUndefined();
  } finally {
    const repaired = await fs.lstat(folder).catch(() => undefined);
    if (!repaired?.isDirectory()) {
      await fs.rm(folder, { force: true });
      await fs.mkdir(folder, { recursive: true });
    }
    await scan;
  }
});

it('a message the agent could not take says so, and the ones behind it wait, also after a restart', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second', { files: [await upload('plan.txt', 'Dig the hole on Tuesday.')] });
  await send('third');
  await fs.rm(flujo.inDb('run-resources', chat), { recursive: true, maxRetries: 10, retryDelay: 100 });
  await finish('first');
  await flujo.rest();
  expect(await waiting()).toEqual(['second failed', 'third waiting']);
  expect((await open()).outbox[0]).not.toHaveProperty('reason');
  await flujo.restart();
  await flujo.rest();
  expect(await waiting()).toEqual(['second failed', 'third waiting']);
  await flujo.api().deleteMessage(chat, 'second');
  await isWorkingOn('third');
  expect(await said()).toEqual(['first', 'third']);
});

it('a message works with the rights of the machine that sent it', async () => {
  const { linkedMachineMark, runForLinkedMachine } = flujo.part<typeof import('@/backend/services/fleet/fleetCaller')>('backend/services/fleet/fleetCaller');
  const { readChatNews } = flujo.part<typeof import('@/backend/execution/flow/chatNews')>('backend/execution/flow/chatNews');
  const { sendMessage } = flujo.part<typeof import('@/backend/execution/flow/chatMessages')>('backend/execution/flow/chatMessages');
  const machines: Array<string | undefined> = [];
  readChatNews('test', event => {
    if (event.type === 'run:start' && event.conversationId === chat) machines.push(linkedMachineMark());
  });
  flujo.ai.thinks = true;
  await sendMessage(chat, message('mine'));
  await isWorkingOn('mine');
  await runForLinkedMachine('phone', () => sendMessage(chat, message('from-phone', { when: 'now' })));
  await finish('mine');
  await isWorkingOn('from-phone');
  expect(machines).toEqual([undefined, 'phone']);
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

describe('two people in one chat', () => {
  const chatMessages = () => flujo.part<typeof import('@/backend/execution/flow/chatMessages')>('backend/execution/flow/chatMessages');
  const context = () => flujo.part<typeof import('@/backend/services/accounts/context')>('backend/services/accounts/context');
  /** For whom each run works, in the order in which they began. */
  const watchPeople = () => {
    const { readChatNews } = flujo.part<typeof import('@/backend/execution/flow/chatNews')>('backend/execution/flow/chatNews');
    const people: Array<string | undefined> = [];
    const { currentStarter } = context();
    readChatNews('test', event => {
      if (event.type === 'run:start' && event.conversationId === chat) people.push(currentStarter());
    });
    return people;
  };

  it('what one writes while the agent works for the other gets work of its own', async () => {
    const people = watchPeople();
    flujo.ai.thinks = true;
    await chatMessages().sendMessage(chat, message('bens'), 'ben');
    await isWorkingOn('bens');
    await chatMessages().sendMessage(chat, message('cleos', { when: 'now' }), 'cleo');
    await chatMessages().sendMessage(chat, message('bens-second', { when: 'now' }), 'ben');
    await finish('bens');
    await isWorkingOn('bens-second');
    expect(await said()).toEqual(['bens', 'bens-second']);
    expect(people).toEqual(['ben']);
    await finish('bens-second');
    await isWorkingOn('cleos');
    expect(people).toEqual(['ben', 'cleo']);
  });

  it('a waiting message is from whoever wrote its words', async () => {
    const people = watchPeople();
    flujo.ai.thinks = true;
    await chatMessages().sendMessage(chat, message('first'), 'ben');
    await isWorkingOn('first');
    await chatMessages().sendMessage(chat, message('second'), 'ben');
    await chatMessages().sendMessage(chat, message('third'), 'ben');
    await context().runForAutomationStarter('cleo', async () => {
      await chatMessages().patchMessage(chat, 'second', { text: `new words of ${chat}` });
      await chatMessages().patchMessage(chat, 'third', { when: 'after' });
    });
    await finish('first');
    await waitUntil(() => flujo.ai.isThinkingAbout(`new words of ${chat}`), { waitingFor: 'the AI to think about the new words' });
    await flujo.ai.goOn(`new words of ${chat}`);
    await isWorkingOn('third');
    expect(people).toEqual(['ben', 'cleo', 'ben']);
  });
});

it('when the AI refuses, the message stays in the talk and the rest waits for the person', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isWorkingOn('first');
  await send('second');
  flujo.ai.refusesWith = 'This account has no money.';
  await theAiAsks('first');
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

it('the way of other programs works beside it, and no message appears twice', async () => {
  await send('first');
  await waitUntil(async () => (await open()).messages.length === 2, { waitingFor: 'the answer' });
  await flujo.rest();
  const { row } = await open();
  const response = await sendAsOtherPrograms('of-another-program');
  expect({ status: response.status, chat: row.id }).toEqual({ status: 200, chat });
  await send('third');
  await isSaid('first', 'of-another-program', 'third');
  expect((await send('of-another-program')).entry).toMatchObject({ clientId: 'of-another-program', state: 'delivered' });
  await flujo.rest();
  expect(await said()).toEqual(['first', 'of-another-program', 'third']);
});
