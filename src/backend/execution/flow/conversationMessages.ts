import { randomUUID } from 'node:crypto';
import { messageText } from '@/utils/shared/edgeConditions';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { KindInChats, placesInChat, sameAtStart } from './grownChat';

/** A finished message never changes in place. Only this function freezes one, always as a whole. */
export function freezeFinishedMessage<T extends FlujoChatMessage>(message: T): T {
  if (Object.isFrozen(message)) return message;
  const pending: object[] = [message];
  const seen = new Set<object>();
  while (pending.length > 0) {
    const value = pending.pop()!;
    if (seen.has(value)) continue;
    seen.add(value);
    for (const child of Object.values(value)) {
      if (child !== null && typeof child === 'object') pending.push(child);
    }
    Object.freeze(value);
  }
  return message;
}

export function freezeFinishedMessages(messages: readonly FlujoChatMessage[]): void {
  for (const message of messages) freezeFinishedMessage(message);
}

/** The message as it is now, whatever becomes of it. */
export function keepMessage(message: FlujoChatMessage): FlujoChatMessage {
  return Object.isFrozen(message) ? message : freezeFinishedMessage(structuredClone(message));
}

export function ensureMessageId(messages: FlujoChatMessage[], index: number): FlujoChatMessage {
  const message = messages[index];
  if (message.id) return message;
  const identified = { ...message, id: crypto.randomUUID() };
  messages[index] = identified;
  return identified;
}

/** Finds what came to a chat since `atStart` and was not noted yet. */
export class NewMessages {
  private seen: readonly FlujoChatMessage[];
  private readonly atStart: readonly FlujoChatMessage[];
  /** The ids of those at the start that were changed since, and where these begin. */
  private changed: { from: number; ids: ReadonlySet<string> };
  private readonly noted = new Set<string>();

  constructor(atStart: readonly FlujoChatMessage[]) {
    this.seen = this.atStart = atStart.slice();
    this.changed = { from: atStart.length, ids: new Set() };
  }

  note(id: string): void { this.noted.add(id); }

  in(messages: FlujoChatMessage[]): FlujoChatMessage[] {
    const same = sameAtStart(messages, this.seen);
    const from = same < this.changed.from ? sameAtStart(messages, this.atStart) : this.changed.from;
    if (from < this.changed.from) this.changed = { from, ids: new Set(this.atStart.slice(from).map(({ id }) => id)) };
    for (let index = same; index < messages.length; index++) ensureMessageId(messages, index);
    const found = messages.slice(same).filter(({ id }) => !this.noted.has(id) && !this.changed.ids.has(id));
    this.seen = messages.slice(0, found.length > 0 ? messages.indexOf(found[0], same) : messages.length);
    return found;
  }

  sinceStart(messages: readonly FlujoChatMessage[]): FlujoChatMessage[] {
    const before = new Set(this.atStart.map(({ id }) => id));
    return messages.filter(({ id }) => !before.has(id));
  }
}

/**
 * Insert or replace a message in a conversation's message array, keyed by `id`.
 *
 * Used for incremental persistence of messages streamed from a self-orchestrating
 * adapter (Claude subscription): the same message is first streamed live mid-run
 * and later materialized into the conversation at end-of-run. Keying on `id`
 * makes folding it in idempotent — calling this repeatedly with the same message
 * converges instead of duplicating. Mutates `messages` in place and returns it.
 */
export function upsertMessageById(
  messages: FlujoChatMessage[],
  message: FlujoChatMessage
): FlujoChatMessage[] {
  const idx = placesInChat(messages).last(message.id);
  if (idx !== undefined) {
    messages[idx] = message;
  } else {
    messages.push(message);
  }
  return messages;
}

/** A new list with every update in place of the message with its id, or at the end. */
export function upsertMessagesById(messages: readonly FlujoChatMessage[], updates: readonly FlujoChatMessage[]): FlujoChatMessage[] {
  const updated = [...messages];
  const places = placesInChat(messages), added = new Map<string, number>();
  for (const update of updates) {
    const place = places.last(update.id) ?? added.get(update.id) ?? updated.length;
    if (place === updated.length) added.set(update.id, place);
    updated[place] = update;
  }
  return updated;
}

/** The answer whose last message is the one at `end`: a step whose helpers did several jobs writes one message per job. */
export function answerEndingAt(messages: readonly FlujoChatMessage[], end: number): FlujoChatMessage[] {
  let start = end;
  while (start > 0 && (messages[start - 1].subflowResult?.laneIndex ?? Infinity) < (messages[start].subflowResult?.laneIndex ?? 0)) start--;
  return messages.slice(start, end + 1);
}

/** The last answer that fits, as one message with the texts and files of all its jobs. */
export function latestAnswer(
  messages: readonly FlujoChatMessage[],
  fits: (message: FlujoChatMessage) => unknown = () => true,
): FlujoChatMessage | undefined {
  return answerWithTexts(answerEndingAt(messages, messages.findLastIndex(fits)));
}

function answerWithTexts(answer: readonly FlujoChatMessage[]): FlujoChatMessage | undefined {
  if (answer.length < 2) return answer[0];
  const media = answer.flatMap(message => message.media ?? []);
  return {
    ...answer[answer.length - 1],
    content: answer.map(({ content }) => messageText(content)).join('\n\n'),
    media: media.length ? media : undefined,
  } as FlujoChatMessage;
}

/** Results stand behind their call and in the order of the calls, whichever came first. */
export function addToolResult(messages: FlujoChatMessage[], result: FlujoChatMessage): void {
  const callOf = (message: FlujoChatMessage) => message.role === 'tool' ? message.tool_call_id : '';
  const callsOf = (message?: FlujoChatMessage) => message?.role === 'assistant' ? message.tool_calls?.map(({ id }) => id) ?? [] : [];
  const asked = messages.findLastIndex((message) => callsOf(message).includes(callOf(result)));
  const order = callsOf(messages[asked]);
  let at = asked < 0 ? messages.length : asked + 1;
  while (messages[at]?.role === 'tool' && order.indexOf(callOf(messages[at])) < order.indexOf(callOf(result))) at += 1;
  messages.splice(at, 0, result);
}

/** What the person says about work that goes on: every step gets it, whatever else of the chat it reads. */
export const wordsOfPerson = (content: string): FlujoChatMessage =>
  ({ id: randomUUID(), role: 'user', content, timestamp: Date.now(), injected: true });

const answersWithMedia = new KindInChats(({ role, media }) => role === 'assistant' && Boolean(media?.length));

export const latestAssistantMedia = (messages: readonly FlujoChatMessage[]) =>
  answerWithTexts(answerEndingAt(messages, answersWithMedia.of(messages).at(-1) ?? -1))?.media;

/** The last words of an AI that did not call a tool with them. */
export const latestAssistantText = (messages: readonly FlujoChatMessage[]): string =>
  messageText(latestAnswer(messages, message => message.role === 'assistant' && !message.tool_calls?.length
    && messageText(message.content).trim())?.content).trim();
