// An AI that gives no answer does not end the work (docs/architecture/goes-on-by-itself.md): its step asks again as soon
// as the AI may be there. When that takes long, the chat is saved as paused and its run lets go of its place until then.
import { randomUUID } from 'node:crypto';
import { whenBack } from '@/backend/services/fleet/whenBack';
import type { EmitFn } from '@/shared/types/execution/events';
import { pushStepNotice } from './flujoControlMessage';
import { savePendingInput, savePendingInputAnswer } from './pendingInputs';
import { classifyRecoveryFailure } from './recoveryCheckpoint';
import { waitForRetryWindow } from './retryAfter';
import { mayLetGo, parkWhenOnlyWaits } from './runParking';
import { ERROR_ACTION, type SharedState } from './types';
import { nextTryOf } from './whenToAskAgain';

const LOOK_AGAIN_MS = 1_000;
const GO_ON_TEXT = 'Your last answer broke off before its end. Go on exactly where it stopped and do not repeat what stands above.';

/** Call it after each step. True when the step has to run again, or when the run let go of its place meanwhile. */
export async function waitForAi(
  state: SharedState, action: string, { signal, emit }: { signal?: AbortSignal; emit: EmitFn },
): Promise<boolean> {
  const next = action === ERROR_ACTION && !signal?.aborted && !state.isCancelled ? nextTryOf(state) : undefined;
  if (!next) {
    state.unanswered = undefined;
    return false;
  }
  const { failure } = classifyRecoveryFailure(state.lastResponse);
  const { tries, since } = state.unanswered ?? { tries: 0, since: Date.now() };
  state.unanswered = { tries: tries + 1, since };
  state.lastResponse = undefined;
  state.lastError = undefined;
  const last = state.messages.at(-1);
  if (last?.role === 'assistant' && !last.tool_calls?.length && last.processNodeId === state.currentNodeId) pushStepNotice(state, 'broken_off', GO_ON_TEXT);

  const node = state.currentNodeId ? { nodeId: state.currentNodeId } : undefined;
  const pauseId = next.isLong && mayLetGo(state) ? randomUUID() : undefined;
  if (pauseId) await savePendingInput(state, { kind: 'pause', id: pauseId, resumesAt: next.at, text: next.text, ...(node ? { node } : {}) });
  const letsGo = () => pauseId !== undefined && parkWhenOnlyWaits(state.conversationId);
  if (letsGo()) return true;
  emit({ type: 'recovery:retry', attempt: tries + 2, waitingSince: since, retryAt: next.at, failure: { ...failure, retryable: true }, node });
  const waited = await waitForRetryWindow(next.at - Date.now(), {
    signal, shouldAbort: () => Boolean(state.isCancelled) || letsGo(), pollMs: LOOK_AGAIN_MS, wake: whenBack(failure.fleet?.machineId),
  });
  if (pauseId && waited === 'ready') await savePendingInputAnswer(state, pauseId, { action: 'answer', toolResult: '' });
  return true;
}
