// When an AI that gave no answer is asked again, and what may not wait for it here
// (docs/architecture/goes-on-by-itself.md).
import { getHarnessExecution } from '@/backend/services/harness/executionScope';
import { mayTryAgain } from '@/backend/services/scheduler/mayTryAgain';
import { isWorkerMode } from '@/backend/services/workspace/workerMode';
import { getConversationStates } from './conversationStateRegistry';
import { ancestorsOf } from './pendingInputs';
import { busyRetryDelayMs, isPlanUsedUp, planAutomaticRetry, usageLimitResetAt, type AutomaticRetryPlan } from './retryAfter';
import { landsAfterRuntimeTurnLimit } from './runtimeTurnLimit';
import { unansweredOrdinaryCalls } from './stagedHandoff';
import type { SharedState } from './types';
import type { Model } from '@/shared/types/model';

/** A run whose AI takes no work for longer than this lets go of its place. */
const LONGEST_WAIT_OF_A_RUN_MS = 5 * 60_000;

/**
 * Work of a meeting, of another program or in the debugger goes on there, or not at all. The upkeep of a memory ends, so
 * that it does not keep its agent from the person, and is begun again later.
 */
export function isLedElsewhere(state: SharedState): boolean {
  return Boolean(state.debugMode || state.personaArchived || state.executionExtensionOwned || state.meetingParticipant || state.meetingRoom)
    || Boolean(state.executionAuthority?.commitPersonaMemoryMaintenance) || state.modelCaller === 'outside-app' || isWorkerMode();
}

/** The person chose another AI for this work while it goes on. */
const isOtherAiChosen = (state: SharedState): boolean => [state, ...ancestorsOf(state)].some(({ nextSetup }) => nextSetup !== undefined);

const waitsHere = (state: SharedState): boolean => !getHarnessExecution() && ![state, ...ancestorsOf(state)].some(isLedElsewhere);

const isUnwanted = ({ unattended, plannedExecutionId, conversationId }: SharedState): boolean =>
  Boolean(unattended && plannedExecutionId && conversationId && !mayTryAgain(plannedExecutionId, conversationId));

const isLongWait = (state: SharedState, { status, delayMs }: AutomaticRetryPlan): boolean =>
  (status === 429 && delayMs > LONGEST_WAIT_OF_A_RUN_MS) || isOtherAiChosen(state);

/** A meeting asks its linked machines again itself, and shows meanwhile which one is away. */
const meetingWaits = (state: SharedState, model: Pick<Model, 'provider'>): boolean => state.meetingParticipant !== undefined && model.provider === 'fleet';

/** The model call leaves this wait to its run, which can let go of its place or go on with another AI, or to its meeting. */
export function runTakesOverWait(conversationId: string | undefined, model: Pick<Model, 'provider'>, plan: AutomaticRetryPlan): boolean {
  const state = conversationId ? getConversationStates().get(conversationId) : undefined;
  return state !== undefined && (meetingWaits(state, model) || isUnwanted(state) || (waitsHere(state) && isLongWait(state, plan)));
}

export interface NextTry {
  at: number;
  /** The run lets go of its place until then. */
  isLong: boolean;
  text: string;
}

/**
 * When the step asks its AI again that just failed. Undefined when nobody but the person can change what happened, and
 * while a call of this step has no result: the AI could then do again what is done.
 */
export function nextTryOf(state: SharedState): NextTry | undefined {
  const { error, errorDetails } = (typeof state.lastResponse === 'object' ? state.lastResponse : {}) as { error?: string; errorDetails?: { modelId?: unknown; message?: string } };
  if (errorDetails?.modelId === undefined || !waitsHere(state) || isUnwanted(state)) return undefined;
  if (state.messages.some((message) => message.role === 'assistant' && unansweredOrdinaryCalls(state, message).length > 0)) return undefined;
  const text = errorDetails.message ?? error ?? '';
  const now = Date.now();
  const triesBefore = state.unanswered?.tries ?? 0;
  const failure = { details: errorDetails, message: text };
  const plan = planAutomaticRetry(failure, { now, retriesUsed: triesBefore });
  if (plan) return { at: plan.retryAt, isLong: isLongWait(state, plan), text };
  if (!isPlanUsedUp(failure)) return undefined;
  const named = usageLimitResetAt(text, now);
  const pause = now + busyRetryDelayMs(triesBefore);
  return { at: named !== undefined && triesBefore === 0 ? named : Math.max(named ?? 0, pause), isLong: true, text };
}

/** The failed step runs again, so nothing may tell the person that the work ended. */
export const goesOnAfterError = (state: SharedState): boolean =>
  nextTryOf(state) !== undefined || landsAfterRuntimeTurnLimit(state, state.lastResponse);
