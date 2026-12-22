/**
 * The Stop of runs that an outside request started and that may outlive it:
 * a run offering its caller's tools (it waits for their results between
 * requests) and a Fleet run (it waits for approvals there). Each run's
 * controller is kept here while it runs, so a later request can stop it.
 */
const stops = new Map<string, Set<AbortController>>();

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

/** Stop every held run of this conversation. False when none was held. */
export function stopHeldRuns(conversationId: string, reason: unknown): boolean {
  const held = stops.get(conversationId);
  if (!held?.size) return false;
  for (const controller of held) controller.abort(reason);
  return true;
}
