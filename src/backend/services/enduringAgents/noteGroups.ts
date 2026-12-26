import type { MemoryItem, PersonaNoteGroup } from '@/shared/types/enduringAgent';

/** What says where a note stands; the index of the notes knows it of each. */
export type NoteFacts = Pick<MemoryItem, 'id' | 'updatedAt' | 'backfillMergedInto'> & { status?: string; confidence?: number };

const newestFirst = (left: NoteFacts, right: NoteFacts) => right.updatedAt - left.updatedAt || left.id.localeCompare(right.id);

export function noteGroups<Note extends NoteFacts>(notes: readonly Note[], importantIds: readonly string[] = []): Record<PersonaNoteGroup, Note[]> {
  const important = new Set(importantIds);
  const groups: Record<PersonaNoteGroup, Note[]> = { look: [], important: [], remembered: [], forgotten: [] };
  for (const note of notes) {
    if (note.status === 'candidate') groups.look.push(note);
    else if (note.status === 'active') groups[important.has(note.id) ? 'important' : 'remembered'].push(note);
    else if (note.status === 'forgotten' && !note.backfillMergedInto) groups.forgotten.push(note);
  }
  groups.look.sort((left, right) => (right.confidence ?? 0) - (left.confidence ?? 0) || newestFirst(left, right));
  groups.important.sort(newestFirst);
  groups.remembered.sort(newestFirst);
  groups.forgotten.sort(newestFirst);
  return groups;
}

const isInUse = ({ status }: MemoryItem) => status === 'candidate' || status === 'active';

export function contradictions(note: MemoryItem, notes: ReadonlyMap<string, MemoryItem>): MemoryItem[] {
  if (!isInUse(note)) return [];
  return (note.conflictsWith ?? []).flatMap((id) => {
    const other = notes.get(id);
    return other && other.id !== note.id && isInUse(other) ? [other] : [];
  });
}

/** What the note said before, each text once and the latest first. */
export function earlierTexts(note: MemoryItem, notes: ReadonlyMap<string, MemoryItem>): MemoryItem[] {
  const found = new Set<string>();
  const said = new Set([note.content.trim()]);
  const texts: MemoryItem[] = [];
  const pending = [...(note.supersedes ?? [])];
  for (let id = pending.shift(); id !== undefined; id = pending.shift()) {
    const earlier = notes.get(id);
    if (!earlier || found.has(id)) continue;
    found.add(id);
    pending.push(...(earlier.supersedes ?? []));
    const text = earlier.content.trim();
    if (!said.has(text)) texts.push(earlier);
    said.add(text);
  }
  return texts;
}
