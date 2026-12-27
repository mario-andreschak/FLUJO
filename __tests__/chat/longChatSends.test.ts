/** However long a chat is, a message in it costs the same work (#2119). The work is counted, so a slow computer changes nothing. */
import { randomUUID } from 'node:crypto';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(240_000);

let flujo: RealChatServer;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());

const earlier = /^earlier-\d+$/;

/** The earlier messages whose text somebody looks at, in the chats FLUJO loads from now on, and those it reads in a log. */
function watchMessages() {
  const read = new Set<string>();
  const readInLog = new Set<string>();
  const parse = JSON.parse;
  const watched = (message: FlujoChatMessage): FlujoChatMessage => {
    const { content } = message;
    return Object.defineProperty(message, 'content', { enumerable: true, get: () => { read.add(message.id); return content; } });
  };
  const spy = jest.spyOn(JSON, 'parse').mockImplementation((...given) => {
    const value = parse(...given);
    const messages: unknown = Array.isArray(value) ? value : value?.messages;
    if (Array.isArray(messages)) for (const message of messages) if (earlier.test(message?.id)) watched(message);
    if (earlier.test(value?.message?.id)) readInLog.add(value.message.id);
    return value;
  });
  return { read, readInLog, stop: () => spy.mockRestore() };
}

async function send(chat: string, clientId: string): Promise<void> {
  await flujo.api().sendMessage(chat, { clientId, text: `${clientId} of ${chat}`, when: 'after', setup: realSetup });
  await flujo.rest();
}

async function addMessages(chat: string, count: number): Promise<void> {
  const { loadConversationState } = flujo.part<typeof import('@/backend/execution/flow/loadConversationState')>('backend/execution/flow/loadConversationState');
  const { appendRawForState } = flujo.part<typeof import('@/backend/execution/flow/conversationLog')>('backend/execution/flow/conversationLog');
  const { persistConversationState } = flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>('backend/execution/flow/persistConversationState');
  const state = (await loadConversationState(chat))!;
  const messages = Array.from({ length: count }, (_, index) => ({
    id: `earlier-${index}`, role: index % 2 ? 'assistant' : 'user', content: `${index % 100} `.padEnd(1_500, 'word '), timestamp: 1_000 + index,
  }) as FlujoChatMessage);
  state.messages.push(...messages);
  await appendRawForState(state, messages.map(message => ({ type: 'message', message })));
  await persistConversationState(`conversations/${chat}` as StorageKey, state);
}

const wordsIn = async (chat: string) => (await flujo.api().openChat(chat, {})).messages.map(({ content }) => content);

async function workIn(chat: string, earlierMessages: number) {
  await send(chat, 'first');
  await addMessages(chat, earlierMessages);
  const { read, readInLog, stop } = watchMessages();
  try {
    await flujo.restart();
    await send(chat, 'second');
    read.clear();
    const asked = flujo.ai.told.length;
    await send(chat, 'third');
    expect(flujo.ai.told).toHaveLength(asked + 1);
    expect(flujo.ai.told.at(-1)).toContain(`third of ${chat}`);
    const forOneMessage = read.size;

    readInLog.clear();
    const { loadConversationState } = flujo.part<typeof import('@/backend/execution/flow/loadConversationState')>('backend/execution/flow/loadConversationState');
    const said = await wordsIn(chat);
    const { id } = (await loadConversationState(chat))!.messages.findLast(({ role }) => role === 'user')!;
    const { previewId } = await flujo.api().previewGoBack(chat, id);
    const operationId = randomUUID();
    await flujo.api().goBack(chat, id, previewId, 'chat-only', operationId);
    const savedForGoingBack = JSON.stringify((await loadConversationState(chat))!.revertOperations![operationId]).length;
    expect((await wordsIn(chat)).at(-1)).toBe(said.at(-3));
    await flujo.api().undoGoBack(chat, operationId);
    expect(await wordsIn(chat)).toEqual(said);
    return { forOneMessage, forGoingBack: readInLog.size, savedForGoingBack };
  } finally {
    stop();
  }
}

it('does as much for a new message, and to go back and forth, in a long chat as in a much longer one', async () => {
  const inLong = await workIn('long', 1_000);
  expect(inLong.forOneMessage).toBeGreaterThan(0);
  expect(inLong.forOneMessage).toBeLessThan(500);
  expect(inLong.forGoingBack).toBeLessThan(500);
  expect(inLong.savedForGoingBack).toBeLessThan(500);
  const inMuchLonger = await workIn('much-longer', 8_000);
  expect(inMuchLonger).toEqual({ ...inLong, savedForGoingBack: expect.any(Number) });
  expect(inMuchLonger.savedForGoingBack).toBeLessThan(500);
});

const inMemory = () => flujo.part<typeof import('@/backend/execution/flow/conversationStateRegistry')>('backend/execution/flow/conversationStateRegistry')
  .getConversationStates();
async function open(chat: string): Promise<void> {
  await flujo.api().openChat(chat, {});
  await waitUntil(() => inMemory().has(chat), { waitingFor: 'the chat to be read' });
}

it('is ready for the next message as soon as somebody opens it', async () => {
  await send('opened', 'first');
  await flujo.restart();
  expect(inMemory().has('opened')).toBe(false);
  await open('opened');
});

it('keeps no more chats in memory than it may, however many somebody looks at', async () => {
  const chats = ['one', 'two', 'three', 'four', 'five'];
  for (const chat of chats) await send(chat, 'first');
  process.env.FLUJO_CONVERSATION_CACHE_MAX_ENTRIES = '2';
  try {
    await flujo.restart();
    for (const chat of chats) await open(chat);
    expect([...inMemory().keys()]).toEqual(['four', 'five']);
  } finally {
    delete process.env.FLUJO_CONVERSATION_CACHE_MAX_ENTRIES;
  }
});
