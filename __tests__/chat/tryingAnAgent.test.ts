/** Somebody tries the agent they are building: the try shows where it is, takes every change, and is not work. */
import { chatsInList } from '@/backend/execution/flow/conversationList';
import { createChat } from '@/backend/execution/flow/chatSetup/createChat';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { triesOfAgent } from '@/backend/execution/flow/triesOfAgent';
import { flowService } from '@/backend/services/flow';
import type { ChatSetup } from '@/shared/types/chatPage';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(120_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  await chats.connectAi('two');
  await saveCrew('You write.');
});
afterAll(() => chats.stop());

/** Start, then "Write" with AI one, then "Check" with AI two. */
async function saveCrew(writes: string): Promise<void> {
  const crew = await chats.saveAgent('crew', 'one', 'You are a crew.');
  const [start, write, finish] = crew.nodes, [begins, ends] = crew.edges;
  const step = (id: string, label: string, boundModel: string, promptTemplate: string) =>
    ({ ...write, id, data: { ...write.data, label, properties: { boundModel, promptTemplate } } });
  await flowService.saveFlow({
    ...crew,
    nodes: [start, step(write.id, 'Write', 'one', writes), step('check', 'Check', 'two', 'You check.'), finish],
    edges: [begins, { ...ends, id: 'on', target: 'check' }, { ...ends, id: 'end', source: 'check' }],
  });
}
const asked = () => chats.asked.map(({ model }) => model);
const inList = async (query: Parameters<typeof chatsInList>[0]) => (await chatsInList({ view: 'all', ...query }, true)).rows.map(({ id }) => id).sort();

const chatWith = (chat: string, id: string, more: Partial<ChatSetup> = {}) =>
  createChat(chat, { answerer: { kind: 'agent', id, name: '' }, apps: [], level: 'matters', ...more }, chat);

async function tryIt(chat: string, options?: ChatSetup['options']): Promise<void> {
  await chatWith(chat, 'crew', { isTry: true, ...(options ? { options } : {}) });
  chats.asked.length = 0;
}

it('says which step is at work and which AI it asks', async () => {
  await tryIt('where');
  chats.toolsToUse = ['handoff_to_check'];
  chats.holdAnswers();
  const answer = chats.ask('where', 'Write a page');
  await waitUntil(() => asked().includes('one'), { waitingFor: 'the first step to ask its AI' });
  expect(chatRunOf('where')?.at).toEqual({ step: 'crew-process', ai: 'AI one' });
  chats.letAnswer();
  chats.holdAnswers();
  await waitUntil(() => asked().includes('two'), { waitingFor: 'the second step to ask its AI' });
  expect(chatRunOf('where')?.at).toEqual({ step: 'check', ai: 'AI two' });
  chats.letAnswer();
  await answer;
  expect(chatRunOf('where')).toBeUndefined();
});

it('begins at a step, or does only that step', async () => {
  await tryIt('from-check', { startAt: 'check' });
  await chats.ask('from-check', 'A finished page');
  expect(asked()).toEqual(['two']);

  await tryIt('only-write', { startAt: 'crew-process', alone: true });
  await chats.ask('only-write', 'Write a page');
  expect(asked()).toEqual(['one']);
  expect(chats.asked[0].said).toContain('You are a crew.');
  await chats.ask('only-write', 'And another one');
  expect(asked()).toEqual(['one', 'one']);
  expect((await chats.read('only-write')).setup).toMatchObject({ isTry: true, options: { startAt: 'crew-process', alone: true } });
});

it('says that the agent was changed, and the next message uses the change', async () => {
  await tryIt('follows', { startAt: 'crew-process', alone: true });
  await chatWith('older', 'crew');
  await chats.ask('follows', 'Write');
  await chats.ask('older', 'Write');
  expect((await chats.read('follows')).setup.newestNext).toBeUndefined();

  await saveCrew('You write poems.');
  expect((await chats.read('follows')).setup).toMatchObject({ newestNext: true });
  expect((await chats.read('older')).setup).toMatchObject({ newerVersion: true });
  const told: (boolean | undefined)[] = [];
  const unfollow = executionEventBus.follow('follows', event => { if (event.type === 'setup') told.push(event.setup.newestNext); });
  await chats.ask('follows', 'Write again');
  unfollow();
  expect(told).toEqual([undefined]);
  expect(chats.asked.at(-1)!.said).toContain('You write poems.');
  expect((await chats.read('follows')).setup.newestNext).toBeUndefined();
  await saveCrew('You write.');
});

it('stands neither in the chat list nor among what needs the person, but at its agent', async () => {
  await chatWith('work', 'crew');
  await chats.ask('work', 'Write for a customer');
  await tryIt('try');
  chats.toolsToUse = ['handoff_to_check'];
  await chats.ask('try', 'Write to see');
  await chats.restart('try');

  expect(await inList({})).toEqual(expect.arrayContaining(['work']));
  expect(await inList({})).not.toContain('try');
  expect(await inList({ q: 'to see' })).not.toContain('try');
  const { tries, inputs } = await triesOfAgent('crew', 'check', true, new AbortController().signal);
  expect(tries.map(({ id }) => id)).toContain('try');
  expect(tries.map(({ id }) => id)).not.toContain('work');
  expect(inputs[0]).toMatchObject({ chat: 'try', text: 'Write to see', line: 'Write to see' });
  expect(await triesOfAgent('first', undefined, true, new AbortController().signal)).toEqual({ tries: [], inputs: [] });
});

it('says it in the chat when another AI answers for the one of the step', async () => {
  await chats.connectAi('unplugged', { baseUrl: 'http://127.0.0.1:1/v1', standInId: 'two' });
  await chats.saveAgent('weak', 'unplugged', 'I need help.');
  await chatWith('stand-in', 'weak');
  await chats.ask('stand-in', 'Hello');
  const standIns = async () => (await chats.read('stand-in')).messages.map(({ role, standIn }) => [role, standIn]);
  const expected = [['user', undefined], ['assistant', { name: 'AI two', insteadOf: 'AI unplugged' }]];
  expect(await standIns()).toEqual(expected);
  await chats.restart('stand-in');
  expect(await standIns()).toEqual(expected);
  await chats.ask('stand-in', 'Again');
  expect(chats.asked.at(-1)!.said).not.toContain('insteadOf');
});
