import type { SharedState } from './types';

/** How often the flows of one chain of calls may repeat before the chain counts as an endless circle. */
const MAX_REPEATS = 8;

/**
 * Whether flows that start each other go in a circle. A chain of different flows
 * may be of any length, and a flow may call itself a few times on purpose.
 *
 * @param flowIds the flows of the chain, as far as they are known
 * @param length how many calls the chain has; callers that are not known count as repeats
 */
export function callsGoInACircle(flowIds: readonly string[], length = flowIds.length): boolean {
  return length - new Set(flowIds).size > MAX_REPEATS;
}

/** Whether the run of this state is one round too many of flows that start each other. */
export function startsInACircle(state: SharedState, flowId = state.flowId): boolean {
  const chain = [...state.callerFlowIds ?? [], flowId];
  return callsGoInACircle(chain, Math.max(chain.length, (state.runDepth ?? 0) + 1));
}

/** Who waits for the work of this run: the agents that led to it and its own one. An agent with memory is there with its own id too. */
export function callersWith(state: SharedState): string[] {
  const chain = [...state.callerFlowIds ?? [], state.flowId];
  const withMemory = state.personaAttribution?.personaId ?? state.personaTargetId;
  return withMemory && !chain.includes(withMemory) ? [...chain, withMemory] : chain;
}

export const CIRCLE_MESSAGE = 'These agents keep starting each other in a circle, so FLUJO stopped here. Change one of them so that the work comes to an end.';
