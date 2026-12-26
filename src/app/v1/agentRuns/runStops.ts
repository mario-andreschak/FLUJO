import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { stopConversationRun } from '@/backend/execution/flow/stopConversationRun';

/**
 * The Stop of runs that an outside request started and that may outlive it:
 * a run offering its caller's tools (it waits for their results between
 * requests) and a Fleet run (it waits for approvals there). Each run's
 * controller is kept here while it runs, so a later request can stop it.
 */
const stops = new Map<string, Set<AbortController>>();

/** Where the events of a run resumed by a decision start, until someone attaches to it. */
export const resumedFrom = new Map<string, number>();

/** Keep a run's stop until `release` is called; returns the signal the run listens to. */
export function holdRunStop(conversationId: string): { signal: AbortSignal; stop: (reason: unknown) => void; release: () => void } {
  const controller = new AbortController();
  const held = stops.get(conversationId) ?? new Set<AbortController>();
  held.add(controller);
  stops.set(conversationId, held);
  return {
    signal: controller.signal,
    stop: reason => controller.abort(reason),
    release: () => {
      held.delete(controller);
      if (held.size === 0 && stops.get(conversationId) === held) stops.delete(conversationId);
    },
  };
}

export const isRunHeld = (conversationId: string): boolean => stops.has(conversationId);

/** Stop every held run of this conversation. False when none was held. */
export function stopHeldRuns(conversationId: string, reason: unknown): boolean {
  const held = stops.get(conversationId);
  if (!held?.size) return false;
  for (const controller of held) controller.abort(reason);
  return true;
}

/** Stop a run that waits for its caller or for an approval. False when no such run is here. */
export async function stopWaitingRun(conversationId: string): Promise<boolean> {
  const stoppedLive = stopHeldRuns(conversationId, new Error('The app that started this run stopped it.'));
  resumedFrom.delete(conversationId);
  const state = FlowExecutor.conversationStates.get(conversationId) ?? await loadConversationState(conversationId);
  if (!state || state.personaAttribution) return stoppedLive;
  const waiting = stoppedLive || state.status === 'running' || state.status === 'awaiting_tool_approval';
  if (!waiting) return false;
  FlowExecutor.conversationStates.set(conversationId, state);
  return await stopConversationRun(conversationId, state, `agent-run-stop-${Date.now()}`) === 'stopped' || stoppedLive;
}
