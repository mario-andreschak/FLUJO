import {
  PERSONA_NOTE_GROUPS, type MemoryItem, type PersonaNoteGroup, type PersonaNotes,
} from '@/shared/types/enduringAgent';
import { wordSearch } from '@/utils/shared/wordSearch';

import { getMemoryIndex } from './indexing';
import { currentVersion } from './memoryKernel';
import { contradictions, earlierTexts, noteGroups, type NoteFacts } from './noteGroups';
import { getPersona, listMemoryItems } from './store';

/** How many notes wait for a look, and the ones learned last. */
export async function readLatestNotes(personaId: string, count: number): Promise<{ toLookAt: number; latest: MemoryItem[] }> {
  const { entries } = await getMemoryIndex(personaId);
  return {
    toLookAt: entries.filter(({ status }) => status === 'candidate').length,
    latest: await listMemoryItems(personaId, { statuses: ['active', 'candidate'], limit: count }),
  };
}

/** The notes of one Persona that were needed so far, each read once. */
function noteReader(personaId: string) {
  const known = new Map<string, MemoryItem>();
  const learn = (notes: readonly MemoryItem[]) => notes.forEach((note) => known.set(note.id, note));
  return {
    known,
    all: async () => {
      learn(await listMemoryItems(personaId));
      return [...known.values()];
    },
    some: async (ids: readonly string[]) => {
      const missing = ids.filter((id) => !known.has(id));
      if (missing.length > 0) learn(await listMemoryItems(personaId, { ids: missing }));
      return ids.flatMap((id) => known.get(id) ?? []);
    },
  };
}

type NoteReader = ReturnType<typeof noteReader>;

/** The note as it is today, with what it said before. Only a note that may have been replaced needs all the others. */
async function openNote({ id, status }: NoteFacts, reader: NoteReader): Promise<PersonaNotes['opened']> {
  const isToday = status === 'active' || status === 'candidate';
  const [note] = isToday ? await reader.some([id]) : [currentVersion(id, await reader.all())];
  if (!note) return undefined;
  const seen = new Set<string>();
  for (let before = note.supersedes ?? []; before.length > 0;) {
    before.forEach((earlier) => seen.add(earlier));
    before = (await reader.some(before)).flatMap(({ supersedes }) => supersedes ?? []).filter((earlier) => !seen.has(earlier));
  }
  return { note, earlier: earlierTexts(note, reader.known) };
}

/** The notes of a Persona in their groups, `show` of each. Without a search only these are opened: the index says which they are. */
export async function readPersonaNotes(
  personaId: string,
  { query = '', show, open }: { query?: string; show: Record<PersonaNoteGroup, number>; open?: string },
): Promise<PersonaNotes | null> {
  const persona = await getPersona(personaId);
  if (!persona) return null;
  const { entries } = await getMemoryIndex(personaId);
  const reader = noteReader(personaId);
  const every = noteGroups<NoteFacts>(entries, persona.coreMemoryItemIds);
  const matches = wordSearch(query);
  const found = query.trim()
    ? noteGroups<NoteFacts>((await reader.all()).filter(({ content }) => matches(content)), persona.coreMemoryItemIds)
    : every;

  const shownNotes = await reader.some(PERSONA_NOTE_GROUPS.flatMap((group) => found[group].slice(0, show[group]).map(({ id }) => id)));
  await reader.some(shownNotes.flatMap(({ conflictsWith }) => conflictsWith ?? []));
  const groupOf = (group: PersonaNoteGroup) => [group, {
    count: found[group].length,
    notes: found[group].slice(0, show[group]).flatMap(({ id }) => {
      const note = reader.known.get(id);
      return note ? [{ note, contradicts: contradictions(note, reader.known) }] : [];
    }),
  }] as const;

  const wanted = entries.find(({ id }) => id === open);
  return {
    total: PERSONA_NOTE_GROUPS.reduce((sum, group) => sum + every[group].length, 0),
    groups: Object.fromEntries(PERSONA_NOTE_GROUPS.map(groupOf)) as PersonaNotes['groups'],
    ...(wanted ? { opened: await openNote(wanted, reader) } : {}),
  };
}
