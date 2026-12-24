import { hasRegisteredRun } from './cancellationCoordinator';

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
