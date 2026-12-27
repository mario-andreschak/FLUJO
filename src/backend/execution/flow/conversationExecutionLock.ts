import { AsyncLocalStorage } from 'async_hooks';

import { workspaceCacheKey } from '@/utils/workspace';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

interface ConversationExecutionContext {
  heldKeys: Set<string>;
}

declare global {
  var __flujoConversationExecutionLocks: Map<string, Promise<void>> | undefined;
  var __flujoConversationExecutionContext:
    | AsyncLocalStorage<ConversationExecutionContext>
    | undefined;
}

const locks = globalThis.__flujoConversationExecutionLocks
  ?? (globalThis.__flujoConversationExecutionLocks = new Map());
const context = globalThis.__flujoConversationExecutionContext
  ?? (globalThis.__flujoConversationExecutionContext = new AsyncLocalStorage());

function lockKey(conversationId: string): string {
  return workspaceCacheKey('conversation-execution-lock', conversationId);
}

/**
 * Serialize every execution which can mutate one durable conversation.
 *
 * The async-local ownership marker makes this re-entrant: MeetingEngine can
 * hold the lease while it prepares a participant inbox, then call runFlow,
 * whose public boundary acquires the same lease without deadlocking.
 */
export async function withConversationExecutionLock<T>(
  conversationId: string,
  task: () => Promise<T>,
): Promise<T> {
  const key = lockKey(conversationId);
  const inherited = context.getStore();
  if (inherited?.heldKeys.has(key)) return task();

  const heldKeys = new Set([...(inherited?.heldKeys ?? []), key]);
  return oneAfterTheOther(locks, key, () => context.run({ heldKeys }, task));
}

/**
 * Starts work that may outlive the run it begins in. It holds none of that
 * run's conversations, so it waits its turn like anyone else.
 */
export function outsideConversationExecutionLock<T>(task: () => T): T {
  return context.run({ heldKeys: new Set() }, task);
}

export function isConversationExecutionLocked(conversationId: string): boolean {
  return locks.has(lockKey(conversationId));
}

/** Whether others than the caller are at work in the conversation here, or wait to be. */
export function isLockedByOthers(conversationId: string): boolean {
  return isConversationExecutionLocked(conversationId) && !context.getStore()?.heldKeys.has(lockKey(conversationId));
}
