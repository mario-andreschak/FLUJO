import { randomUUID } from 'node:crypto';
import { withWorkspaceRunAdmission } from './cancellationCoordinator';
import { withConversationExecutionLock } from './conversationExecutionLock';
import { loadConversationState } from './loadConversationState';
import { registerToolCall, releaseToolCall } from './toolCancelRegistry';
import type { SharedState } from './types';

/**
 * Applies a person's decision to a run that was set aside until then, and goes
 * on with that run, all under the lock of its conversation and with the state
 * read there. A Super-Exclusive run let other work start in the meantime. From
 * the decision on, before the approved tool runs, it holds that back again
 * until it ends or is set aside again. Stop ends the wait for its turn. A
 * Persona's run takes its right when the mailbox starts it.
 */
export function withDecidedRun<T>(conversationId: string, goOn: (state: SharedState | undefined) => Promise<T>): Promise<T> {
  return withConversationExecutionLock(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    while (state?.superExclusive && !state.personaAttribution && state.status === 'awaiting_tool_approval') {
      const waitId = `turn_${randomUUID()}`;
      const { signal } = registerToolCall(conversationId, waitId);
      let begun = false;
      try {
        return await withWorkspaceRunAdmission({ runId: state.logicalRunId, superExclusive: true, signal }, () => {
          begun = true;
          releaseToolCall(conversationId, waitId);
          return goOn(state);
        });
      } catch (error) {
        if (begun || !signal.aborted) throw error;
      }
    }
    return goOn(state);
  });
}
