import type { FlujoChatMessage } from '@/shared/types/chat';
import type { OutboxEntry } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { readChatNews, type FollowedEvent } from './chatNews';
import { changeSavedOutbox, inOutboxLane, readOutbox, type SavedOutbox, type WaitingMessage } from './chatOutboxStore';
import { everyLineSaved, warmConversationSequence } from './conversationLog';
import { executionEventBus } from './engine/ExecutionEventBus';
import { loadConversationState } from './loadConversationState';
import { chatHistory, shownMessage } from './shownMessages';
import { markSteeringDelivered } from './steeringInbox';

const log = createLogger('backend/execution/flow/chatOutbox');

export interface Outbox extends SavedOutbox {
  /**
   * Messages that are with the agent already: in the inbox of its run, or the start of one. They stay here until they
   * stand in the talk, so none is lost when the run ends before it took them.
   */
  given: Map<string, 'inbox' | 'run'>;
  /** Another FLUJO that still runs delivers what waits in this chat, and what is added to it. */
  isElsewhere?: true;
  /** The messages the file held when it was read or saved last. Any other one in it was added by another FLUJO. */
  inFile: ReadonlySet<string>;
  /** It stands in the talk, and the run it started is not saved yet. After a crash it starts one again. */
  starting?: WaitingMessage;
}

declare global {
  var __flujoChatOutboxes: Map<string, Outbox> | undefined;
}

const outboxes = globalThis.__flujoChatOutboxes ??= new Map();
const keyOf = (chat: string) => workspaceCacheKey('chat-outbox', chat);

/** What is known of a chat's waiting messages without reading. */
export function outboxOf(chat: string): Outbox | undefined {
  return outboxes.get(keyOf(chat));
}

const idsOf = (messages: WaitingMessage[]) => new Set(messages.map(({ clientId }) => clientId));
const addedTo = ({ inFile }: Outbox, { messages }: SavedOutbox) => messages.filter(({ clientId }) => !inFile.has(clientId));
const allOf = (...lists: ReadonlyArray<readonly string[]>): string[] => [...new Set(lists.flat())];

/**
 * Call it in the lane of the outbox. A message that reached the talk before a crash does not wait any more, unless its run
 * never began. What another FLUJO did to the file meanwhile counts.
 */
export async function openOutbox(chat: string): Promise<Outbox> {
  const { whose, ...saved } = await readOutbox(chat);
  const known = outboxOf(chat);
  if (known && (whose === 'ours' || !(known.messages.length || saved.messages.length))) {
    const added = addedTo(known, saved);
    known.messages = [...known.messages, ...added];
    known.takenBack = allOf(known.takenBack, saved.takenBack);
    known.inFile = idsOf(saved.messages);
    if (added.length) tell(chat);
    return known;
  }
  const state = saved.messages.length ? await loadConversationState(chat, { throwOnReadError: true }) : undefined;
  const messages = saved.messages.filter(({ clientId }) =>
    !state || !shownMessage(state, clientId) || chatHistory(state).notStarted?.has(clientId));
  await warmConversationSequence(chat);
  const outbox: Outbox = {
    ...saved, messages, inFile: idsOf(saved.messages), given: new Map(), ...(whose === 'elsewhere' ? { isElsewhere: true } : {}),
  };
  outboxes.set(keyOf(chat), outbox);
  return outbox;
}

export function forgetOutbox(chat: string): void {
  outboxes.delete(keyOf(chat));
}

export function entryOf({ clientId, text, files, skills, when, state, why, acceptedAt, to, writtenBy }: WaitingMessage): OutboxEntry {
  return { clientId, text, ...(files ? { files } : {}), ...(skills?.length ? { skills } : {}), when, state, ...(why ? { why } : {}), acceptedAt, ...(to ? { to } : {}),
    ...(writtenBy ? { writtenBy } : {}),
  };
}

/** What the person wrote and still waits. What an agent wrote is news in the talk, once it stands there. */
export function outboxEntries(chat: string): OutboxEntry[] {
  return outboxOf(chat)?.messages.filter(({ from }) => !from).map(entryOf) ?? [];
}

function tell(chat: string): void {
  executionEventBus.change(chat, { type: 'outbox', entries: outboxEntries(chat) });
}

export interface OutboxChange {
  messages?: (now: WaitingMessage[]) => WaitingMessage[];
  takenBack?: readonly string[];
}

/** Saves the change with everything another FLUJO did to the file, and only then makes it here. */
async function save(chat: string, outbox: Outbox, { messages: change = now => now, takenBack = [] }: OutboxChange = {}): Promise<void> {
  let messagesNow = () => outbox.messages;
  let taken = outbox.takenBack;
  let inFile = outbox.inFile;
  await changeSavedOutbox(chat, ({ whose, ...file }) => {
    const added = addedTo(outbox, file);
    const isTheirs = whose === 'elsewhere' || outbox.isElsewhere;
    messagesNow = isTheirs ? () => change(file.messages) : () => change([...outbox.messages, ...added]);
    const messages = outbox.starting ? [outbox.starting, ...messagesNow()] : messagesNow();
    taken = allOf(outbox.takenBack, file.takenBack, takenBack);
    inFile = idsOf(messages);
    return { messages, takenBack: taken, held: isTheirs ? file.held : outbox.held };
  });
  Object.assign(outbox, { messages: messagesNow(), takenBack: taken, inFile });
}

/** Saves the change and tells it. When it cannot be saved, everything stays as it was. Call it in the lane. */
export async function changeOutbox(chat: string, outbox: Outbox, change: OutboxChange): Promise<void> {
  await save(chat, outbox, change);
  if (!outbox.messages.length) outbox.held = undefined;
  tell(chat);
}

/** The person took these messages out of the talk. When one is sent again late, it does not come back. */
export function rememberTakenOut(chat: string, removed: readonly FlujoChatMessage[]): Promise<void> {
  const takenBack = removed.flatMap(({ role, id }) => role === 'user' ? [id] : []);
  return inOutboxLane(chat, async () => changeOutbox(chat, await openOutbox(chat), { takenBack }));
}

/**
 * After Stop everything that waits stays until the person says something. That holds from the call on, also while another
 * change of the chat is under way. Nothing that goes wrong with the file keeps Stop from working.
 */
export async function holdMessages(chat: string): Promise<void> {
  const known = outboxOf(chat);
  if (known?.messages.length && !known.isElsewhere) known.held = true;
  try {
    await inOutboxLane(chat, async () => {
      if (!known && !(await readOutbox(chat)).messages.length) return;
      const outbox = await openOutbox(chat);
      if (!outbox.messages.length || outbox.isElsewhere) return;
      outbox.given.clear();
      outbox.held = true;
      outbox.messages = outbox.messages.map(message => ({ ...message, when: 'after' }));
      tell(chat);
      await save(chat, outbox);
    });
  } catch (error) {
    log.warn(`Could not save that the messages of chat ${chat} wait.`, error);
  }
}

export async function letMessagesGo(chat: string): Promise<void> {
  const known = outboxOf(chat);
  const wasHeld = known?.held === true;
  if (known && !known.isElsewhere) known.held = undefined;
  try {
    await inOutboxLane(chat, async () => {
      if (!wasHeld && !(await readOutbox(chat)).held) return;
      const outbox = await openOutbox(chat);
      if (outbox.isElsewhere) return;
      outbox.held = undefined;
      await save(chat, outbox);
    });
  } catch (error) {
    log.warn(`Could not save that the messages of chat ${chat} may go on.`, error);
  }
}

/** Says that the agent did not take the message, unless it does not wait any more or was changed meanwhile. */
export function failMessage(chat: string, message: WaitingMessage, why?: unknown): Promise<void> {
  return inOutboxLane(chat, async () => {
    const outbox = await openOutbox(chat);
    if (!outbox.messages.includes(message)) return;
    outbox.given.delete(message.clientId);
    outbox.messages = outbox.messages.map(other => other === message ? { ...message, state: 'failed', why: why instanceof Error ? why.message : undefined } : other);
    tell(chat);
    await save(chat, outbox).catch(error => log.warn(`Could not save that a message of chat ${chat} failed.`, error));
  });
}

async function saveDelivery(chat: string, outbox: Outbox): Promise<void> {
  if (outboxOf(chat) !== outbox) return;
  try {
    await everyLineSaved(chat);
    await save(chat, outbox);
  } catch (error) {
    log.warn(`Could not save that a message of chat ${chat} was delivered. What its file holds counts again.`, error);
    forgetOutbox(chat);
    await openOutbox(chat);
    tell(chat);
  }
}

const leaveFile = (chat: string, outbox: Outbox): void => {
  void inOutboxLane(chat, () => saveDelivery(chat, outbox))
    .catch(error => log.warn(`The waiting messages of chat ${chat} are read again when it is opened.`, error));
};

/** The message stands in the talk now. It leaves the file only when that is safe: its line in the log, and the run it started. */
function leaveWhenInTalk(chat: string, { id, role }: FlujoChatMessage): void {
  const outbox = outboxOf(chat);
  const waiting = outbox?.messages.find(message => message.clientId === id);
  if (role !== 'user' || !outbox || !waiting) return;
  outbox.messages = outbox.messages.filter(message => message !== waiting);
  if (outbox.given.get(id) === 'run') outbox.starting = waiting;
  outbox.given.delete(id);
  markSteeringDelivered(chat, [id]);
  queueMicrotask(bindToCurrentWorkspace(() => {
    tell(chat);
    if (outbox.starting !== waiting) leaveFile(chat, outbox);
  }));
}

/** A run saves itself before its first step, and when it ends. */
function leaveWhenRunIsSaved(chat: string): void {
  const outbox = outboxOf(chat);
  if (!outbox?.starting) return;
  outbox.starting = undefined;
  queueMicrotask(bindToCurrentWorkspace(() => leaveFile(chat, outbox)));
}

readChatNews('outbox', (event: FollowedEvent) => {
  if ('depth' in event && event.depth) return;
  if (event.type === 'message') leaveWhenInTalk(event.conversationId, event.message);
  if (event.type === 'recovery:checkpoint' || event.type === 'run:done') leaveWhenRunIsSaved(event.conversationId);
});
