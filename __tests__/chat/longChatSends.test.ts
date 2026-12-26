/** However long a chat is, a message in it costs the same work (#2119). The work is counted, so a slow computer changes nothing. */
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(240_000);

let flujo: RealChatServer;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());

const earlier = /^earlier-\d+$/;

/** The earlier messages whose text somebody looks at, in the chats FLUJO loads from now on. */
function watchMessages() {
  const read = new Set<string>();
  const parse = JSON.parse;
  const watched = (message: FlujoChatMessage): FlujoChatMessage => {
    const { content } = message;
    return Object.defineProperty(message, 'content', { enumerable: true, get: () => { read.add(message.id); return content; } });
  };
  const spy = jest.spyOn(JSON, 'parse').mockImplementation((...given) => {
    const value = parse(...given);
    const messages: unknown = Array.isArray(value) ? value : value?.messages;
    if (Array.isArray(messages)) for (const message of messages) if (earlier.test(message?.id)) watched(message);
    return value;
  });
  return { read, stop: () => spy.mockRestore() };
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

async function messagesReadForOne(chat: string, earlierMessages: number): Promise<number> {
  await send(chat, 'first');
  await addMessages(chat, earlierMessages);
  const { read, stop } = watchMessages();
  try {
    await flujo.restart();
    await send(chat, 'second');
    read.clear();
    const asked = flujo.ai.told.length;
    await send(chat, 'third');
    expect(flujo.ai.told).toHaveLength(asked + 1);
    expect(flujo.ai.told.at(-1)).toContain(`third of ${chat}`);
    return read.size;
  } finally {
    stop();
  }
}

it('reads as many messages for a new one in a long chat as in a much longer one', async () => {
  const inLong = await messagesReadForOne('long', 1_000);
  expect(inLong).toBeGreaterThan(0);
  expect(inLong).toBeLessThan(500);
  expect(await messagesReadForOne('much-longer', 8_000)).toBe(inLong);
});

it('is ready for the next message as soon as somebody opens it', async () => {
  await send('opened', 'first');
  await flujo.restart();
  const { getConversationStates } = flujo.part<typeof import('@/backend/execution/flow/conversationStateRegistry')>('backend/execution/flow/conversationStateRegistry');
  expect(getConversationStates().has('opened')).toBe(false);
  await flujo.api().openChat('opened', {});
  await waitUntil(() => getConversationStates().has('opened'), { waitingFor: 'the chat to be read' });
});
