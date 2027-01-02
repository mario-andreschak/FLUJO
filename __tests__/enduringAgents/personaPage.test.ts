/** The page of an agent with memory: a part at a time, and nothing opened that is not shown. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  claimNextPersonaActivity, enqueuePersonaMailboxItem,
} from '@/backend/services/enduringAgents/activityRuntime';
import { listPersonaFlowDispatches, projectPersonaPresentation, readPersonaRuntimeSnapshot, saveMemoryItems } from '@/backend/services/enduringAgents';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { contradictions, earlierTexts, noteGroups } from '@/backend/services/enduringAgents/noteGroups';
import { PersonaFlowDispatchRecordSchema } from '@/backend/services/enduringAgents/personaFlowDispatchSchema';
import { readPersonaNotes } from '@/backend/services/enduringAgents/personaNotes';
import { persistConversationAtRest } from '@/backend/execution/flow/persistConversationState';
import type { SharedState } from '@/backend/execution/flow/types';
import { readPersonaHistory, readPersonaPage } from '@/backend/services/enduringAgents/personaPage';
import { resultsOf } from '@/backend/services/enduringAgents/personaResults';
import type { MemoryItem, PersonaNoteGroup, PersonaNotes } from '@/shared/types/enduringAgent';
import { getCurrentWorkspace, getWorkspaceDbDir, runWithWorkspace } from '@/utils/workspace';
import { forgetCachedWorkspace } from '@/utils/workspaceCaches';
import { saveFinishedWork } from '../../scripts/lots-of-data/finishedWork';
import { createPersonaFromRole } from './fixtures/personaFactory';

let workspaces = 0;
const fresh = (task: () => Promise<void>) => () => runWithWorkspace(`persona-page-${process.pid}-${workspaces += 1}`, task);
const HERE = { personas: true };
const WORKS = 60;
const SHOW = { look: 50, important: 50, remembered: 50, forgotten: 50 };

const note = (id: string, part: Partial<MemoryItem> = {}): MemoryItem => ({
  schemaVersion: 1, id, personaId: 'ada', kind: 'semantic', scope: 'persona', status: 'active', content: `Text of ${id}`, confidence: 0.5,
  importance: 0.5, sourceRefs: [{ kind: 'user_statement', id: 'said' }], trust: 'explicit_user', createdAt: 1, updatedAt: 1, ...part,
});
const ids = (notes: readonly { id: string }[]) => notes.map(({ id }) => id);
const shownIds = (notes: PersonaNotes | null, group: PersonaNoteGroup) => ids(notes!.groups[group].notes.map((shown) => shown.note));

/** The records of these collections that were opened meanwhile. */
async function openedDuring<Value>(collection: keyof typeof ENDURING_AGENT_COLLECTIONS, task: () => Promise<Value>): Promise<{ value: Value; opened: string[] }> {
  const folder = path.join(getWorkspaceDbDir(), ENDURING_AGENT_COLLECTIONS[collection]);
  const reads = jest.spyOn(fs, 'readFile');
  try {
    const value = await task();
    return { value, opened: reads.mock.calls.map(([file]) => String(file)).filter((file) => file.startsWith(folder)).map((file) => path.basename(file, '.json')) };
  } finally {
    reads.mockRestore();
  }
}

const saveChat = (conversationId: string, title = `About ${conversationId}`) => persistConversationAtRest(conversationId, {
  conversationId, title, status: 'completed', messages: [], trackingInfo: { executionId: 'x', startTime: 1, nodeExecutionTracker: [] },
} as unknown as SharedState);

async function agentWithWork({ chatsGone = 0 } = {}) {
  const { persona } = await createPersonaFromRole({ id: 'ada', name: 'Ada' });
  await saveFinishedWork(getCurrentWorkspace(), persona.id, Array.from({ length: WORKS }, (_, index) => ({
    at: 1_000_000 * (index + 1), asked: `Question ${index}`, answer: `Answer ${index}`, isTask: index % 3 === 0,
  })));
  await Promise.all(Array.from({ length: WORKS - chatsGone }, (_, index) => saveChat(`chat-ada-${chatsGone + index}`)));
  await readPersonaPage(persona.id, { endedTasks: 0 }, HERE);
}

it('shows the same tasks, history and state as the whole record of the agent', fresh(async () => {
  await agentWithWork();
  await enqueuePersonaMailboxItem({ personaId: 'ada', idempotencyKey: 'now', kind: 'assignment', source: { kind: 'assignment', sourceId: 'now' }, summary: 'Now' });
  await enqueuePersonaMailboxItem({ personaId: 'ada', idempotencyKey: 'next', kind: 'assignment', source: { kind: 'assignment', sourceId: 'next' }, summary: 'Next' });
  await claimNextPersonaActivity({ personaId: 'ada', ttlMs: 120_000 });
  const [page, history, snapshot, dispatches] = await Promise.all([
    readPersonaPage('ada', { endedTasks: 50 }, HERE), readPersonaHistory('ada', { chats: 1_000, entries: 1_000 }),
    readPersonaRuntimeSnapshot('ada'), listPersonaFlowDispatches('ada'),
  ]);
  const whole = projectPersonaPresentation(snapshot!.bundle, {
    activeActivityId: snapshot!.runtime.projection.active?.activityId, ...resultsOf(dispatches),
  });
  expect(page!.presentation).toEqual({ tasks: whole.tasks, current: whole.current, queuedInputCount: whole.queuedInputCount });
  expect(page!.presentation.current).not.toBeNull();
  expect(page!.runtime.projection).toEqual(snapshot!.runtime.projection);
  expect(history!.entries).toEqual(whole.history);
  expect(history!.chats).toEqual({ count: whole.conversations.length, shown: whole.conversations.map((chat) => ({ ...chat, title: `About ${chat.conversationId}` })) });
}));

it('lets others work in between while it looks through all finished work', fresh(async () => {
  await agentWithWork();
  let clock = performance.now();
  let [last, longest] = [clock, 0];
  const check = PersonaFlowDispatchRecordSchema.safeParse;
  const spies = [
    jest.spyOn(performance, 'now').mockImplementation(() => clock),
    jest.spyOn(PersonaFlowDispatchRecordSchema, 'safeParse').mockImplementation((value) => { clock += 1; return check(value); }),
  ];
  const look = () => { longest = Math.max(longest, clock - last); last = clock; next = setImmediate(look); };
  let next = setImmediate(look);
  try {
    expect(await listPersonaFlowDispatches('ada')).toHaveLength(WORKS);
  } finally {
    clearImmediate(next);
    spies.forEach((spy) => spy.mockRestore());
  }
  expect(Math.max(longest, clock - last)).toBeLessThan(10);
}));

it('opens the results of the tasks it shows and no other finished work', fresh(async () => {
  await agentWithWork();
  const { value: page, opened } = await openedDuring('flowDispatches', () => readPersonaPage('ada', { endedTasks: 2 }, HERE));
  expect(opened.sort()).toEqual([`dispatch-ada-${WORKS - 3}`, `dispatch-ada-${WORKS - 6}`].sort());
  expect(page!.presentation.tasks.map(({ resultSummary }) => resultSummary).filter(Boolean)).toEqual([`Answer ${WORKS - 3}`, `Answer ${WORKS - 6}`]);
  expect((await openedDuring('activities', () => readPersonaPage('ada', { endedTasks: 2 }, HERE))).opened).toEqual([]);
}));

it('gives the result of the task somebody opened, however long ago it ended', fresh(async () => {
  await agentWithWork();
  const page = await readPersonaPage('ada', { endedTasks: 1, task: 'work-ada-0' }, HERE);
  expect(page!.presentation.tasks.map(({ resultSummary }) => resultSummary).filter(Boolean)).toEqual([`Answer ${WORKS - 3}`, 'Answer 0']);
}));

it('filters what the agent did, and opens only what is shown of it', fresh(async () => {
  await agentWithWork();
  const { value: history, opened } = await openedDuring('flowDispatches', () => (
    readPersonaHistory('ada', { chats: 5, entries: 2, kind: 'assignment', since: 1_000_000 * 31 })
  ));
  expect(history).toMatchObject({ total: WORKS, count: 10, kinds: expect.arrayContaining(['assignment', 'interactive_chat']), outcomes: ['completed'] });
  expect(history!.entries.map(({ resultSummary }) => resultSummary)).toEqual([`Answer ${WORKS - 3}`, `Answer ${WORKS - 6}`]);
  expect(history!.chats).toMatchObject({ count: WORKS, shown: { length: 5 } });
  expect(opened.sort()).toEqual([`dispatch-ada-${WORKS - 3}`, `dispatch-ada-${WORKS - 6}`].sort());
  expect(await readPersonaHistory('ada', { chats: 0, entries: 5, outcome: 'cancelled' })).toMatchObject({ total: WORKS, count: 0, entries: [] });
  expect(await readPersonaHistory('nobody', { chats: 5, entries: 5 })).toBeNull();
}));

it('gives the notes that are shown with those that contradict them, and finds words in all of them', fresh(async () => {
  await createPersonaFromRole({ id: 'ada', name: 'Ada' });
  await saveMemoryItems('ada', Array.from({ length: 80 }, (_, index) => note(`n${index}`, { updatedAt: index + 1 })));
  await saveMemoryItems('ada', [
    note('open', { updatedAt: 900, content: 'Open on Monday', conflictsWith: ['closed'] }), note('closed', { content: 'Closed on Monday', conflictsWith: ['open'] }),
    note('guess', { status: 'candidate' }), note('gone', { status: 'forgotten' }), note('merged', { status: 'forgotten', backfillMergedInto: 'n1' }),
  ]);
  const notes = await readPersonaNotes('ada', { show: { ...SHOW, remembered: 2 } });
  expect(notes!.total).toBe(84);
  expect(notes!.groups.remembered.count).toBe(82);
  expect(shownIds(notes, 'remembered')).toEqual(['open', 'n79']);
  expect(ids(notes!.groups.remembered.notes[0].contradicts)).toEqual(['closed']);
  expect(shownIds(notes, 'look')).toEqual(['guess']);
  expect(shownIds(notes, 'forgotten')).toEqual(['gone']);
  const found = await readPersonaNotes('ada', { query: 'N7 text', show: { ...SHOW, remembered: 3 } });
  expect(found).toMatchObject({ total: 84, groups: { remembered: { count: 11 }, look: { count: 0, notes: [] } } });
  expect(shownIds(found, 'remembered')).toEqual(['n79', 'n78', 'n77']);
  expect(await readPersonaNotes('nobody', { show: SHOW })).toBeNull();
}));

async function damage(damaged: MemoryItem) {
  const { content: _content, ...withoutText } = damaged;
  await fs.writeFile(path.join(getWorkspaceDbDir(), ENDURING_AGENT_COLLECTIONS.memoryItems, 'ada', `${damaged.id}.json`), JSON.stringify(withoutText));
  forgetCachedWorkspace(getCurrentWorkspace());
}

it('counts the suggestions to look at like the page of the notes does, without one that cannot be read', fresh(async () => {
  await createPersonaFromRole({ id: 'ada', name: 'Ada' });
  const suggestion = (id: string) => note(id, { status: 'candidate', trust: 'model_inference' });
  await saveMemoryItems('ada', ['a', 'b', 'c'].map(suggestion));
  await damage(suggestion('b'));
  expect((await readPersonaPage('ada', { endedTasks: 0 }, HERE))!.memory.toLookAt).toBe(2);
  expect((await readPersonaNotes('ada', { show: SHOW }))!.groups.look.count).toBe(2);
}));

it('leaves out a note that cannot be read, also of the count, and shows the next one instead', fresh(async () => {
  await createPersonaFromRole({ id: 'ada', name: 'Ada' });
  await saveMemoryItems('ada', ['a', 'b', 'c', 'd'].map((id, index) => note(id, { updatedAt: 9 - index })));
  await damage(note('b', { updatedAt: 8 }));
  for (const [remembered, query, shown] of [[2, '', ['a', 'c']], [Number.MAX_SAFE_INTEGER, '', ['a', 'c', 'd']], [2, 'text', ['a', 'c']]] as const) {
    const notes = await readPersonaNotes('ada', { query, show: { ...SHOW, remembered } });
    expect(notes).toMatchObject({ total: 3, groups: { remembered: { count: 3 } } });
    expect(shownIds(notes, 'remembered')).toEqual(shown);
  }
}));

it('opens a note as it is today, also by the address of an earlier text', fresh(async () => {
  await createPersonaFromRole({ id: 'ada', name: 'Ada' });
  await saveMemoryItems('ada', [note('first', { status: 'superseded', content: 'eight' })]);
  await saveMemoryItems('ada', [note('second', { status: 'superseded', content: 'nine', supersedes: ['first'] })]);
  await saveMemoryItems('ada', [note('third', { content: 'ten', supersedes: ['second'] }), note('other')]);
  const opened = async (open: string) => (await readPersonaNotes('ada', { show: SHOW, open }))!.opened;
  for (const id of ['first', 'third']) {
    expect(await opened(id)).toMatchObject({ note: { id: 'third' }, earlier: [{ id: 'second' }, { id: 'first' }] });
  }
  expect(await opened('other')).toMatchObject({ note: { id: 'other' }, earlier: [] });
  expect(await opened('look')).toBeUndefined();
}));

const byId = (notes: MemoryItem[]) => new Map(notes.map((item) => [item.id, item]));

it('sorts notes into their groups, the surest one to look at first and the newest elsewhere', () => {
  const groups = noteGroups([
    note('old', { updatedAt: 1 }), note('new', { updatedAt: 9 }), note('pinned'),
    note('unsure', { status: 'candidate', confidence: 0.2, updatedAt: 9 }), note('sure', { status: 'candidate', confidence: 0.8 }),
    note('gone', { status: 'forgotten' }), note('merged', { status: 'forgotten', backfillMergedInto: 'new' }), note('replaced', { status: 'superseded' }),
  ], ['pinned']);
  expect(Object.fromEntries(Object.entries(groups).map(([name, notes]) => [name, ids(notes)]))).toEqual({
    look: ['sure', 'unsure'], important: ['pinned'], remembered: ['new', 'old'], forgotten: ['gone'],
  });
});

it('names contradictions only between notes that are in use', () => {
  const notes = [note('a', { conflictsWith: ['b', 'c', 'a', 'none'] }), note('b', { status: 'candidate' }), note('c', { status: 'forgotten' })];
  expect(ids(contradictions(notes[0], byId(notes)))).toEqual(['b']);
  expect(contradictions({ ...notes[2], conflictsWith: ['a'] }, byId(notes))).toEqual([]);
});

it('lists what a note said before, each text once', () => {
  const notes = [
    note('1', { content: 'eight', status: 'superseded' }), note('2', { content: 'nine', status: 'superseded', supersedes: ['1'] }),
    note('3', { content: 'eight', status: 'superseded', supersedes: ['2'] }), note('4', { content: 'nine', supersedes: ['3'] }),
  ];
  expect(ids(earlierTexts(notes[3], byId(notes)))).toEqual(['3']);
});

it('names no chat that is gone, in the history, at the tasks and at a note', fresh(async () => {
  await agentWithWork({ chatsGone: WORKS - 2 });
  const history = await readPersonaHistory('ada', { chats: 10, entries: WORKS });
  const there = [`chat-ada-${WORKS - 1}`, `chat-ada-${WORKS - 2}`];
  expect(history!.chats).toMatchObject({ count: 2, shown: there.map((conversationId) => ({ conversationId })) });
  expect(history!.count).toBe(WORKS);
  expect(history!.entries.flatMap(({ recordLinks }) => recordLinks)).toEqual(there.map((id) => ({ kind: 'conversation', id })));
  expect((await readPersonaPage('ada', { endedTasks: 5 }, HERE))!.presentation.tasks.flatMap(({ recordLinks = [] }) => recordLinks)).toEqual([]);

  const from = (chat: string, observedAt: number) => ({ kind: 'user_statement' as const, id: chat, uri: `flujo://conversation/${chat}`, observedAt });
  await saveMemoryItems('ada', [note('learned', { sourceRefs: [from('chat-ada-0', 9), from(there[0], 5)] }), note('old', { sourceRefs: [from('chat-ada-0', 9)] })]);
  const chatOf = async (open: string) => (await readPersonaNotes('ada', { show: SHOW, open }))!.opened!.chat;
  expect(await chatOf('learned')).toBe(there[0]);
  expect(await chatOf('old')).toBeUndefined();
}));

it('calls a chat in the history by its title', fresh(async () => {
  await agentWithWork();
  const [{ conversationId }] = (await readPersonaHistory('ada', { chats: 1, entries: 0 }))!.chats.shown;
  await saveChat(conversationId, 'Flour for Monday');
  expect((await readPersonaHistory('ada', { chats: 1, entries: 0 }))!.chats.shown).toEqual([expect.objectContaining({ conversationId, title: 'Flour for Monday' })]);
}));
