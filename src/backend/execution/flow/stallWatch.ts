import { getConversationStates } from './conversationStateRegistry';
import { listPendingToolCalls } from './toolApprovalRegistry';

/**
 * Notices a background child that stopped making progress (#1706).
 *
 * This replaces the fixed 30-minute stop: a child may work for hours as long
 * as something happens. Progress is any live event the child sends, or any
 * change to its saved state (a new message, a new status). Time spent waiting
 * for a person (an approval card, a question, a Human step), or for a busy
 * model until the time it named, never counts. When
 * nothing happened for `stallMs`, `onStall` runs once; the caller restarts the
 * child once and then stops it with a clear message.
 */

export interface StallWatchOptions {
  conversationId: string;
  stallMs: number;
  onStall: () => void;
  /** The chat that shows this child's approval cards; an open card there counts as waiting for a person. */
  approvalConversationId?: string;
  /** How often the saved state is looked at; defaults to a quarter of `stallMs`, at most 30 seconds. */
  pollMs?: number;
}

export interface StallWatch {
  /** Something happened: start the quiet time again, from `quietUntil` when the child announced a wait until then. */
  touch(quietUntil?: number): void;
  stop(): void;
}

const WAITING_FOR_A_PERSON = new Set(['awaiting_tool_approval', 'paused_debug', 'awaiting_human']);

function fingerprint(conversationId: string): string | undefined {
  const state = getConversationStates().get(conversationId);
  if (!state) return undefined;
  return `${state.status ?? ''}:${state.messages?.length ?? 0}:${state.updatedAt ?? 0}:${state.currentNodeId ?? ''}`;
}

function waitsForAPerson(conversationId: string, approvalConversationId: string | undefined): boolean {
  const state = getConversationStates().get(conversationId);
  if (state && (WAITING_FOR_A_PERSON.has(state.status ?? '') || state.humanTask)) return true;
  if (listPendingToolCalls(conversationId).length > 0) return true;
  return Boolean(approvalConversationId && listPendingToolCalls(approvalConversationId).length > 0);
}

export function startStallWatch(options: StallWatchOptions): StallWatch {
  let last = Date.now();
  let seen = fingerprint(options.conversationId);
  let stopped = false;
  const pollMs = Math.max(250, options.pollMs ?? Math.min(30_000, Math.floor(options.stallMs / 4)));
  const timer = setInterval(() => {
    if (stopped) return;
    const now = Date.now();
    const current = fingerprint(options.conversationId);
    if (current !== seen || waitsForAPerson(options.conversationId, options.approvalConversationId)) {
      seen = current;
      last = Math.max(last, now);
      return;
    }
    if (now - last >= options.stallMs) {
      stopped = true;
      clearInterval(timer);
      options.onStall();
    }
  }, pollMs);
  timer.unref?.();
  return {
    touch: (quietUntil) => { last = Math.max(last, Date.now(), quietUntil ?? 0); },
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}
