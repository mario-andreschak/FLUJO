import { chatsOfNote } from '@/shared/utils/chatsOfNote';
import { daysLeft, dayTime, mayBeImportant, noteSource } from '@/frontend/components/AgentWithMemory/memory/notes';
import { dayInputValue } from '@/frontend/utils/dayInput';
import type { MemoryItem } from '@/shared/types/enduringAgent';

const DAY = 86_400_000;
const note = (part: Partial<MemoryItem> & { id: string }) => ({
  content: part.id, status: 'active', confidence: 0.5, trust: 'explicit_user', sourceRefs: [], createdAt: 1, updatedAt: 1, ...part,
}) as unknown as MemoryItem;

it('counts whole days until an unconfirmed note is forgotten', () => {
  const candidate = (expiresAt?: number) => note({ id: 'x', status: 'candidate', expiresAt });
  expect(daysLeft(candidate(3 * DAY + 5), 0)).toBe(3);
  expect(daysLeft(candidate(5), 0)).toBe(0);
  expect(daysLeft(candidate(5), 10)).toBe(0);
  expect(daysLeft(candidate(), 0)).toBeUndefined();
  expect(daysLeft(note({ id: 'y', expiresAt: DAY }), 0)).toBeUndefined();
});

it('offers "always in mind" for every note that counts, but not for text from outside', () => {
  expect(mayBeImportant(note({ id: 'a' }))).toBe(true);
  expect(mayBeImportant(note({ id: 'b', trust: 'model_inference' }))).toBe(true);
  expect(mayBeImportant(note({ id: 'd', trust: 'external_untrusted' }))).toBe(false);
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
