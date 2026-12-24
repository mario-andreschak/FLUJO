import type { FlujoChatMessage } from '@/shared/types/chat';
import type { RawExecutionEvent } from '@/shared/types/execution/events';
import type { StorageKey } from '@/shared/types/storage';
import { checkpointsAfterEdit } from './context/checkpoint';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { appendRawForState, recoverConversationTranscript, savedMessageId } from './conversationLog';
import { loadConversationState } from './loadConversationState';
import { persistConversationState } from './persistConversationState';
import { chatThatTakesChanges } from './restingChat';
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
  const shown = (await recoverConversationTranscript(state)).messages.filter(({ id }) => messageIds.has(id));
  const origins = new Map(shown.map((message) => [message.id, message.executionOrigin]));
  const events: RawExecutionEvent[] = [];
  const marked = new Set<string>();
  state.messages.forEach((message, index) => {
    const id = savedMessageId(message, index);
    if (!messageIds.has(id)) return;
    Object.assign(message, { id, disabled: disabled || undefined });
    state.contextCheckpoints = checkpointsAfterEdit(state.contextCheckpoints, state.messages, id);
    const messageOrigin = origins.get(id);
    events.push({ type: 'message', message, ...(messageOrigin ? { messageOrigin } : {}) });
    marked.add(id);
  });
  for (const { executionOrigin: messageOrigin, changedFiles: _changedFiles, ...message } of shown) {
    if (marked.has(message.id)) continue;
    const depth = message.depth ?? 0;
    events.push({
      type: 'message',
      message: { ...message, disabled: disabled || undefined } as FlujoChatMessage,
      ...(depth > 0 ? { depth } : {}),
      ...(messageOrigin ? { messageOrigin } : {}),
    });
    // The page still shows it, but it left the AI's memory before, and marking it does not bring it back there.
    if (depth === 0) events.push({ type: 'message:removed', messageId: message.id });
    marked.add(message.id);
  }
  await appendRawForState(state, events);
  await persistConversationState(`conversations/${state.conversationId}` as StorageKey, state);
  return [...messageIds].filter((id) => !marked.has(id));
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
