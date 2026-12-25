import type { TranslationKey } from '@/frontend/i18n/messages';
import { dayInputValue } from '@/frontend/utils/dayInput';
import { wordSearch } from '@/frontend/utils/wordSearch';
import type { MemoryItem } from '@/shared/types/enduringAgent';

const DAY_MS = 86_400_000;

export interface NoteGroups {
  /** Written by the agent itself and not confirmed yet; the surest first. */
  look: MemoryItem[];
  important: MemoryItem[];
  remembered: MemoryItem[];
  forgotten: MemoryItem[];
}

const newestFirst = (left: MemoryItem, right: MemoryItem) => right.updatedAt - left.updatedAt;

export function noteGroups(notes: readonly MemoryItem[], importantIds: readonly string[] = []): NoteGroups {
  const important = new Set(importantIds);
  const groups: NoteGroups = { look: [], important: [], remembered: [], forgotten: [] };
  for (const note of notes) {
    if (note.status === 'candidate') groups.look.push(note);
    else if (note.status === 'active') groups[important.has(note.id) ? 'important' : 'remembered'].push(note);
    else if (note.status === 'forgotten' && !note.backfillMergedInto) groups.forgotten.push(note);
  }
  groups.look.sort((left, right) => right.confidence - left.confidence || newestFirst(left, right));
  groups.important.sort(newestFirst);
  groups.remembered.sort(newestFirst);
  groups.forgotten.sort(newestFirst);
  return groups;
}

export function searchNotes(notes: readonly MemoryItem[], query: string): MemoryItem[] {
  const matches = wordSearch(query);
  return notes.filter(({ content }) => matches(content));
}

const isInUse = ({ status }: MemoryItem) => status === 'candidate' || status === 'active';

export function contradictions(note: MemoryItem, notes: ReadonlyMap<string, MemoryItem>): MemoryItem[] {
  if (!isInUse(note)) return [];
  return (note.conflictsWith ?? []).flatMap((id) => {
    const other = notes.get(id);
    return other && other.id !== note.id && isInUse(other) ? [other] : [];
  });
}

export function earlierVersions(note: MemoryItem, notes: ReadonlyMap<string, MemoryItem>): MemoryItem[] {
  const found = new Map<string, MemoryItem>();
  const pending = [...(note.supersedes ?? [])];
  for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
    const earlier = notes.get(id);
    if (!earlier || found.has(id)) continue;
    found.set(id, earlier);
    pending.push(...(earlier.supersedes ?? []));
  }
  return [...found.values()];
}

/** What the note said before, each text once and the latest first. */
export function earlierTexts(note: MemoryItem, notes: ReadonlyMap<string, MemoryItem>): MemoryItem[] {
  const said = new Set([note.content.trim()]);
  return earlierVersions(note, notes).filter(({ content }) => {
    const text = content.trim();
    const isNew = !said.has(text);
    said.add(text);
    return isNew;
  });
}

/** The note itself, or the one that took its place in the meantime. */
export function newestVersion(noteId: string, notes: readonly MemoryItem[]): MemoryItem | undefined {
  const byId = new Map(notes.map((note) => [note.id, note]));
  return notes.find((note) => note.status !== 'superseded' && earlierVersions(note, byId).some(({ id }) => id === noteId))
    ?? byId.get(noteId);
}

/** A person's own words are theirs, and so is what they confirmed. What an agent made of them is not. */
export function noteSource({ trust, reviewedAt }: Pick<MemoryItem, 'trust' | 'reviewedAt'>): TranslationKey {
  if (trust === 'explicit_user' || (trust === 'model_inference' && reviewedAt !== undefined)) return 'agentPage.memory.fromYou';
  if (trust === 'verified_tool') return 'agentPage.memory.fromApp';
  return trust === 'model_inference' ? 'agentPage.memory.fromAgent' : 'agentPage.memory.fromOutside';
}

const CHAT = 'flujo://conversation/';

/** The chats a note comes from, the latest first. */
export function chatsOf({ sourceRefs }: Pick<MemoryItem, 'sourceRefs'>): string[] {
  const latestFirst = sourceRefs.toSorted((left, right) => (right.observedAt ?? 0) - (left.observedAt ?? 0));
  return [...new Set(latestFirst.flatMap(({ uri }) => (uri?.startsWith(CHAT) ? [uri.slice(CHAT.length)] : [])))];
}

/** Whole days until nobody has confirmed the note in time; 0 on the last day, undefined when it does not run out. */
export function daysLeft({ status, expiresAt }: MemoryItem, now: number): number | undefined {
  if (status !== 'candidate' || expiresAt === undefined) return undefined;
  return Math.max(0, Math.floor((expiresAt - now) / DAY_MS));
}

export const mayBeImportant = ({ status, trust }: MemoryItem) => (
  status === 'active' && (trust === 'explicit_user' || trust === 'verified_tool')
);

/** The start or the end of a chosen day; the exact time stays when the day was not changed. */
export function dayTime(value: string, edge: 'start' | 'end', before?: number): number | undefined {
  if (!value) return undefined;
  if (before !== undefined && value === dayInputValue(before)) return before;
  return new Date(`${value}T${edge === 'start' ? '00:00:00.000' : '23:59:59.999'}`).getTime();
}
