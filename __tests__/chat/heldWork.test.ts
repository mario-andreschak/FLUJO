/** Work that the person holds before a step stays held until they let it go on, and a message to it loses no step. */
import { promises as fs } from 'node:fs';
import type { SendMessage } from '@/shared/types/chatPage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

let flujo: RealChatServer;
beforeAll(async () => {
  flujo = await RealChatServer.start();
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const agent = (await flowService.getFlow('agent'))!;
  agent.nodes.find(({ id }) => id === 'work')!.data.properties!.enableTodoTool = true;
  await flowService.saveFlow(agent);
});
afterAll(() => flujo.close());
afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
});

const open = (chat: string) => flujo.api().openChat(chat, { limit: 1_000 });
const send = (chat: string, clientId: string, when: SendMessage['when'] = 'now') =>
  flujo.api().sendMessage(chat, { clientId, text: `${clientId} of ${chat}`, when, setup: realSetup });
const isHeld = (chat: string) => waitUntil(
  async () => JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8')).status === 'paused_debug',
  { waitingFor: 'the pause to be saved' },
);
const list = (content: string) => ({ name: 'todo', args: { items: [{ content, status: 'pending' }] } });
const results = async (chat: string) => (await open(chat)).messages.filter(({ role }) => role === 'tool').map(({ content }) => String(content));

async function holdBeforeItsSteps(chat: string) {
  flujo.ai.thinks = true;
  await send(chat, 'first');
  await waitUntil(() => flujo.ai.isThinkingAbout(`first of ${chat}`), { waitingFor: 'the AI to think' });
  expect((await fetch(`/v1/chat/conversations/${chat}/debug/attach`, { method: 'POST' })).status).toBe(200);
  await flujo.ai.goOn(`first of ${chat}`, [list('One'), list('Two')]);
  await isHeld(chat);
}

it.each([
  ['', async () => undefined],
  [' also when FLUJO was closed in between', () => flujo.restart()],
])('does the held steps and then answers a message that was written to it,%s', async (name, meanwhile) => {
  const chat = name ? 'held-over-restart' : 'held';
  await holdBeforeItsSteps(chat);
  const { held } = (await open(chat)).run!;
  expect(held?.does).toBeTruthy();
  await meanwhile();
  expect((await open(chat)).run).toMatchObject({ waitsFor: 'test', held });
  expect(await results(chat)).toEqual([]);

  flujo.ai.thinks = true;
  await send(chat, 'second');
  await flujo.ai.goOn(`second of ${chat}`, 'All done.');
  await flujo.rest();

  const { messages, row, run, outbox } = await open(chat);
  const [one, two, ...others] = await results(chat);
  expect(one).toContain('One');
  expect(two).toContain('Two');
  expect(others).toEqual([]);
  expect(messages.filter(({ role, flujoNotice }) => role === 'user' && !flujoNotice).map(({ id }) => id)).toEqual(['first', 'second']);
  expect(messages.at(-1)).toMatchObject({ role: 'assistant', content: 'All done.' });
  expect({ status: row.status, run, outbox }).toEqual({ status: 'completed', run: undefined, outbox: [] });
});

it('says no to a message when nobody knows any more which work of its agent was held, and does not go on without the agent', async () => {
  await holdBeforeItsSteps('unknown');
  const file = flujo.inDb('conversations', 'unknown.json');
  await flujo.restart(async () => {
    await fs.writeFile(file, JSON.stringify({ ...JSON.parse(await fs.readFile(file, 'utf8')), personaAttribution: { personaId: 'gone' } }));
  });
  await send('unknown', 'second');
  await waitUntil(async () => (await open('unknown')).outbox.some(({ state }) => state === 'failed'), { waitingFor: 'the answer to the message' });
  expect(await results('unknown')).toEqual([]);
  expect((await open('unknown')).row.status).toBe('paused_debug');
});

it('keeps a message that is to wait until the held work is done', async () => {
  await holdBeforeItsSteps('patient');
  await send('patient', 'later', 'after');
  expect((await open('patient')).row.status).toBe('paused_debug');
  expect((await open('patient')).outbox).toMatchObject([{ clientId: 'later', state: 'waiting' }]);
  const goesOn = fetch('/v1/chat/conversations/patient/debug/continue', { method: 'POST' });
  await flujo.ai.goOn('first of patient');
  expect((await goesOn).status).toBe(200);
  await flujo.ai.goOn('later of patient');
});

it('stays held until its turn has come, so no waiting message begins before its steps', async () => {
  await holdBeforeItsSteps('in-turn');
  await send('in-turn', 'later', 'after');
  const { withConversationExecutionLock } = flujo.part<typeof import('@/backend/execution/flow/conversationExecutionLock')>('backend/execution/flow/conversationExecutionLock');
  const { getFlowRunAdmissionDiagnostics } = flujo.part<typeof import('@/backend/execution/flow/runAdmission')>('backend/execution/flow/runAdmission');
  let goesOn!: Promise<Response>;
  await withConversationExecutionLock('in-turn', async () => {
    goesOn = fetch('/v1/chat/conversations/in-turn/debug/continue', { method: 'POST' });
    await waitUntil(() => getFlowRunAdmissionDiagnostics().activeRuns === 1, { waitingFor: 'the held work to wait for its turn' });
    expect((await open('in-turn')).row.status).toBe('paused_debug');
  });
  await flujo.ai.goOn('first of in-turn', 'Both are done.');
  expect((await goesOn).status).toBe(200);
  await flujo.ai.goOn('later of in-turn');
  await flujo.rest();
  expect(await results('in-turn')).toEqual([expect.stringContaining('One'), expect.stringContaining('Two')]);
  expect((await open('in-turn')).messages.filter(({ role, flujoNotice }) => role === 'user' && !flujoNotice).map(({ id }) => id)).toEqual(['first', 'later']);
});

it('ends held work after a restart when the person stops it', async () => {
  await holdBeforeItsSteps('stopped');
  await flujo.restart();
  const { run } = await open('stopped');
  await flujo.api().stopChat('stopped', { run: run!.id, messages: [] });
  expect((await open('stopped')).run).toBeUndefined();
  expect((await open('stopped')).row.status).not.toBe('paused_debug');
});
