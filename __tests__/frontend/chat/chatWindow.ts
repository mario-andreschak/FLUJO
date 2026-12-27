import { createChatStore, type ChatContent } from '@/frontend/chat/store';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { StandInDevice, StandInNetwork, type StandInServer } from './standInServer';

/** Lets everything that is on its way arrive, and paints. */
export async function settle(milliseconds = 50): Promise<void> {
  await jest.advanceTimersByTimeAsync(milliseconds);
}

/** Long enough for every pause between two tries. */
export const aWhile = 60_000;

/** What the chats opened before may fill in this test, in characters. */
export function giveRoom(characters: number): void {
  Object.defineProperty(performance, 'memory', { configurable: true, value: { jsHeapSizeLimit: characters * 2 * 32 } });
}
afterEach(() => { Reflect.deleteProperty(performance, 'memory'); });

/** One window of the chat page with its own way to the server. Windows of one device share the storage. */
export async function openWindow(server: StandInServer, { chat, device = new StandInDevice(), prepare }: {
  chat?: string;
  device?: StandInDevice;
  prepare?: (network: StandInNetwork) => void;
} = {}) {
  const network = new StandInNetwork(server);
  prepare?.(network);
  const store = createChatStore(network.api(), device.storage());
  const stop = store.start();
  if (chat !== undefined) store.openChat(chat);
  await settle();
  const content = (id = chat!): ChatContent | undefined => store.getState().chats.get(id);
  return {
    store,
    network,
    device,
    stop,
    state: () => store.getState(),
    content,
    messages: (id = chat!): FlujoChatMessage[] => (content(id)?.pages ?? []).flatMap(page => page.messages),
    texts: (id = chat!) => (content(id)?.pages ?? []).flatMap(page => page.messages.map(message => message.content)),
    own: (id = chat!) => (content(id)?.outbox ?? []).map(({ text, state }) => [text, state]),
    problems: () => [...store.getState().problems.keys()],
  };
}

export type ChatWindow = Awaited<ReturnType<typeof openWindow>>;
