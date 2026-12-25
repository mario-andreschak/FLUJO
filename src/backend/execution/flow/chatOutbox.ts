import type { FlujoChatMessage } from '@/shared/types/chat';
import type { OutboxEntry } from '@/shared/types/chatPage';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { readChatNews, type FollowedEvent } from './chatNews';
import { ChatWorksElsewhereError } from './chatRequestError';
import { inOutboxLane, readOutbox, saveOutbox, type SavedOutbox, type WaitingMessage } from './chatOutboxStore';
import { flushConversationLog, warmConversationSequence } from './conversationLog';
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
  /** Another FLUJO that still runs delivers what waits in this chat. */
  isElsewhere?: true;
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

/** Call it in the lane of the outbox. A message that reached the talk before a crash does not wait any more, unless its run never began. */
export async function openOutbox(chat: string): Promise<Outbox> {
  const known = outboxOf(chat);
  if (known) return known;
  const saved = await readOutbox(chat);
  if (!saved) return { messages: [], takenBack: [], given: new Map(), isElsewhere: true };
  const state = saved.messages.length ? await loadConversationState(chat, { throwOnReadError: true }) : undefined;
  const messages = saved.messages.filter(({ clientId }) =>
    !state || !shownMessage(state, clientId) || chatHistory(state).notStarted?.has(clientId));
  await warmConversationSequence(chat);
  const outbox: Outbox = { ...saved, messages, given: new Map() };
  outboxes.set(keyOf(chat), outbox);
  return outbox;
}

export function forgetOutbox(chat: string): void {
  outboxes.delete(keyOf(chat));
}

export function entryOf({ clientId, text, files, when, state, acceptedAt }: WaitingMessage): OutboxEntry {
  return { clientId, text, ...(files ? { files } : {}), when, state, acceptedAt };
}

/** What the person wrote and still waits. What an agent wrote is news in the talk, once it stands there. */
export function outboxEntries(chat: string): OutboxEntry[] {
  return outboxOf(chat)?.messages.filter(({ from }) => !from).map(entryOf) ?? [];
}

function tell(chat: string): void {
  executionEventBus.change(chat, { type: 'outbox', entries: outboxEntries(chat) });
}

const save = (chat: string, outbox: Outbox): Promise<void> =>
  saveOutbox(chat, outbox.starting ? { ...outbox, messages: [outbox.starting, ...outbox.messages] } : outbox);

export interface OutboxChange {
  messages?: (now: WaitingMessage[]) => WaitingMessage[];
  takenBack?: readonly string[];
}

/** Saves the change and tells it. When it cannot be saved, everything stays as it was. Call it in the lane. */
export async function changeOutbox(chat: string, outbox: Outbox, { messages = now => now, takenBack = [] }: OutboxChange): Promise<void> {
  if (outbox.isElsewhere) throw new ChatWorksElsewhereError();
  const taken = [...outbox.takenBack, ...takenBack];
  await save(chat, { ...outbox, messages: messages(outbox.messages), takenBack: taken });
  outbox.messages = messages(outbox.messages);
  outbox.takenBack = taken;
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
  if (known?.messages.length) known.held = true;
  try {
    await inOutboxLane(chat, async () => {
      if (!known && !(await readOutbox(chat))?.messages.length) return;
      const outbox = await openOutbox(chat);
      if (!outbox.messages.length) return;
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

/** Says that the agent did not take the message, unless it does not wait any more or was changed meanwhile. */
export function failMessage(chat: string, message: WaitingMessage): Promise<void> {
  return inOutboxLane(chat, async () => {
    const outbox = await openOutbox(chat);
    if (!outbox.messages.includes(message)) return;
    outbox.given.delete(message.clientId);
    outbox.messages = outbox.messages.map(other => other === message ? { ...message, state: 'failed' } : other);
    tell(chat);
    await save(chat, outbox).catch(error => log.warn(`Could not save that a message of chat ${chat} failed.`, error));
  });
}

async function saveDelivery(chat: string, outbox: Outbox): Promise<void> {
  if (outboxOf(chat) !== outbox) return;
  try {
    await flushConversationLog(chat);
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
