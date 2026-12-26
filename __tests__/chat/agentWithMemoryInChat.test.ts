/** An agent with memory answers in the same chats as everybody else, and remembers only what it answered itself. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chatForNextMessage } from '@/backend/execution/flow/chatSetup/changeSetup';
import { loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import { appendRawForState, flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { persistConversationAtRest } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import { flowService } from '@/backend/services/flow';
import {
  createPersonaFromRole, deletePersona, listPersonaFlowDispatches, listPersonas, PersonaDeletionConflictError, previewPersonaDeletion,
  pumpPersonaFlowDispatches,
} from '@/backend/services/enduringAgents';
import { buildMemoryMaintenancePlan } from '@/backend/services/enduringAgents/memoryMaintenance';
import { listPersonaActivities } from '@/backend/services/enduringAgents/store';
import { ensureTestRole, TEST_ROLE_VERSION_ID } from '../enduringAgents/fixtures/personaFactory';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';
import { makeLocalRequest } from '../utils/localRequest';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(180_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  await chats.connectAi('two');
  await chats.saveAgent('first', 'one', 'I am the first agent.');
  await chats.saveAgent('core', 'two', 'I am an agent with memory.');
  await ensureTestRole();
});
/** They look back on what they did, and the data folder goes right after the last test. */
afterEach(async () => {
  chats.letAnswer();
  await Promise.all((await listPersonas()).map(({ id }) => pumpPersonaFlowDispatches(id)));
});
afterAll(() => chats.stop());

const newPersona = async (name: string, coreFlowRef = 'core') =>
  (await createPersonaFromRole({ name, roleVersionId: TEST_ROLE_VERSION_ID, coreFlowRef })).persona.id;
const memory = (id: string) => ({ kind: 'memory', id });
const ai = (id: string) => ({ kind: 'ai', id });
const answersOf = async (chat: string) =>
  (await chats.read(chat)).messages.flatMap(({ answeredBy }) => answeredBy ? [[answeredBy.kind, answeredBy.id, answeredBy.name]] : []);
const saved = async (chat: string) => (await loadConversationFile<SharedState | undefined>(chat, undefined))!;
const isAsked = (text: string) => waitUntil(() => chats.asked.some(({ said }) => said.includes(text)), { waitingFor: `"${text}" to reach the AI` });
const toldWith = (text: string) => chats.asked.findLast(({ said }) => said.includes(text))!.said;
const waitsInLine = (persona: string, chat: string) => waitUntil(async () => (await listPersonaFlowDispatches(persona))
  .some(({ state, flowInput }) => state === 'queued' && flowInput?.conversationId === chat), { waitingFor: 'the message to wait' });
const waiting = async (chat: string) => { await flushConversationLog(chat).catch(() => undefined); };

it('answers between others, with the whole talk before it, and remembers its own turns only', async () => {
  const jim = await newPersona('Jim');
  await chats.newChat('mixed');
  await chats.setup('mixed', { answerer: ai('one') });
  await chats.ask('mixed', 'A secret for the first AI');
  expect((await chats.setup('mixed', { answerer: memory(jim) })).answerer).toEqual({ kind: 'memory', id: jim, name: 'Jim' });
  await chats.ask('mixed', 'Hello Jim', { personaId: jim });
  expect(chats.asked.at(-1)!.said).toMatch(/A secret for the first AI[^]*Hello Jim/);
  await chats.setup('mixed', { answerer: ai('one') });
  await chats.ask('mixed', 'Back to the first AI');
  const { messages } = await chats.read('mixed');
  expect((await chats.disableMessage('mixed', messages.at(-1)!.id)).status).toBe(200);
  expect((await chats.read('mixed')).messages.at(-1)).toMatchObject({ disabled: true });

  expect(await answersOf('mixed')).toEqual([['ai', 'one', 'AI one'], ['memory', jim, 'Jim'], ['ai', 'one', 'AI one']]);
  const plan = await buildMemoryMaintenancePlan({
    sourceDispatchId: 'dispatch', sourceActivityId: 'activity', sourceKind: 'chat', conversationId: 'mixed', personaId: jim,
  });
  expect(plan?.evidence.map(({ content }) => content)).toEqual(['Hello Jim', 'Answer of two']);

  const state = await saved('mixed');
  expect(isAnsweredByPersona(state)).toBe(false);
  expect(isPersonaOwnedConversationState(state)).toBe(true);
});

it('gets a name for its chat from its AI, which it neither remembers nor counts as its own work', async () => {
  const kim = await newPersona('Kim');
  await chats.newChat('named', { title: 'New Conversation' });
  await chats.setup('named', { answerer: memory(kim) });
  await chats.ask('named', 'Hello Kim', { personaId: kim });
  await waitUntil(async () => (await saved('named')).title === 'A chat with AIs', { waitingFor: 'the name of the chat' });

  await pumpPersonaFlowDispatches(kim);
  const lookingBack = 'maintenance';
  expect((await listPersonaActivities(kim)).filter(({ kind }) => kind !== lookingBack)).toHaveLength(1);
  const plan = await buildMemoryMaintenancePlan({
    sourceDispatchId: 'dispatch', sourceActivityId: 'activity', sourceKind: 'chat', conversationId: 'named', personaId: kim,
  });
  expect(plan?.evidence.map(({ content }) => content)).toEqual(['Hello Kim', 'Answer of two']);
  await chats.ask('named', 'And now?', { personaId: kim });
  expect((await saved('named')).title).toBe('A chat with AIs');
});

it('leaves no trace of itself when it is deleted, and the chat goes on', async () => {
  const ann = await newPersona('Ann');
  await chats.newChat('left');
  await chats.setup('left', { answerer: memory(ann) });
  await chats.ask('left', 'Hello Ann', { personaId: ann });
  await chats.setup('left', { answerer: ai('one') });
  await chats.newChat('stayed');
  await chats.setup('stayed', { answerer: memory(ann) });
  await chats.ask('stayed', 'Hello again', { personaId: ann });

  await waitUntil(async () => {
    const { previewToken } = await previewPersonaDeletion(ann);
    return deletePersona(ann, { previewToken, archivePolicy: 'anonymize', confirmation: 'DELETE' }).then(() => true, error => {
      if (error instanceof PersonaDeletionConflictError) return false;
      throw error;
    });
  }, { timeoutMs: 60_000, waitingFor: 'the agent with memory to be deleted' });
  await waiting('left');
  const data = process.env.FLUJO_DATA_DIR!;
  const files = (await fs.readdir(data, { recursive: true, withFileTypes: true }))
    .filter(entry => entry.isFile() && /[\\/]left([\\/.]|$)/.test(path.join(entry.parentPath, entry.name)));
  const texts = await Promise.all(files.map(entry => fs.readFile(path.join(entry.parentPath, entry.name), 'utf8')));
  expect(texts.some(text => text.includes('memory-1'))).toBe(true);
  for (const text of texts) expect(text).not.toContain(ann);

  expect(await answersOf('left')).toEqual([['memory', 'memory-1', '']]);
  await chats.ask('left', 'And now?');
  expect((await answersOf('left')).at(-1)).toEqual(['ai', 'one', 'AI one']);

  expect((await chats.read('stayed')).setup.missing).toMatchObject({ kind: 'memory', instead: { id: 'one' } });
  expect((await chats.remove('left')).status).toBe(204);
  await chats.setup('stayed', { answerer: ai('one') });
  await chats.ask('stayed', 'Who is there?');
  expect((await answersOf('stayed')).at(-1)).toEqual(['ai', 'one', 'AI one']);
  expect(isPersonaOwnedConversationState(await saved('stayed'))).toBe(true);
});

it('can be chosen, and left, while an answer is written', async () => {
  const tom = await newPersona('Tom');
  await chats.newChat('busy');
  await chats.setup('busy', { answerer: ai('one') });
  const change = async (send: Promise<Response>, answerer: { kind: string; id: string }, asked: number) => {
    await waitUntil(() => chats.asked.length > asked, { waitingFor: 'the AI to be asked' });
    const setup = await chats.setup('busy', { answerer });
    expect(setup.answerer).toMatchObject(answerer);
    chats.letAnswer();
    expect((await send).ok).toBe(true);
    await chats.settle();
  };
  chats.holdAnswers();
  let asked = chats.asked.length;
  await change(chats.send('busy', 'One?'), memory(tom), asked);
  chats.holdAnswers();
  asked = chats.asked.length;
  await change(chats.send('busy', 'Tom?', { personaId: tom }), ai('two'), asked);
  expect((await chats.copy('busy')).status).toBe(201);
  await chats.ask('busy', 'Two?');
  expect((await answersOf('busy')).map(([, id]) => id)).toEqual(['one', tom, 'two']);
});

it('answers a message that had to wait, and the chat stays with whoever was chosen meanwhile', async () => {
  const eve = await newPersona('Eve');
  for (const chat of ['first-in-line', 'second-in-line']) {
    await chats.newChat(chat);
    await chats.setup(chat, { answerer: memory(eve) });
  }
  chats.holdAnswers();
  const first = chats.send('first-in-line', 'Are you there?', { personaId: eve });
  await isAsked('Are you there?');
  const second = chats.send('second-in-line', 'And here?', { personaId: eve });
  await waitsInLine(eve, 'second-in-line');
  const chosen = await chats.setup('second-in-line', { answerer: ai('one'), instructions: 'Be brief.', level: 'ask' });
  chats.letAnswer();
  for (const answer of [first, second]) expect((await answer).ok).toBe(true);
  await chats.settle();

  expect((await chats.read('second-in-line')).setup).toEqual(chosen);
  await chats.ask('second-in-line', 'Now you');
  expect((await answersOf('second-in-line')).map(([, id]) => id)).toEqual([eve, 'one']);
  expect(toldWith('Now you')).toContain('Be brief.');
});

it('can be replaced after a crash cut its answer off, and what it wrote until then is still there', async () => {
  const leo = await newPersona('Leo');
  await chats.newChat('crashed');
  await chats.setup('crashed', { answerer: memory(leo) });
  await chats.ask('crashed', 'Hello Leo', { personaId: leo });
  const cutOff = await saved('crashed');
  await flushConversationLog('crashed');
  await persistConversationAtRest('crashed', {
    ...cutOff, status: 'running', recovery: { ...cutOff.recovery!, classification: 'running', ownerId: 'a-flujo-that-is-gone', owner: undefined },
  });
  await appendRawForState({ ...cutOff, personaAttribution: undefined }, [{ type: 'message', message: { id: 'written-last', role: 'assistant', content: 'I was about to', timestamp: Date.now() } }]);
  await chats.restart('crashed');

  expect((await chats.setup('crashed', { answerer: ai('one') })).answerer).toMatchObject(ai('one'));
  expect(await chats.read('crashed')).toMatchObject({ status: 'error' });
  await chats.ask('crashed', 'Who is there?');
  expect((await chats.read('crashed')).messages.map(({ content }) => content))
    .toEqual(['Hello Leo', 'Answer of two', 'I was about to', 'Who is there?', 'Answer of one']);
});

it('follows the instructions of the chat, and has no apps but its own', async () => {
  const sue = await newPersona('Sue');
  await chats.newChat('told');
  await chats.setup('told', { answerer: ai('one'), instructions: 'Answer in rhyme.' });
  expect(await chats.setup('told', { answerer: memory(sue) })).toMatchObject({ instructions: 'Answer in rhyme.', apps: [] });
  await chats.ask('told', 'Hello Sue', { personaId: sue });
  expect(toldWith('Hello Sue')).toMatch(/I am an agent with memory\.[^]*Answer in rhyme\./);
  const { messages } = await chats.read('told');
  expect((await chats.disableMessage('told', messages.at(-1)!.id)).status).toBe(409);
  await chats.setup('told', { instructions: null });
  await chats.ask('told', 'Without a rhyme?', { personaId: sue });
  expect(toldWith('Without a rhyme?')).not.toContain('Answer in rhyme.');
  expect((await chats.setup('told', { apps: [{ server: 'mail' }] })).apps).toEqual([]);
});

it('lets its chat be renamed while it answers', async () => {
  const pat = await newPersona('Pat');
  await chats.newChat('renamed');
  await chats.setup('renamed', { answerer: memory(pat) });
  chats.holdAnswers();
  const answer = chats.send('renamed', 'Hello Pat', { personaId: pat });
  await isAsked('Hello Pat');
  expect((await chats.patch('renamed', { title: 'A better name' })).status).toBe(200);
  chats.letAnswer();
  await answer;
  await chats.restart('renamed');
  expect((await chats.read('renamed')).title).toBe('A better name');
});

describe('a chat it answered in', () => {
  const isGone = async (chat: string) => await loadConversationFile<SharedState | undefined>(chat, undefined) === undefined;

  it.each([['kept in memory', false], ['read from disk', true]])('can be deleted once somebody else answers there, %s', async (when, isRestarted) => {
    const dan = await newPersona('Dan');
    const [alone, together] = ['alone', 'together'].map(name => `${name}-${isRestarted}`);
    for (const chat of [alone, together]) {
      await chats.newChat(chat);
      await chats.setup(chat, { answerer: memory(dan) });
      await chats.ask(chat, 'Hello Dan', { personaId: dan });
      await chats.setup(chat, { answerer: ai('one') });
    }
    if (isRestarted) await chats.restart(alone);
    expect((await chats.remove(alone)).status).toBe(204);
    const { DELETE } = await import('@/app/v1/chat/conversations/route');
    const answer = await DELETE(makeLocalRequest({ body: { ids: [together] } }));
    expect(answer.status).toBe(200);
    expect(await Promise.all([alone, together].map(isGone))).toEqual([true, true]);
  });

  it('takes the messages it was still to answer with it', async () => {
    const ivy = await newPersona('Ivy');
    for (const chat of ['keeps-ivy-busy', 'deleted-meanwhile']) {
      await chats.newChat(chat);
      await chats.setup(chat, { answerer: memory(ivy) });
    }
    chats.holdAnswers();
    const first = chats.send('keeps-ivy-busy', 'Think about Ivy.', { personaId: ivy });
    await isAsked('Think about Ivy.');
    const waitingAnswer = chats.send('deleted-meanwhile', 'Never mind', { personaId: ivy });
    await waitsInLine(ivy, 'deleted-meanwhile');
    await chats.setup('deleted-meanwhile', { answerer: ai('one') });
    expect((await chats.remove('deleted-meanwhile')).status).toBe(204);
    chats.letAnswer();
    await Promise.all([first, waitingAnswer]);
    await chats.settle();
    expect(chats.asked.some(({ said }) => said.includes('Never mind'))).toBe(false);
    expect(await isGone('deleted-meanwhile')).toBe(true);
  });
});

it.each([['comes', 'agent', 'memory'], ['goes', 'memory', 'agent']] as const)(
  '%s without a wait for good when the answer before asks the person something', async (when, before, after) => {
    const asking = await chats.saveAgent('asks', 'one', 'Ask when you do not know.');
    asking.nodes[1].data.properties!.allowQuestion = true;
    await flowService.saveFlow(asking);
    const lou = await newPersona('Lou', 'asks');
    const people = { agent: { kind: 'agent', id: 'asks' }, memory: memory(lou) };
    const to = { agent: undefined, memory: { personaId: lou } };
    const chat = `asks-and-${when}`;
    await chats.newChat(chat);
    await chats.setup(chat, { answerer: people[before] });
    chats.toolsToUse = [{ name: 'question', args: { questions: [{ prompt: 'Which colour?', options: ['Blue', 'Red'] }] } }];
    const first = chats.send(chat, 'Paint it.', to[before]);
    await waitUntil(async () => Boolean((await loadConversationState(chat))?.pendingInputs?.length), { waitingFor: 'the question' });
    await chats.setup(chat, { answerer: people[after] });
    await chats.ask(chat, 'Leave it as it is.', to[after]);
    expect((await first).status).toBe(200);

    expect((await answersOf(chat)).map(([, id]) => id)).toEqual([people[before].id, people[after].id]);
    expect(toldWith('Leave it as it is.')).toContain('did not answer and wrote a new message');
    expect((await saved(chat)).pendingInputs).toBeUndefined();
  },
);

it('waits for the answer that goes on before somebody else gets the message', async () => {
  const kim = await newPersona('Kim');
  await chats.newChat('queue');
  await chats.setup('queue', { answerer: ai('one') });
  const asked = chats.asked.length;
  chats.holdAnswers();
  const first = chats.send('queue', 'One?');
  await waitUntil(() => chats.asked.length > asked, { waitingFor: 'the AI to be asked' });
  await chats.setup('queue', { answerer: memory(kim) });
  const second = chatForNextMessage('queue', await loadConversationState('queue'));
  chats.letAnswer();
  await first;
  expect(await second).toMatchObject({ personaTargetId: kim, status: 'completed' });
  await chats.settle();
});
