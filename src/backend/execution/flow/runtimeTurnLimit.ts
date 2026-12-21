import type { SharedState } from './types';

/** True when a step's runtime stopped because it used every round of its own tool loop. */
export function isRuntimeTurnLimit(error: unknown): boolean {
  if (error === undefined || error === null) return false;
  let text: string;
  try {
    text = typeof error === 'string' ? error : JSON.stringify(error) ?? '';
  } catch {
    return false;
  }
  return /\b(?:error_)?max_turns\b/.test(text);
}

/**
 * True when the run loop will answer this step's failure with a closing
 * summary instead of failing the run. Such a step has not failed, so nothing
 * may report it as an error.
 */
export function landsAfterRuntimeTurnLimit(state: SharedState, error: unknown): boolean {
  return !state.forceSummaryTurn && !state.capped && Boolean(state.currentNodeId) && isRuntimeTurnLimit(error);
}
