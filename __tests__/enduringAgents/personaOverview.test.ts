/** All agents with memory at one look: what stands on a card is what the page of that agent says. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createPublicRole, readPersonaComposition, saveMemoryItems } from '@/backend/services/enduringAgents';
import { claimNextPersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents/activityRuntime';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { readPersonaNotes } from '@/backend/services/enduringAgents/personaNotes';
import { readPersonaOverview } from '@/backend/services/enduringAgents/personaOverview';
import { readPersonaPage } from '@/backend/services/enduringAgents/personaPage';
import { getPersona, savePersonaWorkItem } from '@/backend/services/enduringAgents/store';
import type { MemoryItem, PersonaCard, PersonaWorkItem } from '@/shared/types/enduringAgent';
import { agentGroups, agentState, isAbility, isGoalOpen, stuckWork, tasksToCome } from '@/shared/utils/agentWork';
import { saveCollectionItem } from '@/utils/storage/backend';
import { getCurrentWorkspace, getWorkspaceDbDir, runWithWorkspace } from '@/utils/workspace';
import { saveFinishedWork } from '../../scripts/lots-of-data/finishedWork';
import { createPersonaFromRole } from './fixtures/personaFactory';

const HERE = { personas: true };
const DAY = 86_400_000;
let workspaces = 0;
const fresh = (task: () => Promise<void>) => () => runWithWorkspace(`persona-overview-${process.pid}-${workspaces += 1}`, task);

const agent = (id: string, part: { mission?: string } = {}) => createPersonaFromRole({ id, name: id, ...part });
const change = async (id: string, part: object) => saveCollectionItem(ENDURING_AGENT_COLLECTIONS.personas, id, { ...await getPersona(id), ...part });
const task = (personaId: string, title: string, part: Partial<PersonaWorkItem> = {}) => savePersonaWorkItem({
  schemaVersion: 1, id: `${personaId}-${title}`.replaceAll(' ', '-'), personaId, title, status: 'open', priority: 'normal', dependencyIds: [],
  createdAt: 1, updatedAt: 1, ...part,
});
const goal = (state: 'active' | 'needs_input', part: object = {}) => ({
  successCriteria: 'The list is empty', state, rounds: 7, roundsInWindow: 3, maxRoundsPerDay: 12, dailyWindowStartedAt: Date.now(),
  continuationIntervalMs: 60_000, maxConsecutiveFailures: 3, consecutiveFailures: 0, ...part,
});
const note = (personaId: string, id: string, part: Partial<MemoryItem> = {}): MemoryItem => ({
  schemaVersion: 1, id, personaId, kind: 'semantic', scope: 'persona', status: 'active', content: `Text of ${id}`, confidence: 0.5,
  importance: 0.5, sourceRefs: [{ kind: 'user_statement', id: 'said' }], trust: 'explicit_user', createdAt: 1, updatedAt: 1, ...part,
});
const queue = (personaId: string, title: string) => enqueuePersonaMailboxItem({
  personaId, idempotencyKey: title, kind: 'assignment', source: { kind: 'assignment', sourceId: `${personaId}-${title}`.replaceAll(' ', '-') }, summary: title,
});

const names = (cards: readonly PersonaCard[]) => cards.map(({ persona }) => persona.name);
const titles = (items: readonly { title: string }[]) => items.map(({ title }) => title);

it('says of each agent what the page of that agent says', fresh(async () => {
  for (const id of ['ada', 'bob', 'cleo', 'dora']) await agent(id);
  await saveFinishedWork(getCurrentWorkspace(), 'ada', Array.from({ length: 30 }, (_, index) => ({
    at: 1_000_000 * (index + 1), asked: `Question ${index}`, answer: `Answer ${index}`, isTask: true,
  })));
  for (const title of ['now', 'first', 'second', 'third']) {
    await task('ada', title);
    await queue('ada', title);
  }
  await claimNextPersonaActivity({ personaId: 'ada', ttlMs: 120_000 });
  await task('bob', 'late', { deadline: 1 });
  await task('bob', 'no idea', { status: 'blocked' });
  await task('bob', 'paused by me', { status: 'blocked', goalControlState: 'paused' });
  await task('bob', 'before', { status: 'completed', completedAt: 5, updatedAt: 5 });
  await task('bob', 'after that', { dependencyIds: ['bob-before'], deadline: 2 });
  await task('bob', 'waits for no idea', { status: 'open', dependencyIds: ['bob-no-idea'] });
  await task('cleo', 'empty the list', { goal: goal('needs_input', { interventionReason: 'Which list?' }) });
  await task('dora', 'keep it clean', { goal: goal('active', { nextRunAt: Date.now() + DAY }) });
  await saveMemoryItems('dora', [note('dora', 'a'), note('dora', 'b'), note('dora', 'c', { status: 'candidate' }), note('dora', 'd', { status: 'forgotten' })]);

  const { agents, total, unread } = await readPersonaOverview({ show: 24 }, HERE);
  expect({ total, unread, names: names(agents).sort() }).toEqual({ total: 4, unread: [], names: ['ada', 'bob', 'cleo', 'dora'] });
  for (const card of agents) {
    const { id } = card.persona;
    const [page, notes, composition] = [
      (await readPersonaPage(id, { endedTasks: 50 }, HERE))!, await readPersonaNotes(id, { show: { look: 9, important: 9, remembered: 9, forgotten: 9 } }),
      (await readPersonaComposition(id))!,
    ];
    const { groups } = notes!;
    expect(card).toMatchObject({
      state: agentState(page), groups: agentGroups(page), asks: page.asks,
      stuck: { count: stuckWork(page).length }, toCome: { count: tasksToCome(page).length },
      current: page.presentation.current,
      counts: {
        notes: groups.look.count + groups.important.count + groups.remembered.count, notesToLookAt: page.memory.toLookAt, apps: page.appGrants.length,
        abilities: composition.behaviorCards.filter(({ slotKey }) => isAbility(slotKey, Boolean(composition.core))).length,
      },
    });
    expect(titles(card.stuck.first)).toEqual(titles(stuckWork(page)).slice(0, 2));
    expect(titles(card.toCome.first)).toEqual(titles(tasksToCome(page)).slice(0, 2));
    expect([...titles(card.goals), ...titles(card.stuck.first.filter((item) => item.goal))].sort()).toEqual(titles(page.workItems.filter(isGoalOpen)).sort());
    expect(card.last?.title).toBe(page.presentation.tasks.find(({ state }) => state === 'completed')?.title);
  }
  const cardOf = (name: string) => agents.find(({ persona }) => persona.name === name)!;
  expect(cardOf('ada')).toMatchObject({ state: 'working', task: { title: 'now' }, toCome: { count: 3, first: [{ title: 'first' }, { title: 'second' }] }, last: { kind: 'task', title: 'Question 29' } });
  expect(cardOf('bob')).toMatchObject({ state: 'stuck', stuck: { count: 3 }, last: { title: 'before', at: 5 } });
  expect(cardOf('cleo')).toMatchObject({ state: 'stuck', stuck: { first: [{ title: 'empty the list', goal: { interventionReason: 'Which list?' } }] }, goals: [] });
  expect(cardOf('dora')).toMatchObject({ state: 'free', goals: [{ goal: { roundsInWindow: 3, maxRoundsPerDay: 12 } }], next: { kind: 'goal', title: 'keep it clean' }, counts: { notes: 3, notesToLookAt: 1 } });
}));

it('puts first who needs the person, counts all of them, and finds them by name, by what they are for and by folder', fresh(async () => {
  for (const id of ['free', 'loved', 'paused', 'stuck', 'works']) await agent(id, { mission: id === 'free' ? 'Writes the newsletter' : 'Helps' });
  await change('loved', { favorite: true, folder: 'Office/Mail' });
  await change('paused', { lifecycleState: 'sleeping' });
  await task('stuck', 'late', { deadline: 1 });
  await task('paused', 'late', { deadline: 1 });
  await task('works', 'late', { deadline: 1 });
  await task('works', 'now');
  await queue('works', 'now');
  await claimNextPersonaActivity({ personaId: 'works', ttlMs: 120_000 });

  const all = await readPersonaOverview({ show: 24 }, HERE);
  expect(names(all.agents).slice(2)).toEqual(['loved', 'free', 'paused']);
  expect(names(all.agents).slice(0, 2).sort()).toEqual(['stuck', 'works']);
  expect(all.counts).toEqual({ all: 5, 'needs-you': 2, working: 1, resting: 2, paused: 1 });
  expect((await readPersonaOverview({ show: 2 }, HERE)).agents).toEqual(all.agents.slice(0, 2));
  expect(names((await readPersonaOverview({ show: 24, group: 'working' }, HERE)).agents)).toEqual(['works']);
  for (const [query, found] of [['newsletter', ['free']], ['mail office', ['loved']], ['PAUS', ['paused']], ['nobody', []]] as const) {
    const { agents, counts, total } = await readPersonaOverview({ show: 24, query }, HERE);
    expect([names(agents), counts.all, total]).toEqual([found, found.length, 5]);
  }
}));

it('keeps the others when the files of one agent cannot be read', fresh(async () => {
  for (const id of ['ada', 'bob', 'cleo']) await agent(id);
  await task('cleo', 'write');
  const db = getWorkspaceDbDir();
  await fs.writeFile(path.join(db, ENDURING_AGENT_COLLECTIONS.personas, 'bob.json'), '{"id":"bob"');
  const work = path.join(db, ENDURING_AGENT_COLLECTIONS.workItems, 'cleo', 'cleo-write.json');
  const { title: _title, ...rest } = JSON.parse(await fs.readFile(work, 'utf8'));
  await fs.writeFile(work, JSON.stringify(rest));
  const { agents, unread, counts } = await readPersonaOverview({ show: 24 }, HERE);
  expect([names(agents), unread, counts.all]).toEqual([['ada'], [{ id: 'bob' }, { id: 'cleo', name: 'cleo' }], 3]);
  expect((await readPersonaOverview({ show: 24, query: 'cle' }, HERE)).unread).toEqual([{ id: 'cleo', name: 'cleo' }]);
}));

it('opens no finished work but the last of it', fresh(async () => {
  await agent('ada');
  await saveFinishedWork(getCurrentWorkspace(), 'ada', Array.from({ length: 60 }, (_, index) => ({
    at: 1_000_000 * (index + 1), asked: `Question ${index}`, answer: `Answer ${index}`, isTask: index % 2 === 0,
  })));
  const reads = jest.spyOn(fs, 'readFile');
  const opened = async (collection: keyof typeof ENDURING_AGENT_COLLECTIONS) => {
    reads.mockClear();
    await readPersonaOverview({ show: 24 }, HERE);
    const folder = path.join(getWorkspaceDbDir(), ENDURING_AGENT_COLLECTIONS[collection]);
    return reads.mock.calls.map(([file]) => String(file)).filter((file) => file.startsWith(folder) && !file.includes('index')).length;
  };
  try {
    expect(await opened('workItems')).toBeLessThanOrEqual(4);
    expect(await opened('activities')).toBe(0);
    expect(await opened('flowDispatches')).toBe(0);
  } finally {
    reads.mockRestore();
  }
}));

it('names the template of an agent only when it is called otherwise', fresh(async () => {
  const { currentVersionId: roleVersionId } = await createPublicRole({ name: 'Bookkeeper', prompt: 'Keep the books.' });
  for (const name of ['Bookkeeper', 'Mia']) await createPersonaFromRole({ name, mission: 'Keep the books.', roleVersionId });
  const { agents } = await readPersonaOverview({ show: 24 }, HERE);
  expect(Object.fromEntries(agents.map(({ persona, role }) => [persona.name, role]))).toEqual({ Bookkeeper: undefined, Mia: 'Bookkeeper' });
}));
