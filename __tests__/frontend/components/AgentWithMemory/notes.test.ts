import { chatsOfNote } from '@/shared/utils/chatsOfNote';
import {
  contradictions, daysLeft, dayTime, earlierTexts, earlierVersions, mayBeImportant, newestVersion, noteGroups, noteSource, searchNotes,
} from '@/frontend/components/AgentWithMemory/memory/notes';
import { dayInputValue } from '@/frontend/utils/dayInput';
import type { MemoryItem } from '@/shared/types/enduringAgent';

const DAY = 86_400_000;
const note = (part: Partial<MemoryItem> & { id: string }) => ({
  content: part.id, status: 'active', confidence: 0.5, trust: 'explicit_user', sourceRefs: [], createdAt: 1, updatedAt: 1, ...part,
}) as unknown as MemoryItem;
const ids = (notes: readonly MemoryItem[]) => notes.map(({ id }) => id);
const byId = (notes: MemoryItem[]) => new Map(notes.map((item) => [item.id, item]));

it('sorts notes into their groups, the surest one to look at first and the newest elsewhere', () => {
  const groups = noteGroups([
    note({ id: 'old', updatedAt: 1 }),
    note({ id: 'new', updatedAt: 9 }),
    note({ id: 'pinned' }),
    note({ id: 'unsure', status: 'candidate', confidence: 0.2, updatedAt: 9 }),
    note({ id: 'sure', status: 'candidate', confidence: 0.8 }),
    note({ id: 'gone', status: 'forgotten' }),
    note({ id: 'merged', status: 'forgotten', backfillMergedInto: 'new' }),
    note({ id: 'replaced', status: 'superseded' }),
  ], ['pinned']);
  expect(ids(groups.look)).toEqual(['sure', 'unsure']);
  expect(ids(groups.important)).toEqual(['pinned']);
  expect(ids(groups.remembered)).toEqual(['new', 'old']);
  expect(ids(groups.forgotten)).toEqual(['gone']);
});

it('finds notes that hold every word, in any order', () => {
  const notes = [note({ id: 'a', content: 'Invoices are due after 14 days' }), note({ id: 'b', content: 'Invoices go to Ms Berg' })];
  expect(ids(searchNotes(notes, 'DAYS invoices'))).toEqual(['a']);
  expect(searchNotes(notes, '  ')).toHaveLength(2);
});

it('names contradictions only between notes that are in use', () => {
  const notes = [
    note({ id: 'a', conflictsWith: ['b', 'c', 'a', 'none'] }),
    note({ id: 'b', status: 'candidate' }),
    note({ id: 'c', status: 'forgotten' }),
  ];
  expect(ids(contradictions(notes[0], byId(notes)))).toEqual(['b']);
  expect(contradictions({ ...notes[2], conflictsWith: ['a'] }, byId(notes))).toEqual([]);
});

it('follows a note back to every earlier text, and forward to the newest', () => {
  const notes = [
    note({ id: 'first', status: 'superseded' }),
    note({ id: 'second', status: 'superseded', supersedes: ['first'] }),
    note({ id: 'third', supersedes: ['second'] }),
  ];
  expect(ids(earlierVersions(notes[2], byId(notes)))).toEqual(['second', 'first']);
  expect(newestVersion('first', notes)?.id).toBe('third');
  expect(newestVersion('third', notes)?.id).toBe('third');
});

it('counts whole days until an unconfirmed note is forgotten', () => {
  const candidate = (expiresAt?: number) => note({ id: 'x', status: 'candidate', expiresAt });
  expect(daysLeft(candidate(3 * DAY + 5), 0)).toBe(3);
  expect(daysLeft(candidate(5), 0)).toBe(0);
  expect(daysLeft(candidate(5), 10)).toBe(0);
  expect(daysLeft(candidate(), 0)).toBeUndefined();
  expect(daysLeft(note({ id: 'y', expiresAt: DAY }), 0)).toBeUndefined();
});

it('lists what a note said before, each text once', () => {
  const notes = [
    note({ id: '1', content: 'eight', status: 'superseded' }),
    note({ id: '2', content: 'nine', status: 'superseded', supersedes: ['1'] }),
    note({ id: '3', content: 'eight', status: 'superseded', supersedes: ['2'] }),
    note({ id: '4', content: 'nine', supersedes: ['3'] }),
  ];
  expect(ids(earlierTexts(notes[3], byId(notes)))).toEqual(['3']);
});

it('offers "always in mind" only for facts a person or an app stands for', () => {
  expect(mayBeImportant(note({ id: 'a' }))).toBe(true);
  expect(mayBeImportant(note({ id: 'b', trust: 'model_inference' }))).toBe(false);
  expect(mayBeImportant(note({ id: 'c', status: 'candidate' }))).toBe(false);
});

it('takes a day from its start or to its end, and keeps the exact time of a day nobody changed', () => {
  const start = new Date(2026, 11, 24).getTime();
  expect(dayTime('2026-12-24', 'start')).toBe(start);
  expect(dayTime('2026-12-24', 'end')).toBe(new Date(2026, 11, 24, 23, 59, 59, 999).getTime());
  expect(dayTime('2026-12-24', 'start', start + 5)).toBe(start + 5);
  expect(dayTime('', 'end')).toBeUndefined();
  expect(dayInputValue(start)).toBe('2026-12-24');
});

it('says "From you" only at what the person wrote or confirmed', () => {
  const sourceRefs = [
    { kind: 'user_statement', id: 'e1', uri: 'flujo://conversation/monday', observedAt: 1 },
    { kind: 'user_statement', id: 'e2', uri: 'flujo://conversation/friday', observedAt: 5 },
  ] as MemoryItem['sourceRefs'];
  const concluded = note({ id: 'concluded', status: 'candidate', trust: 'model_inference', sourceRefs });
  expect(noteSource(concluded)).toBe('agentPage.memory.fromAgent');
  expect(chatsOfNote(concluded)).toEqual(['friday', 'monday']);
  expect(noteSource({ ...concluded, status: 'active' } as MemoryItem)).toBe('agentPage.memory.fromAgent');
  expect(noteSource({ ...concluded, status: 'active', reviewedAt: 9 } as MemoryItem)).toBe('agentPage.memory.fromYou');
  expect(noteSource(note({ id: 'written' }))).toBe('agentPage.memory.fromYou');
  expect(noteSource(note({ id: 'app', trust: 'verified_tool', sourceRefs }))).toBe('agentPage.memory.fromApp');
  expect(noteSource(note({ id: 'outside', trust: 'external_untrusted', sourceRefs, reviewedAt: 9 }))).toBe('agentPage.memory.fromOutside');
});
