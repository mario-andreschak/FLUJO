import type { SendMessage } from '@/shared/types/chatPage';
import { RealChatServer, realSetup, type Cut } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
beforeAll(async () => { flujo = await RealChatServer.start(); });
afterAll(() => flujo.close());
beforeEach(() => { flujo.ai.thinks = false; flujo.ai.told.length = 0; });

const api = () => flujo.api();
const message = (clientId: string, more: Partial<SendMessage> = {}): SendMessage =>
  ({ clientId, text: `Text of ${clientId}`, when: 'after', setup: realSetup, ...more });

const said = async (chat: string) =>
  (await api().openChat(chat, { limit: 1_000 })).messages.filter(({ role }) => role === 'user').map(({ id }) => id);
const waits = async (chat: string) => (await api().openChat(chat, {})).outbox.map(({ clientId, state }) => [clientId, state]);

describe('a message is sent once', () => {
  it('is safe, then in the talk, and answered', async () => {
    const { entry } = await api().sendMessage('first', message('hello'));
    expect(entry).toMatchObject({ clientId: 'hello', text: 'Text of hello', state: 'waiting' });
    await waitUntil(async () => (await api().openChat('first', {})).messages.length === 2, { waitingFor: 'the answer' });
    const chat = await api().openChat('first', {});
    expect(chat.messages.map(({ role, content }) => [role, content])).toEqual([['user', 'Text of hello'], ['assistant', 'Done.']]);
    expect(chat.outbox).toEqual([]);
  });
});
