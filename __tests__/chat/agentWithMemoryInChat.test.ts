/** An agent with memory answers in the same chats as everybody else, and remembers only what it answered itself. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { chatForNextMessage } from '@/backend/execution/flow/chatSetup/changeSetup';
import { loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import { flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { isAnsweredByPersona, isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import type { SharedState } from '@/backend/execution/flow/types';
import { createPersonaFromRole, deletePersona, PersonaDeletionConflictError, previewPersonaDeletion } from '@/backend/services/enduringAgents';
import { buildMemoryMaintenancePlan } from '@/backend/services/enduringAgents/memoryMaintenance';
import { ensureTestRole, TEST_ROLE_VERSION_ID } from '../enduringAgents/fixtures/personaFactory';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';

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
afterAll(() => chats.stop());

const newPersona = async (name: string) =>
  (await createPersonaFromRole({ name, roleVersionId: TEST_ROLE_VERSION_ID, coreFlowRef: 'core' })).persona.id;
const memory = (id: string) => ({ kind: 'memory', id });
const ai = (id: string) => ({ kind: 'ai', id });
const answersOf = async (chat: string) =>
  (await chats.read(chat)).messages.flatMap(({ answeredBy }) => answeredBy ? [[answeredBy.kind, answeredBy.id, answeredBy.name]] : []);
const saved = async (chat: string) => (await loadConversationFile<SharedState | undefined>(chat, undefined))!;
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

  expect(await answersOf('mixed')).toEqual([['ai', 'one', 'AI one'], ['memory', jim, 'Jim'], ['ai', 'one', 'AI one']]);
  const plan = await buildMemoryMaintenancePlan({
    sourceDispatchId: 'dispatch', sourceActivityId: 'activity', sourceKind: 'chat', conversationId: 'mixed', personaId: jim,
  });
  expect(plan.evidence.map(({ content }) => content)).toEqual(['Hello Jim', 'Answer of two']);

  const state = await saved('mixed');
  expect(isAnsweredByPersona(state)).toBe(false);
  expect(isPersonaOwnedConversationState(state)).toBe(true);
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
  await chats.ask('busy', 'Two?');
  expect((await answersOf('busy')).map(([, id]) => id)).toEqual(['one', tom, 'two']);
});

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
