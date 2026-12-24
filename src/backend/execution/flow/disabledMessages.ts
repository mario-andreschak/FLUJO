import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { checkpointsAfterEdit } from './context/checkpoint';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { appendRawForState, withLoggedMessages } from './conversationLog';
import { loadConversationState } from './loadConversationState';
import { persistConversationState } from './persistConversationState';
import { chatThatTakesChanges } from './restingChat';
import { eventsOfShownMessages, shownMessages } from './shownMessages';
import type { SharedState } from './types';

/**
 * The messages the AI gets: none the person disabled. A tool call and its results go together, because an AI does not
 * take one without the other.
 */
export function withoutDisabledMessages(messages: FlujoChatMessage[]): FlujoChatMessage[] {
  if (!messages.some((message) => message.disabled)) return messages;
  const callsOf = (message: FlujoChatMessage) => (message.role === 'assistant' ? message.tool_calls ?? [] : []).map(({ id }) => id);
  const disabledResults = new Set(messages.flatMap((message) => (message.disabled && message.role === 'tool' ? [message.tool_call_id] : [])));
  const gone = new Set(messages.filter((message) => message.disabled || callsOf(message).some((id) => disabledResults.has(id))));
  const goneCalls = new Set([...gone].flatMap(callsOf));
  return messages.filter((message) => !gone.has(message) && !(message.role === 'tool' && goneCalls.has(message.tool_call_id)));
}

async function markMessages(state: SharedState, messageIds: ReadonlySet<string>, disabled: boolean): Promise<string[]> {
  const mark = (message: FlujoChatMessage): FlujoChatMessage => ({ ...message, disabled: disabled || undefined });
  const marked = shownMessages(await withLoggedMessages(state)).filter(({ id }) => messageIds.has(id)).map(mark);
  state.messages.forEach((message, index) => {
    if (!messageIds.has(message.id)) return;
    state.messages[index] = mark(message);
    state.contextCheckpoints = checkpointsAfterEdit(state.contextCheckpoints, state.messages, message.id);
  });
  await appendRawForState(state, eventsOfShownMessages(marked));
  await persistConversationState(`conversations/${state.conversationId}` as StorageKey, state);
  const known = new Set(marked.map(({ id }) => id));
  return [...messageIds].filter((id) => !known.has(id));
}

/** Saves in the chat which of its messages are disabled. Answers the ids the chat does not have, or null without the chat. */
export async function setMessagesDisabled(
  conversationId: string,
  messageIds: readonly string[],
  disabled: boolean,
): Promise<string[] | null> {
  const wanted = new Set(messageIds);
  const running = await chatThatTakesChanges(conversationId);
  if (typeof running === 'object') return markMessages(running, wanted, disabled);
  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    return state ? markMessages(state, wanted, disabled) : null;
  });
}
