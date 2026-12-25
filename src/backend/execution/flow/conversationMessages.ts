import { messageText } from '@/utils/shared/edgeConditions';
import type { FlujoChatMessage } from '@/shared/types/chat';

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
  const idx = messages.findIndex(m => m.id === message.id);
  if (idx >= 0) {
    messages[idx] = message;
  } else {
    messages.push(message);
  }
  return messages;
}

/** A new list with every update in place of the message with its id, or at the end. */
export function upsertMessagesById(messages: readonly FlujoChatMessage[], updates: readonly FlujoChatMessage[]): FlujoChatMessage[] {
  const updated = [...messages];
  const places = new Map(messages.map((message, index) => [message.id, index]));
  for (const update of updates) {
    const place = places.get(update.id) ?? updated.length;
    places.set(update.id, place);
    updated[place] = update;
  }
  return updated;
}

/** The last words of an AI that did not call a tool with them. */
export function latestAssistantText(messages: readonly FlujoChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role !== 'assistant' || message.tool_calls?.length) continue;
    const text = messageText(message.content).trim();
    if (text) return text;
  }
  return '';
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
