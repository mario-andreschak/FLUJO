/** Runs that are not over although nothing works on them now. Real routes, runs and files. */
import type { MattersAnswer } from '@/shared/types/chatPage';
import type { PlannedExecution, RunRecord } from '@/shared/types/plannedExecution';
import { chatWithJim } from '../helpers/chatWithJim';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(100_000);

const jim = chatWithJim();
const scheduler = () => jim.flujo.part<typeof import('@/backend/services/scheduler')>('backend/services/scheduler').getSchedulerService();

beforeEach(() => { jim.flujo.ai.thinks = true; });

const create = async (name: string, more: Partial<PlannedExecution> = {}): Promise<PlannedExecution> => {
  const { execution, error } = await scheduler().create({
    name, enabled: true, flowId: 'agent', prompt: `work of ${name}`, trigger: { type: 'schedule', cron: '0 9 1 1 *' }, ...more,
  } as Parameters<ReturnType<typeof scheduler>['create']>[0]);
  if (!execution) throw new Error(error);
  return execution;
};
const start = (execution: PlannedExecution) => scheduler().queueFire(execution, { kind: 'schedule', summary: 'Its time' });
const listed = async (id: string) => (await scheduler().list()).find(({ execution }) => execution.id === id)!;
const history = async (id: string): Promise<RunRecord[]> => (await fetch(`/api/planned-executions/${id}/runs`)).json().then(({ runs }) => runs);
const questionsOf = async ({ name }: PlannedExecution) => (await jim.flujo.api().needsYou()).matters.filter(({ text }) => text === `Which colour for ${name}?`);
/** In the list of the chats, and in the one that a linked computer gets. */
const isShown = async ({ id, name }: PlannedExecution): Promise<boolean> => {
  const inList = (await jim.flujo.api().list({})).groups.needsYou.some(({ plannedExecutionId }) => plannedExecutionId === id);
  const { matters } = await (await fetch('/api/needs-you?workspaces=all')).json() as MattersAnswer;
  expect(matters.some(({ text }) => text === `Which colour for ${name}?`)).toBe(inList);
  return inList;
};
const ask = (name: string) => jim.flujo.ai.goOn(`work of ${name}`, [{
  name: 'question', args: { questions: [{ prompt: `Which colour for ${name}?`, options: ['Blue', 'Red'] }] },
}]);
const isAsking = (execution: PlannedExecution) => waitUntil(async () =>
  (await questionsOf(execution)).length > 0 && Boolean((await listed(execution.id)).now?.[0]?.asks), { waitingFor: 'the question' });
const answer = async (execution: PlannedExecution) => {
  const [{ id }] = await questionsOf(execution);
  await jim.flujo.api().answerMatter(id, { action: 'answer', answers: [['Red']] });
};
/** The connection asks the AI again by itself a few times before the run waits for longer. */
const isBusyUntil = (name: string, reached: () => Promise<boolean>) => waitUntil(async () => {
  if (jim.flujo.ai.isThinkingAbout(`work of ${name}`)) await jim.flujo.ai.goOn(`work of ${name}`, { refusal: 'Too much to do', status: 503 });
  return reached();
}, { waitingFor: 'the AI to be too busy' });
const triesAgainLater = async (id: string) => (await listed(id)).now?.[0]?.waits?.retryAt !== undefined;
const hasEnded = async (id: string) => (await history(id)).length === 1;

describe.each(['without memory', 'with memory'])('an automation %s that asks', kind => {
  const more = async (key: string): Promise<Partial<PlannedExecution>> =>
    (kind === 'with memory' ? { personaId: (await jim.newJim(key, { coreFlowRef: 'agent' })).answerer.id } : {});

  it('asks one question, and its next starts wait for the answer', async () => {
    const execution = await create(`Asks ${kind}`, await more('asks-once'));
    await start(execution);
    await ask(execution.name);
    await isAsking(execution);
    for (let count = 0; count < 4; count += 1) await start(execution);
    await waitUntil(() => scheduler().getStatus(execution).waitingStarts === 4, { waitingFor: 'four starts in the line' });

    expect(await questionsOf(execution)).toHaveLength(1);
    expect((await listed(execution.id)).now).toEqual([expect.objectContaining({ asks: true })]);

    await answer(execution);
    await jim.flujo.ai.goOn('Red', 'Painted it red.');
    await waitUntil(async () => (await history(execution.id)).some(({ status }) => status === 'completed'), { waitingFor: 'the end of the run' });
    expect((await history(execution.id)).at(-1)).toMatchObject({ outputText: 'Painted it red.' });
    await scheduler().delete(execution.id);
  });

  it('leaves its next starts out when that was chosen, and says why', async () => {
    const execution = await create(`Skips ${kind}`, { overlapStrategy: 'skip', ...await more('asks-skips') });
    await start(execution);
    await ask(execution.name);
    await isAsking(execution);
    await (await start(execution)).completion;

    expect(await questionsOf(execution)).toHaveLength(1);
    expect((await history(execution.id)).find(({ status }) => status === 'skipped')?.reason).toEqual({ kind: 'waits-for-answer' });
    await scheduler().delete(execution.id);
  });
});

it('waits for the answer also after FLUJO was closed', async () => {
  const execution = await create('Asks for days');
  await start(execution);
  await ask(execution.name);
  await isAsking(execution);
  await jim.flujo.restart();
  await scheduler().start();
  await start(execution);
  await waitUntil(() => scheduler().getStatus(execution).waitingStarts === 1, { waitingFor: 'the start in the line' });

  await answer(execution);
  await jim.flujo.ai.goOn('Red', 'Painted it red.');
  await jim.flujo.ai.goOn(`work of ${execution.name}`, 'Nothing more to paint.');
  await waitUntil(async () => (await history(execution.id)).filter(({ status }) => status === 'completed').length === 2, { waitingFor: 'both runs' });
});

const REST = {
  'switched off': [(id: string) => scheduler().update(id, { enabled: false }), (id: string) => scheduler().update(id, { enabled: true })],
  'paused with all others': [() => scheduler().setPaused(true), () => scheduler().setPaused(false)],
  'paused until later': [
    (id: string) => scheduler().update(id, { pausedUntil: '2090-01-01T00:00:00Z' }), (id: string) => scheduler().update(id, { pausedUntil: undefined }),
  ],
} as const;

it.each(Object.entries(REST))('its question goes along when it is %s, and comes back with it', async (how, [rest, goOn]) => {
  const execution = await create(`Asks and is ${how}`);
  await start(execution);
  await ask(execution.name);
  await isAsking(execution);
  expect(await isShown(execution)).toBe(true);

  await rest(execution.id);
  await waitUntil(async () => !await isShown(execution), { waitingFor: 'the question to go' });
  await goOn(execution.id);
  await waitUntil(() => isShown(execution), { waitingFor: 'the question to come back' });
  await scheduler().delete(execution.id);
});

it('a deleted automation takes its question along, and brings it back', async () => {
  const execution = await create('Asks and is deleted');
  await start(execution);
  await ask(execution.name);
  await isAsking(execution);
  const { undoId } = await scheduler().delete(execution.id);
  await waitUntil(async () => !await isShown(execution), { waitingFor: 'the question to go' });
  const { restoreTrashItem } = jim.flujo.part<typeof import('@/backend/services/trash')>('backend/services/trash');
  await restoreTrashItem<PlannedExecution>(undoId!, (payload, { deletedAt }) => scheduler().restore(payload, deletedAt));
  await waitUntil(() => isShown(execution), { waitingFor: 'the question to come back' });
  await scheduler().delete(execution.id);
});

it.each(Object.entries(REST).flatMap(([how, steps]) => [['start of its own', how, steps], ['start by hand', how, steps]] as const))('ends a run from a %s that only waits for its next try when it is %s', async (from, how, [rest, goOn]) => {
  const execution = await create(`Busy after a ${from} and ${how}`);
  await (from === 'start by hand' ? scheduler().queueFire(execution, { kind: 'manual', summary: 'Run now' }) : start(execution));
  await isBusyUntil(execution.name, () => triesAgainLater(execution.id));
  await rest(execution.id);
  await waitUntil(() => hasEnded(execution.id), { waitingFor: 'the run to end' });
  expect((await listed(execution.id)).now ?? []).toEqual([]);
  await goOn(execution.id);
});

it('lets a start by hand that stood in the line wait until all go on again', async () => {
  const execution = await create('Busy with one behind it');
  await start(execution);
  await isBusyUntil(execution.name, () => triesAgainLater(execution.id));
  await scheduler().queueFire(execution, { kind: 'manual', summary: 'Run now' });
  await scheduler().setPaused(true);
  await waitUntil(() => hasEnded(execution.id), { waitingFor: 'the run to end' });
  await waitUntil(async () => (await listed(execution.id)).status.waitingStarts === 1, { waitingFor: 'the start to stay in the line' });
  expect((await listed(execution.id)).now ?? []).toEqual([]);

  await scheduler().setPaused(false);
  await jim.flujo.ai.goOn(`work of ${execution.name}`, 'Done after all.');
  await waitUntil(async () => (await history(execution.id)).some(({ status }) => status === 'completed'), { waitingFor: 'the start from the line' });
});

it('ends such a run too when the AI refuses after it was switched off, but not one a person started by hand', async () => {
  const execution = await create('Busy later');
  await start(execution);
  await jim.isThinkingAbout(`work of ${execution.name}`);
  await scheduler().update(execution.id, { enabled: false });
  await isBusyUntil(execution.name, () => hasEnded(execution.id));
  expect((await history(execution.id))[0].status).toBe('error');

  await scheduler().queueFire(execution, { kind: 'manual', summary: 'Run now' });
  await isBusyUntil(execution.name, () => triesAgainLater(execution.id));
  await jim.flujo.api().stopChat((await listed(execution.id)).now![0].conversationId!, { messages: [] });
});
