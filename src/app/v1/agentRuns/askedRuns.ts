import { isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { isWaitingForCaller } from '@/backend/execution/flow/callerToolWait';
import { asksWhetherItHappened, hasAllAnswers, pausedUntil } from '@/backend/execution/flow/pendingInputs';
import { hasRunHere } from '@/backend/execution/flow/runsHere';
import { listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import type { HeldToolCall } from '@/shared/types/approval';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { startsTurn } from '@/shared/utils/talkTurns';
import type { KeptAsk } from '../responses/waitingResponses';
import { isRunHeld } from './runStops';

/**
 * Runs a linked machine asked for under a number. They go on when the line to that machine breaks and after a restart of
 * this FLUJO, and the machine asks later what became of them (docs/features/fleet.md).
 */

const isRequest = (message: FlujoChatMessage): boolean => !message.depth && !message.injected && startsTurn(message);

export interface AskedTurn {
  /** What the run did for the request so far, in order. */
  messages: FlujoChatMessage[];
  /** The conversation has gone on with another request since. */
  isOver: boolean;
}

/** What stands in the conversation for this request, or undefined when no run has taken it up. */
export function turnOf(messages: readonly FlujoChatMessage[], { after, persons }: Pick<KeptAsk, 'after' | 'persons'>): AskedTurn | undefined {
  let start = messages.findIndex(({ id }) => id === after) + 1;
  for (let brought = 0; brought < persons; brought += 1) {
    const next = messages.findIndex((message, index) => index >= start && isRequest(message));
    if (next < 0) return undefined;
    start = next + 1;
  }
  const end = messages.findIndex((message, index) => index >= start && isRequest(message));
  return { messages: messages.slice(start, end < 0 ? undefined : end), isOver: end >= 0 };
}

/** The last thing in the turn is an answer, and no tool was called with it. */
export const endsWithAnswer = (messages: readonly FlujoChatMessage[]): boolean => {
  const last = messages.filter(({ depth }) => !depth).at(-1);
  return last?.role === 'assistant' && !last.tool_calls?.length;
};

const ENDED = new Set<SharedState['status']>(['completed', 'capped', 'error']);

export const hasEnded = ({ status }: SharedState): boolean => ENDED.has(status);

export const isUnderWay = (conversationId: string): boolean =>
  isRunHeld(conversationId) || hasRunHere(conversationId) || isConversationExecutionLocked(conversationId);

/** The approvals the run waits for, live or parked. */
export function approvalsOf(state: SharedState): HeldToolCall[] {
  const parked = state.status === 'awaiting_tool_approval' ? state.pendingToolCalls ?? [] : [];
  return [...new Map([...parked, ...listPendingToolCalls(state.conversationId!)].map(call => [call.id, call])).values()];
}

export type AskedRunStands = 'at-work' | 'completed' | 'error' | 'paused' | 'awaiting_tool_approval' | 'awaiting_caller_tools';

/** How the run of this conversation stands right now for the machine that asked. */
export function standOf(state: SharedState): AskedRunStands {
  if (isWaitingForCaller(state.conversationId!)) return 'awaiting_caller_tools';
  if (asksWhetherItHappened(state) || approvalsOf(state).length > 0) return 'awaiting_tool_approval';
  if (hasAllAnswers(state) || pausedUntil(state) !== undefined) return 'at-work';
  if (state.status === 'completed' || state.status === 'capped') return 'completed';
  if (state.status === 'error') return 'error';
  if (state.status === 'paused_debug') return 'paused';
  return state.status === 'awaiting_tool_approval' ? 'awaiting_tool_approval' : 'at-work';
}
