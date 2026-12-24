/** An agent with memory has an inbox of its own. Its chat takes messages in the same safe step as every other chat. */
import type { ChatSetup, SendMessage } from '@/shared/types/chatPage';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let setup: ChatSetup;
beforeAll(async () => {
  flujo = await RealChatServer.start();
  const { unlockPrivateFixtureInCurrentWorkspace } = require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  const { ensureTestRole, TEST_ROLE_VERSION_ID } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await unlockPrivateFixtureInCurrentWorkspace();
  await ensureTestRole();
  const made = await fetch('/v1/personas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Jim', roleVersionId: TEST_ROLE_VERSION_ID, idempotencyKey: 'jim' }),
  });
  const { persona } = await made.json() as { persona: { id: string; name: string } };
  setup = { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' };
});
afterAll(async () => {
  flujo.ai.finishAll();
  await flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>('backend/services/enduringAgents/personaDispatcher')
    .reconcilePersonaFlowDispatches();
  await flujo.close();
});

const chat = 'with-jim';
const send = (clientId: string, more: Partial<SendMessage> = {}) =>
  flujo.api().sendMessage(chat, { clientId, text: `${clientId} for Jim`, when: 'after', setup, ...more });
const open = () => flujo.api().openChat(chat, {});
const said = async () => (await open()).messages.filter(({ role }) => role === 'user').map(({ id }) => id);
const isSaid = (...ids: string[]) => waitUntil(async () => (await said()).join() === ids.join(), { waitingFor: `${ids.join()} in the talk` });

it('takes each message once, now or when its work is done', async () => {
  flujo.ai.thinks = true;
  await send('first');
  await isSaid('first');
  expect((await open()).setup.answerer).toEqual({ kind: 'memory', id: setup.answerer.id, name: 'Jim' });
  await waitUntil(() => flujo.ai.isThinkingAbout('first for Jim'), { waitingFor: 'Jim to think' });
  await send('later');
  await send('back');
  await send('now', { when: 'now' });
  await send('now', { when: 'now' });
  await flujo.api().deleteMessage(chat, 'back');
  expect((await open()).outbox.map(({ clientId }) => clientId)).toContain('later');
  flujo.ai.finishAll();
  await waitUntil(async () => (await said()).length === 3 && (await open()).outbox.length === 0, { waitingFor: 'all messages in the talk' });
  await flujo.rest();
  expect(await said()).toEqual(['first', 'now', 'later']);
  expect((await send('later')).entry.state).toBe('delivered');
  expect(await said()).toHaveLength(3);
});

it('gets the result of a workflow whose helpers work in a chat beside it', async () => {
  flujo.ai.thinks = true;
  const { startWorkflowRun } = flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowEngine')>('backend/execution/flow/ultracode/workflowEngine');
  const started = await startWorkflowRun({ conversationId: chat, script: "export const meta = { name: 'Look around' };\nreturn await agent('look around for Jim');" });
  expect(started).toMatchObject({ ok: true, run: { conversationId: chat } });
  await flujo.ai.goOn('look around for Jim', 'Nobody there.');
  flujo.ai.finishAll();
  await waitUntil(() => flujo.ai.told.some(text => text.includes('later for Jim') && text.includes('Nobody there.')), { waitingFor: 'Jim to read the result' });
  await waitUntil(async () => (await open()).outbox.length === 0, { waitingFor: 'the result to stand in the talk' });
  expect((await open()).messages.filter(({ content }) => String(content).includes('Nobody there.'))).toHaveLength(1);
  const [beside] = await flujo.api().helpers(chat);
  expect(beside).toMatchObject({ title: 'Workflow: Look around' });
});
