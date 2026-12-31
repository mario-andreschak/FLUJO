import { GET } from '@/app/api/harness/examples/route';
import { normalizeHarnessTask, type HarnessExamplePage } from '@/shared/types/harness';

const mockChats = new Map<string, { flowId?: string; personaId?: string; updatedAt: number; messages: unknown[] | Error }>();
jest.mock('@/backend/execution/flow/conversationSummaryStore', () => ({
  knownConversationSummaries: async () => [...mockChats].map(([id, { messages: _messages, ...chat }]) => ({ id, title: `Chat ${id}`, ...chat })),
}));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationStateReadOnly: async (id: string) => {
    const { messages } = mockChats.get(id)!;
    if (messages instanceof Error) throw messages;
    return { conversationId: id, messages, toolNameMap: { shop_hours: { server: 'shop', tool: 'hours' } } };
  },
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => undefined }));

const user = (id: string, content: string, extra = {}) => ({ id, role: 'user', content, timestamp: 1, ...extra });
const answer = (id: string, content = 'We open at nine.') => ({ id, role: 'assistant', content, timestamp: 2 });
const page = async (query: string): Promise<HarnessExamplePage> => {
  const response = await GET(new Request(`http://localhost/api/harness/examples?${query}&workspace=default-workspace`));
  expect(response.status).toBe(200);
  return response.json();
};
beforeEach(() => mockChats.clear());

it('gives the answered requests of chats with this agent, newest first, and names the tools they used', async () => {
  mockChats.set('a', { flowId: 'shop', updatedAt: 1, messages: [
    user('m1', ' When do you open? '), { id: 'c', role: 'assistant', content: null, tool_calls: [{ id: 't', type: 'function', function: { name: 'shop_hours', arguments: '{}' } }] },
    { id: 'r', role: 'tool', tool_call_id: 't', content: '9' }, answer('m2'), user('m3', 'Never answered')] });
  mockChats.set('b', { flowId: 'shop', updatedAt: 2, messages: [user('m4', 'FLUJO added this', { injected: true }), answer('m5'), user('m6', 'And on Sunday?'), answer('m7')] });
  mockChats.set('other', { flowId: 'other', updatedAt: 3, messages: [user('m8', 'Hello'), answer('m9')] });
  mockChats.set('persona', { flowId: 'shop', personaId: 'jim', updatedAt: 4, messages: [user('m10', 'Hi Jim'), answer('m11')] });
  mockChats.set('broken', { flowId: 'shop', updatedAt: 5, messages: new Error('unreadable') });
  const { examples, next } = await page('flowId=shop');
  expect(next).toBeNull();
  expect(examples.map(({ from, input, tools }) => [from, input, tools])).toEqual([
    [{ conversationId: 'b', messageId: 'm6' }, 'And on Sunday?', []],
    [{ conversationId: 'a', messageId: 'm1' }, 'When do you open?', ['shop::hours']],
  ]);
});

it('goes through one long chat page by page without copying it', async () => {
  const messages = Array.from({ length: 45 }, (_, index) => [user(`m${index}`, `Question ${index}`), answer(`a${index}`)]).flat();
  mockChats.set('long', { flowId: 'shop', updatedAt: 1, messages });
  mockChats.set('older', { flowId: 'shop', updatedAt: 0, messages: [user('last', 'The oldest question'), answer('x')] });
  const copy = jest.spyOn(global, 'structuredClone');
  const pages: HarnessExamplePage[] = [];
  do pages.push(await page(`flowId=shop${pages.length ? `&cursor=${encodeURIComponent(pages.at(-1)!.next!)}` : ''}`));
  while (pages.at(-1)!.next !== null);
  expect(copy).not.toHaveBeenCalled();
  copy.mockRestore();
  expect(pages.map(({ examples }) => examples.length)).toEqual([20, 20, 6]);
  expect(pages.flatMap(({ examples }) => examples.map(example => example.input)))
    .toEqual([...Array.from({ length: 45 }, (_, index) => `Question ${44 - index}`), 'The oldest question']);
});

it('reaches every chat page by page, also when chats changed at the same moment', async () => {
  for (let index = 0; index < 45; index++) mockChats.set(`chat-${index}`, { flowId: 'shop', updatedAt: 7, messages: [user(`m${index}`, `Question ${index}`), answer(`a${index}`)] });
  const seen: string[] = [];
  let cursor: string | null = '';
  while (cursor !== null) {
    const { examples, next }: HarnessExamplePage = await page(`flowId=shop${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
    seen.push(...examples.map(example => example.input));
    cursor = next;
  }
  expect(seen).toHaveLength(45);
  expect(new Set(seen).size).toBe(45);
});

it('keeps distinct picture-only requests apart even when neither has text', async () => {
  mockChats.set('pic-1', { flowId: 'shop', updatedAt: 1, messages: [
    { id: 'p1', role: 'user', timestamp: 1, content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
    { id: 'a1', role: 'assistant', timestamp: 2, content: '', media: [{ type: 'image', url: 'flujo://run/pic-1/out' }] },
  ] });
  mockChats.set('pic-2', { flowId: 'shop', updatedAt: 2, messages: [
    { id: 'p2', role: 'user', timestamp: 1, content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } }] },
    answer('a2'),
  ] });
  const { examples } = await page('flowId=shop');
  expect(examples).toHaveLength(2);
  expect(normalizeHarnessTask(examples[0].input)).not.toBe(normalizeHarnessTask(examples[1].input));
});

