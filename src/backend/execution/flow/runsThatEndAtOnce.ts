// Runs that end before their first step.
import { refusal } from '@/shared/refusal';
import { createLogger } from '@/utils/logger';
import { CIRCLE_MESSAGE, startsInACircle } from './flowCallChain';
import { normalizeChatError } from './normalizeError';
import { asksWhetherItHappened } from './pendingInputs';
import type { FlowRunInput, FlowRunResult } from './runFlowContract';
import { ERROR_ACTION, STAY_ON_NODE_ACTION, type SharedState } from './types';

const log = createLogger('backend/execution/flow/runsThatEndAtOnce');

/** The end of a run that must not start: it is one round too many of a circle, or a person has to answer first. */
export function endBeforeFirstStep(sharedState: SharedState, input: FlowRunInput, conversationId: string): Omit<FlowRunResult, 'runId'> | undefined {
  const { messages } = sharedState;
  if (startsInACircle(sharedState, input.flowId ?? input.flowDefinition?.id)) {
    log.error('Stopped flows that start each other in a circle', { callers: sharedState.callerFlowIds, runDepth: sharedState.runDepth });
    const reason = refusal('agents-in-a-circle', CIRCLE_MESSAGE);
    sharedState.status = 'error';
    sharedState.lastError = normalizeChatError({ ...reason, message: CIRCLE_MESSAGE });
    return {
      status: 'error', conversationId, outputText: '', messages, error: { message: CIRCLE_MESSAGE, details: { message: CIRCLE_MESSAGE, code: reason.code }, statusCode: 500 }, finalAction: ERROR_ACTION, sharedState,
    };
  }
  if (!asksWhetherItHappened(sharedState)) return undefined;
  return { status: 'awaiting_tool_approval', conversationId, outputText: '', messages, finalAction: STAY_ON_NODE_ACTION, sharedState };
}
