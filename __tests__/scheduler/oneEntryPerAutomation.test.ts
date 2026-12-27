/** An automation is one entry of the chat list, with the newest thing it said. Real routes, runs and files. */
import { chatsWhereSaid } from '@/frontend/chat/store/said';
import type { ChatPageState } from '@/frontend/chat/store/state';
import { chatGroupOf, isInChatList, isUnread, type ConversationListItem } from '@/shared/types/chatPage';
import { tellOf, type PlannedExecution, type RunRecord } from '@/shared/types/plannedExecution';
import { asResultOfHelper } from '@/shared/utils/helperResult';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const scheduler = () => jim.flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();
/** Half a day away: the clock of FLUJO runs in here too, and only the test may start them. */
const hour = (new Date().getHours() + 12) % 24;
const everyDay = { type: 'schedule', cron: `0 ${hour} * * *` } as const;
const everyFiveMinutes = { type: 'schedule', cron: `*/5 ${hour} * * *` } as const;

const create = async (name: string, more: Partial<PlannedExecution> = {}): Promise<PlannedExecution> => {
  const { execution, error } = await scheduler().create({
    name, enabled: true, flowId: 'agent', prompt: `work of ${name}`, trigger: everyDay, ...more,
  } as Parameters<ReturnType<typeof scheduler>['create']>[0]);
  if (!execution) throw new Error(error);
  return execution;
};
const start = (execution: PlannedExecution) => scheduler().fire(execution, { kind: 'schedule', summary: 'Its time' });
const run = async (execution: PlannedExecution, says: Parameters<typeof jim.flujo.ai.goOn>[1]): Promise<RunRecord> => {
  const running = start(execution);
  await jim.flujo.ai.goOn(`work of ${execution.name}`, says);
  return await running as RunRecord;
};
const list = async (query = {}): Promise<ConversationListItem[]> => {
  const { groups, rows } = await jim.flujo.api().list(query);
  return [...Object.values(groups).flat(), ...rows];
};
const rowsOf = async ({ id }: PlannedExecution, query = {}) => (await list(query)).filter(row => row.plannedExecutionId === id);
const isGone = (chat: string) => waitUntil(async () => !(await list({ view: 'all' })).some(({ id }) => id === chat)
  && jim.flujo.api().openChat(chat, {}).then(() => false, () => true), { waitingFor: 'the chat of the earlier run to go' });

beforeEach(() => { jim.flujo.ai.thinks = true; });

it('shows one entry with the newest answer, unread, and keeps it while the next run works', async () => {
  await list();
  const invoices = await create('invoices');
  await run(invoices, '**Three** invoices are open:\n- [Miller](https://example.org)');
  const [first, ...others] = await rowsOf(invoices);
  expect(others).toEqual([]);
  expect(first).toMatchObject({ title: 'invoices', automation: { tell: 'always', newest: first.id, answer: 'Three invoices are open: Miller' } });
  expect(chatGroupOf(first)).toBe('automations');
  expect(isUnread(first)).toBe(true);

  const second = start(invoices);
  await jim.isThinkingAbout('work of invoices');
  const [still, ...more] = await rowsOf(invoices);
  expect(more).toEqual([]);
  expect(still).toMatchObject({ id: first.id, automation: { newest: first.id, atWork: expect.any(String) } });

  await jim.flujo.ai.goOn('work of invoices', 'None is open.');
  const { conversationId } = await second as RunRecord;
  expect(await rowsOf(invoices)).toEqual([expect.objectContaining({ id: conversationId, automation: { tell: 'always', newest: conversationId, answer: 'None is open.' } })]);
  await expect(jim.flujo.api().openChat(first.id, {})).resolves.toBeDefined();
});

it('tells what the person chose: every answer, only trouble, or nothing', async () => {
  const quiet = await create('quiet', { tell: 'never' });
  await run(quiet, 'Nothing to say.');
  expect(await rowsOf(quiet)).toEqual([]);

  const careful = await create('careful', { tell: 'problems' });
  await run(careful, 'All is well.');
  expect(await rowsOf(careful)).toEqual([]);
  await run(careful, { refusal: 'The till is closed' });
  expect(await rowsOf(careful)).toEqual([expect.objectContaining({ status: 'error' })]);

  await scheduler().update(quiet.id, { tell: 'always' });
  await run(quiet, 'Now you hear me.');
  expect(await rowsOf(quiet)).toHaveLength(1);
  await scheduler().update(quiet.id, { tell: 'never' });
  expect(await rowsOf(quiet)).toEqual([]);
});

it('goes on with automations of older versions as the person had them', async () => {
  const kept = await create('kept', { saveConversations: true });
  const silent = await create('silent', { saveConversations: false });
  expect([kept.tell, silent.tell]).toEqual(['always', 'never']);
  const old = { saveConversations: false } as const;
  expect([tellOf({ ...old, approvalPolicy: 'pause' }), tellOf({ ...old, approvalPolicy: 'matters' }), tellOf({ ...old, approvalPolicy: 'fail' }), tellOf({})])
    .toEqual(['always', 'always', 'never', 'never']);
});

it('keeps only the newest chat of one that starts often, and those a person has to do with', async () => {
  const often = await create('often', { trigger: everyFiveMinutes });
  const first = await run(often, 'One.');
  const second = await run(often, 'Two.');
  await isGone(first.conversationId);
  await jim.flujo.api().markChats([second.conversationId], { seenAt: Date.now() });
  const third = await run(often, 'Three.');
  const fourth = await run(often, 'Four.');
  await isGone(third.conversationId);
  await expect(jim.flujo.api().openChat(second.conversationId, {})).resolves.toBeDefined();
  expect((await rowsOf(often)).map(({ id }) => id)).toEqual([fourth.conversationId]);

  const { runs } = await (await fetch(`/api/planned-executions/${often.id}/runs`)).json() as { runs: Array<RunRecord & { hasChat?: true }> };
  expect(runs.map(({ outputText, hasChat }) => [outputText, hasChat])).toEqual([['One.', undefined], ['Two.', true], ['Three.', undefined], ['Four.', true]]);
});

it('keeps only the newest chat of an agent with memory too, once the agent has made its notes from the others', async () => {
  const { answerer } = await jim.newJim('works often');
  const often = await create('often for Jim', { flowId: answerer.id, trigger: everyFiveMinutes });
  const { listPersonaFlowDispatches } = jim.dispatcher();
  const work = async (kind: string) => (await listPersonaFlowDispatches(answerer.id)).filter(({ admission }) => admission.kind === kind);
  const isReading = () => waitUntil(async () => (await work('maintenance')).some(({ state }) => state === 'running'), { waitingFor: 'Jim to read the chat for his notes' });

  const first = await run(often, 'One.');
  await isReading();
  const running = start(often);
  jim.flujo.ai.finishAll();
  const second = await running as RunRecord;
  await jim.isDone();
  await jim.flujo.api().markChats([second.conversationId], { seenAt: Date.now() });
  jim.flujo.ai.thinks = false;
  const third = await start(often) as RunRecord;
  await jim.isDone();
  const fourth = await start(often) as RunRecord;
  await isGone(first.conversationId);
  await isGone(third.conversationId);
  await jim.isDone();
  await expect(jim.flujo.api().openChat(second.conversationId, {})).resolves.toBeDefined();
  expect((await rowsOf(often)).map(({ id }) => id)).toEqual([fourth.conversationId]);

  const madeNotesIn = (await work('maintenance')).map(({ outcome }) => outcome!.conversationId!);
  expect(madeNotesIn).toHaveLength(4);
  const isThere = await Promise.all(madeNotesIn.map(chat => jim.flujo.api().openChat(chat, {}).then(() => true, () => false)));
  expect(isThere).toEqual([false, true, false, true]);

  const { readPersonaHistory } = jim.flujo.part<typeof import('@/backend/services/enduringAgents/personaPage')>('backend/services/enduringAgents/personaPage');
  const history = await readPersonaHistory(answerer.id, { chats: 10, entries: 50, kind: 'scheduled' });
  expect(history!.chats).toMatchObject({ count: 2, shown: [{ conversationId: fourth.conversationId }, { conversationId: second.conversationId }] });
  expect(history!.entries.map(({ recordLinks }) => recordLinks.map(({ id }) => id))).toEqual([[fourth.conversationId], [], [second.conversationId], []]);
});

it('stays pinned with the next answer, and does not bring back the one before when it is deleted', async () => {
  const pinned = await create('pinned');
  const first = await run(pinned, 'One.');
  await jim.flujo.api().markChats([first.conversationId], { pinned: true });
  const second = await run(pinned, 'Two.');
  expect(await rowsOf(pinned)).toEqual([expect.objectContaining({ id: second.conversationId, pinned: true })]);
  await jim.flujo.api().markChats([second.conversationId], { pinned: null });
  expect((await rowsOf(pinned))[0].pinned).toBeUndefined();

  await jim.flujo.api().deleteChats([second.conversationId]);
  expect(await rowsOf(pinned)).toEqual([]);
  const third = await run(pinned, 'Three.');
  expect((await rowsOf(pinned)).map(({ id }) => id)).toEqual([third.conversationId]);
});

it('is found by a link to its answer also when it is pinned, and all its chats after it was deleted', async () => {
  const invoices = await create('found');
  const first = await run(invoices, 'One.');
  const second = await run(invoices, 'Two.');
  await jim.flujo.api().markChats([second.conversationId], { pinned: true });
  const [found] = await list({ automation: invoices.id, view: 'all', limit: 1 });
  expect(found.automation?.newest).toBe(second.conversationId);
  expect(found.automation?.isGone).toBeUndefined();

  await scheduler().delete(invoices.id);
  const left = await list({ automation: invoices.id, view: 'all' });
  expect(left.map(({ id }) => id).sort()).toEqual([first.conversationId, second.conversationId].sort());
  expect(left.map(({ automation }) => automation?.isGone)).toEqual([true, true]);
});

it('says what a helper came to without the note about the helper', async () => {
  const asks = await create('asks a helper');
  const record = await run(asks, asResultOfHelper('"Look it up"', 'Nothing is open.'));
  expect(record.outputText).toBe('Nothing is open.');
  expect((await rowsOf(asks))[0].automation?.answer).toBe('Nothing is open.');
});

it('keeps its place when a person goes on in the answer', async () => {
  const talks = await create('talks');
  const { conversationId } = await run(talks, 'One.');
  await jim.flujo.api().sendMessage(conversationId, { clientId: 'more', text: 'Tell me more', when: 'after' });
  await jim.isThinkingAbout('Tell me more');
  expect((await rowsOf(talks)).map(({ id }) => id)).toEqual([conversationId]);
  await jim.flujo.ai.goOn('Tell me more', 'There is more.');
  await jim.flujo.rest();
  const next = await run(talks, 'Two.');
  expect((await rowsOf(talks)).map(({ id }) => id).sort()).toEqual([conversationId, next.conversationId].sort());
});

it('finds what an earlier run said, though only the newest has a row', () => {
  const run = (id: string, newest: string) => ({ id, title: 'Rent', createdAt: 1, updatedAt: 1, status: 'completed', automation: { newest, tell: 'always' } }) as unknown as ConversationListItem;
  const rows = new Map([run('earlier', 'latest'), run('latest', 'latest')].map(row => [row.id, row]));
  expect([...rows.values()].filter(row => isInChatList(row, {})).map(({ id }) => id)).toEqual(['latest']);
  const said = { query: { q: 'gas bill' }, places: new Map([['earlier', []]]) } as unknown as ChatPageState['said'];
  expect(chatsWhereSaid({ said, rows, list: { order: ['latest'], more: false } as unknown as ChatPageState['list'] })).toEqual(['earlier']);
});
