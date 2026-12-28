/** The start of FLUJO and every group of its routes load their modules anew: who stops an agent with memory is seldom the part that runs it. */
import { chatWithJim } from '../helpers/chatWithJim';

jest.setTimeout(120_000);

const HANGS_MS = 20_000;

const jim = chatWithJim();

const here = <Module>(name: string): Module => require(`@/${name}`) as Module;

async function inAnotherPart<Result>(work: (part: typeof here) => Promise<Result>): Promise<Result> {
  let result!: Result;
  await jest.isolateModulesAsync(async () => { result = await work(here); });
  return result;
}

async function beginChat(chat: string): Promise<void> {
  jim.chat = chat;
  await jim.send(chat);
  await jim.isThinkingAbout(`${chat} for Jim`);
}

beforeEach(() => {
  jim.setup = jim.setups.queue;
  jim.flujo.ai.thinks = true;
});

it('Stop ends his work at once', async () => {
  await beginChat('stopped');
  expect(await inAnotherPart(part => part<typeof import('@/backend/execution/flow/stopChat')>('backend/execution/flow/stopChat').stopChat(jim.chat, 'request')))
    .toMatchObject({ status: 200, body: { dispatch_state: 'cancelled' } });
  expect(jim.flujo.ai.isThinkingAbout('stopped for Jim')).toBe(false);
}, HANGS_MS);

it('deleting the chat ends his work at once, and he is free for the next chat', async () => {
  await beginChat('deleted');
  const { deleted } = await inAnotherPart(part => part<typeof import('@/backend/execution/flow/deleteConversations')>('backend/execution/flow/deleteConversations')
    .deleteConversations([jim.chat], 'with-owner-rules', 'only-these'));
  expect([...deleted]).toEqual(['deleted']);
  expect(jim.flujo.ai.isThinkingAbout('deleted for Jim')).toBe(false);
  await beginChat('next');
}, HANGS_MS);
