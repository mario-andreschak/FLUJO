import { withWorkspaceRunAdmission } from './cancellationCoordinator';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { loadConversationState } from './loadConversationState';
import type { SharedState } from './types';

/**
 * Applies a person's decision to a run that waited for it, and goes on with
 * that run, all under the lock of its conversation and with the state read
 * there. A Super-Exclusive run lets other work start while it waits for a
 * person, and holds it back again from the decision on, before the approved
 * tool runs, until the run ends or waits again. A Persona's run takes that
 * right when the mailbox starts it.
 */
export function withDecidedRun<T>(conversationId: string, goOn: (state: SharedState | undefined) => Promise<T>): Promise<T> {
  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    if (!state?.superExclusive || state.personaAttribution) return goOn(state);
    return withWorkspaceRunAdmission({ runId: state.logicalRunId, superExclusive: true }, () => goOn(state));
  });
}
