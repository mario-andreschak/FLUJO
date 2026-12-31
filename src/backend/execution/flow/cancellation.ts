import { SharedState } from './types';
import { dropPendingInputs, isWaitingForPerson, parkWaitingChat } from './pendingInputs';
import { workspaceCacheKey } from '@/utils/workspace';
import type { AloneAutomation } from '@/shared/types/execution/events';
import { runRefusal } from './runRefusal';
import { CallStopped } from '@/shared/utils/stoppedCall';

/** Abort reason used when a background child stops making progress (a failure, not a user stop). */
export const BACKGROUND_CHILD_STALLED_REASON = 'background-child-stalled';

/** Abort reason of a run that waits for a person and gives back its place: the chat goes on once the answer is there. */
export class RunParkedError extends Error {
  constructor() {
    super('This chat waits for a person. It goes on as soon as the answer is there.');
    this.name = 'RunParkedError';
  }
}

/** Abort reason of the work an EMERGENCY automation ends. */
export class EndedByAutomationError extends CallStopped {
  constructor(readonly automation: AloneAutomation) {
    super('emergency');
  }
}

function automationThatEnded(signal: AbortSignal | undefined): AloneAutomation | undefined {
  return signal?.reason instanceof EndedByAutomationError ? signal.reason.automation : undefined;
}

function whyCancelled(signal: AbortSignal | undefined, byAncestor: boolean) {
  const automation = automationThatEnded(signal);
  return {
    ...(automation ? { automation } : {}),
    category: byAncestor ? 'ancestor_cancelled' as const : 'user_cancelled' as const,
    message: byAncestor ? 'Execution was cancelled because an ancestor run was cancelled.' : 'Execution was cancelled by the user.',
    retryable: false,
  };
}

/** Nobody has to answer a run that was cancelled. Returns why and when it was, for its record. */
export function closeCancelledRun(state: SharedState, signal: AbortSignal | undefined, byAncestor: boolean) {
  if (state.pendingInputs?.length) dropPendingInputs(state);
  return { failure: whyCancelled(signal, byAncestor), cancellationRequestedAt: state.recovery?.cancellationRequestedAt ?? Date.now() };
}

export function isParkAbortSignal(signal: AbortSignal | undefined): boolean {
  return Boolean(signal?.aborted && signal.reason instanceof RunParkedError);
}

export function isStallAbortSignal(signal: AbortSignal | undefined): boolean {
  return Boolean(signal?.aborted && signal.reason === BACKGROUND_CHILD_STALLED_REASON);
}

export function isIntentionalCancellationAbort(signal: AbortSignal | undefined): boolean {
  return Boolean(signal?.aborted && signal.reason !== BACKGROUND_CHILD_STALLED_REASON);
}

/** A run that was stopped, or that still waits for a person, did not fail: no error is shown for it. */
export function endsWithoutError(state: SharedState): boolean {
  return Boolean(state.isCancelled) || isIntentionalCancellationAbort(state.abortSignal) || isWaitingForPerson(state);
}

export interface RunAbortGuard {
  isAborted(): boolean;
  wasCancelledByAncestor(): boolean;
  /**
   * `replaceOutcome` false keeps a failure the step already reported (for
   * example a cancelled tool call with its error code) instead of replacing it
   * with the generic stop message, and leaves a stall to that failure. A run
   * that failed while it waits for a person is parked with its open questions.
   */
  reconcile(replaceOutcome?: boolean): 'cancelled' | 'stalled' | 'parked' | null;
}

function isFailureResponse(response: unknown): boolean {
  return typeof response === 'object' && response !== null
    && (response as { success?: unknown }).success === false;
}

/**
 * Coordinates intentional cancellation (user Stop, workflow stop, ancestor
 * cancellation) separately from background-child stall aborts so stalled
 * helpers still persist as genuine failures while stopped helpers persist as
 * cancelled with no spurious provider error.
 */
export function createRunAbortGuard(
  sharedState: SharedState,
  signal: AbortSignal | undefined,
  states: ReadonlyMap<string, SharedState>,
): RunAbortGuard {
  let cancelledByAncestor = false;
  const isStalled = (): boolean => isStallAbortSignal(signal);
  const isCancelled = (): boolean => {
    if (signal?.aborted && !isParkAbortSignal(signal)) {
      if (isStalled()) return false;
      sharedState.isCancelled = true;
      return true;
    }
    if (sharedState.isCancelled) return true;
    if (isCancelledByAncestry(sharedState.parentRunId, states)) {
      cancelledByAncestor = true;
      sharedState.isCancelled = true;
      return true;
    }
    return false;
  };
  return {
    isAborted: () => isCancelled() || Boolean(signal?.aborted),
    wasCancelledByAncestor: () => cancelledByAncestor,
    reconcile: (replaceOutcome = true) => {
      if (isCancelled()) {
        sharedState.status = 'error';
        if (replaceOutcome || !isFailureResponse(sharedState.lastResponse)) {
          sharedState.lastResponse = { success: false, error: 'Execution cancelled by user.' };
        }
        sharedState.lastError = undefined;
        return 'cancelled';
      }
      if (isParkAbortSignal(signal) || (!replaceOutcome && isWaitingForPerson(sharedState))) {
        parkWaitingChat(sharedState);
        return 'parked';
      }
      if (replaceOutcome && isStalled()) {
        sharedState.isCancelled = false;
        sharedState.status = 'error';
        sharedState.lastResponse = runRefusal('helper-stood-still', 'The helper stopped making progress.');
        return 'stalled';
      }
      return null;
    },
  };
}

/**
 * Run-tree cancellation + deleted-conversation tombstones.
 *
 * Cancellation is a per-conversation flag (SharedState.isCancelled) checked by
 * runFlow's loop guard. A subflow child runs with its OWN ephemeral SharedState,
 * so the parent's flag never reaches it directly — instead the child records its
 * parent's conversation id (SharedState.parentRunId) and the guard walks the
 * ancestor chain through the live state registry (issue #109). Kept as a pure
 * function over the registry so both runFlow and SubflowNode's worker pool can
 * use it without import cycles (this module only depends on leaf modules).
 */
export function isCancelledByAncestry(
  startConversationId: string | undefined,
  states: ReadonlyMap<string, SharedState>,
): boolean {
  let currentId = startConversationId;
  const visited = new Set<string>();
  while (currentId && !visited.has(currentId)) {
    visited.add(currentId);
    const state = states.get(currentId);
    if (!state) return false;
    if (state.isCancelled) return true;
    currentId = state.parentRunId;
  }
  return false;
}

/**
 * Tombstones for deleted conversations.
 *
 * Deleting a conversation while its flow is still executing left a race: the
 * in-flight run holds a closure reference to its SharedState and re-persists it
 * at the next run boundary, resurrecting the just-deleted file. The DELETE
 * handler marks the id here; persistConversationState and the conversation-log
 * tap refuse tombstoned ids, and runFlow drops the in-memory state at run end
 * instead of re-registering it. Cleared if the same id is ever re-created.
 */
const tombstoneHost = globalThis as typeof globalThis & { __flujoDeletedConversationIds?: Set<string> };
const deletedConversationIds = tombstoneHost.__flujoDeletedConversationIds ??= new Set<string>();

export function markConversationDeleted(conversationId: string): void {
  deletedConversationIds.add(workspaceCacheKey(conversationId));
}

export function unmarkConversationDeleted(conversationId: string): void {
  deletedConversationIds.delete(workspaceCacheKey(conversationId));
}

export function isConversationDeleted(conversationId: string | undefined): boolean {
  return !!conversationId && deletedConversationIds.has(workspaceCacheKey(conversationId));
}
