/** @jest-environment node */
import { GET, PUT } from '@/app/api/list-order/route';

jest.mock('@/app/api/_workspace', () => ({ withWorkspaceRoute: (handler: unknown) => handler }));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: jest.fn(async () => null) }));

const read = async () => (await (GET as (request: Request) => Promise<Response>)(new Request('http://localhost/api/list-order'))).json();
const save = (body: object) => (PUT as (request: Request) => Promise<Response>)(new Request('http://localhost/api/list-order', { method: 'PUT', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));

it('keeps the order of each list for itself, also when two are saved at once', async () => {
  expect(await read()).toEqual({});
  await Promise.all([save({ list: 'agents', order: ['b', 'a'] }), save({ list: 'machines', order: ['m'], folders: { m: 'Office' } })]);
  await save({ list: 'agents', order: ['a', 'b'] });
  expect(await read()).toEqual({ agents: { order: ['a', 'b'] }, machines: { order: ['m'], folders: { m: 'Office' } } });
});

it.each([[{ list: 'chats', order: ['a'] }], [{ list: 'agents' }]])('says what it needs when it gets %j', async body => {
  const answer = await save(body);
  expect(answer.status).toBe(400);
  expect((await answer.json()).error).toContain('order (the ids from the first to the last)');
});
