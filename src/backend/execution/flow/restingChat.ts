import { isConversationExecutionLocked } from './conversationExecutionLock';
import { FlowExecutor } from './FlowExecutor';
import type { SharedState } from './types';

const LOCKED_CHAT_RECHECK_MS = 100;

/** The chat while a turn of it runs or waits for the person: what is saved then is this state. */
export function runningChat(conversationId: string): SharedState | undefined {
  const live = FlowExecutor.conversationStates.get(conversationId);
  return live && !live.isCancelled
    && (live.status === 'running' || live.status === 'awaiting_tool_approval' || live.status === 'paused_debug')
    ? live
    : undefined;
}

/**
 * Waits until a chat can take a change: with its running state, or `free` when nobody works on it. A chat that is just
 * starting its turn holds its lock before it counts as running; waiting for that lock would last until the turn ended.
 */
export async function chatThatTakesChanges(conversationId: string, giveUpAfterMs = Infinity): Promise<SharedState | 'free' | 'busy'> {
  const giveUpAt = Date.now() + giveUpAfterMs;
  for (;;) {
    const live = runningChat(conversationId);
    if (live) return live;
    if (!isConversationExecutionLocked(conversationId)) return 'free';
    if (Date.now() >= giveUpAt) return 'busy';
    await new Promise((resolve) => { setTimeout(resolve, LOCKED_CHAT_RECHECK_MS); });
  }
}
