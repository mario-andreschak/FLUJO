import mapValues from 'lodash/mapValues';

import {
  PERSONA_NOTE_GROUPS, type MemoryItem, type PersonaNoteGroup, type PersonaNotes,
} from '@/shared/types/enduringAgent';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { chatsOfNote } from '@/shared/utils/chatsOfNote';
import { wordSearch } from '@/utils/shared/wordSearch';

import { getMemoryIndex } from './indexing';
import { currentVersion } from './memoryKernel';
import { contradictions, countKept, earlierTexts, noteGroups, type NoteFacts } from './noteGroups';
import { getPersona, listMemoryItems } from './store';

/** How many notes wait for a look, without those that cannot be read. */
const countToLookAt = async (personaId: string) => (await listMemoryItems(personaId, { statuses: ['candidate'] })).length;

/** How many notes wait for a look, and the ones learned last. */
export async function readLatestNotes(personaId: string, count: number): Promise<{ toLookAt: number; latest: MemoryItem[] }> {
  const [toLookAt, latest] = await Promise.all([
    countToLookAt(personaId), listMemoryItems(personaId, { statuses: ['active', 'candidate'], limit: count }),
  ]);
  return { toLookAt, latest };
}

/** How many notes a Persona has in mind, and how many of them wait for a look. */
export async function countNotes(personaId: string): Promise<{ notes: number; notesToLookAt: number }> {
  const [{ entries }, notesToLookAt] = await Promise.all([getMemoryIndex(personaId), countToLookAt(personaId)]);
  return { notes: countKept(entries), notesToLookAt };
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
  const chats = await openConversationIndex();
  return { note, chat: chatsOfNote(note).find((id) => chats.get(id)), earlier: earlierTexts(note, reader.known) };
}

type Groups = ReturnType<typeof noteGroups<NoteFacts>>;

const sizeOf = (groups: Groups) => PERSONA_NOTE_GROUPS.reduce((sum, group) => sum + groups[group].length, 0);

/** Opens `show` of each group. A note that cannot be read is left out, also of the count, and the next one takes its place. */
async function openShown(groups: Groups, show: Record<PersonaNoteGroup, number>, reader: NoteReader): Promise<Groups> {
  const asked = PERSONA_NOTE_GROUPS.flatMap((group) => groups[group].slice(0, show[group]).map(({ id }) => id));
  const read = await reader.some(asked);
  if (read.length === asked.length) {
    await reader.some(read.flatMap(({ conflictsWith }) => conflictsWith ?? []));
    return groups;
  }
  const damaged = new Set(asked.filter((id) => !reader.known.has(id)));
  return openShown(mapValues(groups, (notes) => notes.filter(({ id }) => !damaged.has(id))), show, reader);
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
  const grouped = (notes: readonly NoteFacts[]) => noteGroups(notes, persona.coreMemoryItemIds);
  const all = query.trim() ? await reader.all() : undefined;
  const matches = wordSearch(query);
  const found = await openShown(grouped(all?.filter(({ content }) => matches(content)) ?? entries), show, reader);
  const groupOf = (group: PersonaNoteGroup) => [group, {
    count: found[group].length,
    notes: found[group].slice(0, show[group]).flatMap(({ id }) => {
      const note = reader.known.get(id);
      return note ? [{ note, contradicts: contradictions(note, reader.known) }] : [];
    }),
  }] as const;

  const wanted = entries.find(({ id }) => id === open);
  return {
    total: sizeOf(all ? grouped(all) : found),
    groups: Object.fromEntries(PERSONA_NOTE_GROUPS.map(groupOf)) as PersonaNotes['groups'],
    ...(wanted ? { opened: await openNote(wanted, reader) } : {}),
  };
}
