/** @jest-environment ./jest.environment.jsdom.cjs */
import { createChatPageApi } from '@/frontend/chat/api';

const models = [
  { id: 'one', name: 'gpt', displayName: 'My AI', provider: 'openai' },
  { id: 'two', name: 'claude', displayName: 'My AI', provider: 'anthropic' },
  { id: 'both', name: 'Both', fallbackPolicy: { order: ['one', 'two'] } },
];
const agents = [{ id: 'writer', name: 'Writer', folder: 'Shop' }, { id: 'other', name: 'Writer', folder: 'Home' }];

const answerWith = (answers: Record<string, unknown>) => {
  global.fetch = jest.fn(async (url: string) => {
    if (!(url in answers)) throw new TypeError('Failed to fetch');
    return { ok: true, status: 200, headers: new Map([['content-type', 'application/json']]), json: async () => answers[url] };
  }) as unknown as typeof fetch;
};

test('AIs and agents with the same name can be told apart', async () => {
  answerWith({ '/api/model': models, '/api/flow': agents });
  const known = await createChatPageApi().answerers();
  expect(known.map(({ kind, id }) => [kind, id])).toEqual([
    ['ai', 'one'], ['ai', 'two'], ['choice', 'both'], ['agent', 'writer'], ['agent', 'other'],
  ]);
  expect(new Set(known.map(({ name }) => name)).size).toBe(5);
  expect(known[2].name).toBe('Both');
  expect(known[3].name).toContain('Shop');
});

test('agents that cannot be read are not taken for none', async () => {
  answerWith({ '/api/model': models });
  await expect(createChatPageApi().answerers()).rejects.toThrow();
});
