import { hasRegisteredRun } from './cancellationCoordinator';
import { getConversationStates } from './conversationStateRegistry';
import type { SharedState } from './types';

const host = globalThis as typeof globalThis & { __flujoWorkingChildren?: Map<string, string> };

/** Background children waiting for a place or at work, by their own conversation, with the conversation that started them. */
export const workingChildren: Map<string, string> = host.__flujoWorkingChildren ??= new Map();

/**
 * This FLUJO works on the chat, or will once its turn comes. The news of a
 * sub-agent goes to the chat that started it, so its own channel stays silent
 * until its AI begins to answer: silence alone never means interrupted.
 */
export function hasRunHere(conversationId: string): boolean {
  return hasRegisteredRun(conversationId) || workingChildren.has(conversationId);
}

/** The state of the answer that is written now. A crash leaves one that looks the same, but no run works with it. */
export function answerInProgress(conversationId: string): SharedState | undefined {
  const chat = getConversationStates().get(conversationId);
  return chat?.status === 'running' && hasRegisteredRun(conversationId) && (!chat.personaAttribution || chat.executionAuthority)
    ? chat : undefined;
}
