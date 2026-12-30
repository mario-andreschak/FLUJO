// Tells flow-event triggers that a chat, API or manual run finished.
import { getFlowRunEventBus, type FlowRunFiredBy } from '@/backend/services/scheduler/flowRunEventBus';
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { assertFlowExecutionCurrent } from '@/backend/execution/flow/executionAuthority';
import type { SharedState } from '@/backend/execution/flow/types';
import type { EmitFn } from '@/shared/types/execution/events';
import { flowService } from '@/backend/services/flow/index';
import { personaNameOfState } from '@/backend/services/flow/listedAgents';
import { latestAnswer } from './conversationMessages';
import type { FlowRunStatus } from './runFlowContract';
import { withoutHelperNotes } from '@/shared/utils/helperResult';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/execution/flow/runFlowEvents');

/**
 * Whether `flow-event` triggers hear of this run (issue #116). Scheduler-fired runs are announced by
 * SchedulerService.fire() instead (de-dup), and subflow stages (runDepth > 0) must NOT emit or a composed flow
 * sprays one event per stage.
 */
export const isAnnounced = ({ source, runDepth = 0 }: SharedState): boolean => (
  !getHarnessExecution() && source !== 'schedule' && source !== 'trigger' && source !== 'meeting' && runDepth === 0
);

/**
 * Announce a terminal run on the process-global FlowRunEvent bus (issue #116)
 * so `flow-event` triggers can react to chat/API/manual runs. ONLY called for
 * non-scheduled root runs (`runDepth === 0`): scheduler-fired runs are
 * announced by SchedulerService.fire() with the precise stored output + chain
 * depth, and subflow stages must never emit. Best-effort and never throws.
 */
export async function publishRunFlowEvent(
  state: SharedState,
  status: 'completed' | 'error' | 'capped',
): Promise<void> {
  try {
    const answer = latestAnswer(state.messages);
    const outputText = answer?.role === 'assistant' && typeof answer.content === 'string' ? withoutHelperNotes(answer.content) : undefined;
    const flowId = state.flowId;
    if (!flowId) {
      return;
    }
    const personaName = await personaNameOfState(state);
    let flowName: string | undefined = personaName ?? state.flowSnapshot?.name;
    if (!personaName && !state.flowSnapshot) {
      try {
        flowName = (await flowService.getFlow(flowId))?.name ?? undefined;
      } catch {
        /* best-effort name resolution */
      }
    }
    // Scheduled/triggered runs are filtered out before this is ever called.
    const firedBy: FlowRunFiredBy = state.source === 'chat' ? 'chat' : 'api';
    // Flow-name resolution can cross an arbitrary I/O boundary. Check the
    // Activity lease / meeting generation only after it completes and directly
    // before the process-visible publication. Authority loss is caught by this
    // best-effort helper, suppressing the stale event without rejecting runFlow.
    await assertFlowExecutionCurrent(state);
    getFlowRunEventBus().publish({
      flowId,
      flowName,
      personaId: state.personaAttribution?.personaId,
      executionId: state.plannedExecutionId,
      runId: state.conversationId || '',
      conversationId: state.conversationId || '',
      // The summary of a capped run is its output, so the flows that follow go on (issue #253).
      status: status === 'capped' ? 'completed' : status,
      outputText,
      firedBy,
      chainDepth: state.chainDepth ?? 0,
      timestamp: new Date().toISOString(),
    });
  } catch (error) {
    log.warn('Failed to publish runFlow flow-run event:', error);
  }
}

export async function publishTerminalRunOutcome(input: {
  sharedState: SharedState;
  finalStatus: FlowRunStatus;
  endAbort: string | null | undefined;
  isUpkeep: boolean;
  publishTerminalEvent: (event: Parameters<EmitFn>[0]) => Promise<void>;
  onSequenceFailure: (error: unknown) => void;
}): Promise<void> {
  const { sharedState, finalStatus, endAbort, isUpkeep, publishTerminalEvent, onSequenceFailure } = input;
  if (finalStatus === 'completed' || finalStatus === 'error' || finalStatus === 'capped') {
    try {
      await publishTerminalEvent({
        type: 'run:done',
        status: finalStatus,
        ...(finalStatus === 'error' && sharedState.lastError ? { error: sharedState.lastError } : {}),
      });
    } catch (error) { onSequenceFailure(error); }
    if (!isUpkeep && isAnnounced(sharedState)) void publishRunFlowEvent(sharedState, finalStatus);
  } else if (finalStatus === 'awaiting_tool_approval' && endAbort === 'parked') {
    try {
      await publishTerminalEvent({ type: 'run:awaiting_approval', pendingToolCalls: sharedState.pendingToolCalls ?? [] });
    } catch (error) { onSequenceFailure(error); }
  }
}
