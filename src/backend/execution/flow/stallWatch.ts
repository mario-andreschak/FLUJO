import { getConversationStates } from './conversationStateRegistry';
import { isWaitingForPerson } from './pendingInputs';
import { listPendingToolCalls } from './toolApprovalRegistry';

/**
 * Notices a background child that went quiet (#1706).
 *
 * A child may work for hours. Progress is any live event the child sends, or
 * any change to its saved state (a new message, a new status). Time spent
 * waiting for a person (an approval card, a question, a Human step), or for a
 * busy AI until the time it named, never counts. While nothing happened for
 * `stallMs`, `onQuiet` runs at every look; the caller decides what to do.
 * `onMoving` runs once when something happens again after that.
 */

export interface StallWatchOptions {
  conversationId: string;
  stallMs: number;
  onQuiet: (since: number) => void;
  onMoving?: () => void;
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
  if (state && (WAITING_FOR_A_PERSON.has(state.status ?? '') || state.humanTask || isWaitingForPerson(state))) return true;
  if (listPendingToolCalls(conversationId).length > 0) return true;
  return Boolean(approvalConversationId && listPendingToolCalls(approvalConversationId).length > 0);
}

export function startStallWatch(options: StallWatchOptions): StallWatch {
  let last = Date.now();
  let seen = fingerprint(options.conversationId);
  let quiet = false;
  const pollMs = Math.max(250, options.pollMs ?? Math.min(30_000, Math.floor(options.stallMs / 4)));
  const timer = setInterval(() => {
    const now = Date.now();
    const current = fingerprint(options.conversationId);
    if (current !== seen || waitsForAPerson(options.conversationId, options.approvalConversationId)) {
      seen = current;
      last = Math.max(last, now);
    }
    const wasQuiet = quiet;
    quiet = now - last >= options.stallMs;
    if (quiet) options.onQuiet(last);
    else if (wasQuiet) options.onMoving?.();
  }, pollMs);
  timer.unref?.();
  return {
    touch: (quietUntil) => { last = Math.max(last, Date.now(), quietUntil ?? 0); },
    stop: () => clearInterval(timer),
  };
}
