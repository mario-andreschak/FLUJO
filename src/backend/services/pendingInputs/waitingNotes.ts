// Notes that agents with memory made in a chat and that count only once the person keeps them.
import groupBy from 'lodash/groupBy';
import { touchConversationsInIndex } from '@/backend/execution/flow/conversationIndex';
import { ENDURING_AGENT_COLLECTIONS } from '@/backend/services/enduringAgents/collections';
import { activateMemory, forgetMemory, startReviewTime } from '@/backend/services/enduringAgents/memoryKernel';
import { getMemoryItem, getPersona, listMemoryItems } from '@/backend/services/enduringAgents/store';
import { matterOfNote, type Matter, type MatterAnswer, type MatterOptions } from '@/shared/types/chatPage';
import type { MemoryItem } from '@/shared/types/enduringAgent';
import { chatsOfNote } from '@/shared/utils/chatsOfNote';
import { createLogger } from '@/utils/logger';
import { listCollectionItemIds } from '@/utils/storage/backend';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';

const log = createLogger('backend/services/pendingInputs/waitingNotes');

/** The notes that wait in one workspace, by their id. */
interface WaitingNotes {
  notes: Map<string, MemoryItem>;
  /** The same by chat, until a note changes or the first one runs out. */
  byChat?: { chats: Map<string, MemoryItem[]>; until: number };
  /** Changed while the others were read for the first time. */
  changed?: Set<string>;
  loading?: Promise<void>;
}

const host = globalThis as typeof globalThis & { __flujoWaitingNotes?: Map<string, WaitingNotes> };
const everyWorkspace = host.__flujoWaitingNotes ??= followNotes();

const isWaiting = ({ status, reviewedAt }: MemoryItem) => status === 'candidate' && reviewedAt === undefined;
const chatOf = (note: MemoryItem | undefined) => note && chatsOfNote(note)[0];

function followNotes(): Map<string, WaitingNotes> {
  const known = new Map<string, WaitingNotes>();
  onStoredChange(({ workspace, collection, id, value }) => {
    const waiting = known.get(workspace);
    if (!waiting || collection !== ENDURING_AGENT_COLLECTIONS.memoryItems) return;
    if (id === undefined) {
      known.delete(workspace);
      return;
    }
    waiting.changed?.add(id);
    const [before, note] = [waiting.notes.get(id), value as MemoryItem | undefined];
    if (note && isWaiting(note)) waiting.notes.set(id, note);
    else waiting.notes.delete(id);
    waiting.byChat = undefined;
    const chats = [chatOf(before), chatOf(waiting.notes.get(id))].filter((chat) => chat !== undefined);
    if (chats.length > 0) runWithWorkspace(workspace, () => touchConversationsInIndex(new Set(chats)));
  });
  return known;
}

async function readAll(waiting: WaitingNotes): Promise<void> {
  waiting.changed = new Set();
  for (const personaId of await listCollectionItemIds(ENDURING_AGENT_COLLECTIONS.personas)) {
    const notes = await listMemoryItems(personaId, { statuses: ['candidate'] }).catch((error) => {
      log.warn('Could not read the notes of one agent that wait for the person', { personaId, error });
      return [];
    });
    for (const note of notes) if (isWaiting(note) && !waiting.changed.has(note.id)) waiting.notes.set(note.id, note);
  }
  waiting.changed = undefined;
  waiting.byChat = undefined;
  touchConversationsInIndex(waitingNotesByChat().keys());
}

/** From here on what waits is known without asking the disk again. Who does not wait for it hears of the chats as changes. */
export async function openWaitingNotes(): Promise<void> {
  const workspace = getCurrentWorkspace();
  let waiting = everyWorkspace.get(workspace);
  if (!waiting) {
    waiting = { notes: new Map() };
    everyWorkspace.set(workspace, waiting);
  }
  await (waiting.loading ??= readAll(waiting).catch((error) => {
    everyWorkspace.delete(workspace);
    throw error;
  }));
}

/** When it was suggested, or suggested again. That the person has it before them changes nothing about that. */
export const suggestedAt = ({ expiresAt, updatedAt, createdAt }: MemoryItem) => (expiresAt === undefined ? updatedAt : createdAt);

/** What `openWaitingNotes` knows now, by the chat it was said in, the oldest first. */
export function waitingNotesByChat(): ReadonlyMap<string, MemoryItem[]> {
  const waiting = everyWorkspace.get(getCurrentWorkspace());
  if (!waiting) return new Map();
  const now = Date.now();
  if (!waiting.byChat || waiting.byChat.until <= now) {
    const notes = [...waiting.notes.values()].filter(({ expiresAt }) => expiresAt === undefined || expiresAt > now)
      .sort((left, right) => suggestedAt(left) - suggestedAt(right));
    waiting.byChat = {
      chats: new Map(Object.entries(groupBy(notes.filter(chatOf), chatOf))),
      until: Math.min(...notes.map(({ expiresAt }) => expiresAt ?? Infinity)),
    };
  }
  return waiting.byChat.chats;
}

/** The cards of a chat about what its agent wants to remember. */
export async function noteMatters(conversationId: string, place: Pick<Matter, 'source' | 'chat' | 'title' | 'helper'>): Promise<Matter[]> {
  await openWaitingNotes();
  const notes = waitingNotesByChat().get(conversationId) ?? [];
  return Promise.all(notes.map(async (note): Promise<Matter> => {
    const [persona, replaced] = await Promise.all([
      getPersona(note.personaId), note.supersedes?.[0] ? getMemoryItem(note.personaId, note.supersedes[0]) : undefined,
    ]);
    return {
      ...place,
      id: matterOfNote(conversationId, note.id),
      kind: 'note',
      text: note.content,
      askedAt: suggestedAt(note),
      options: { agent: persona?.name ?? '', ...(replaced ? { instead: replaced.content } : {}) } satisfies MatterOptions['note'],
      actions: ['keep', 'drop'],
    };
  }));
}

/** The person decides about a note from this chat. `false`: nothing waits there any more. */
export async function decideNote(noteId: string, conversationId: string, { action }: MatterAnswer): Promise<boolean> {
  await openWaitingNotes();
  const note = everyWorkspace.get(getCurrentWorkspace())?.notes.get(noteId);
  if (!note || !chatsOfNote(note).includes(conversationId)) return false;
  await (action === 'keep' ? activateMemory : forgetMemory)(note.personaId, note.id);
  return true;
}

/** The person has these chats before them, up to this time. */
export async function noteChatsSeen(seen: ReadonlyMap<string, number>): Promise<void> {
  await openWaitingNotes();
  const byChat = waitingNotesByChat();
  const notes = [...seen].flatMap(([chat, until]) => (byChat.get(chat) ?? [])
    .filter((note) => note.expiresAt === undefined && suggestedAt(note) <= until));
  for (const [personaId, own] of Object.entries(groupBy(notes, 'personaId'))) {
    await startReviewTime(personaId, own.map(({ id }) => id));
  }
}
