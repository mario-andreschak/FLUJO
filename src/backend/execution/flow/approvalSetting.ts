import type { SharedState } from './types';
import { getConversationStates } from './conversationStateRegistry';
import { saveDuringRun } from './conversationChange';
import { workspaceCacheKey } from '@/utils/workspace';

/**
 * A conversation's Require tool approvals setting while a run is going (#1284, R8).
 *
 * A run reads the setting each time it accepts a batch of tool calls, and an
 * agent SDK each time it is about to run a tool, so a change the person saves
 * mid-run applies from the next batch. Calls already on the approval card keep
 * waiting for their decision either way. While a change is being saved, the
 * next batch asks: asking once too often is safe, running a tool unasked is not.
 */

const globalForSaves = globalThis as typeof globalThis & { __flujoApprovalSettingSaves?: Map<string, number> };
const savesInFlight: Map<string, number> = globalForSaves.__flujoApprovalSettingSaves
  ?? (globalForSaves.__flujoApprovalSettingSaves = new Map());

/** The value the next batch of this conversation uses. `fallback` when no run of it is in memory. */
export function approvalSettingNow(conversationId: string | undefined, fallback: boolean): boolean {
  if (!conversationId) return fallback;
  if (savesInFlight.has(workspaceCacheKey(conversationId))) return true;
  const live = getConversationStates().get(conversationId);
  return live ? live.requireApproval === true : fallback;
}

/**
 * The value for the batch a run accepts now: the latest save of the
 * conversation on screen, which for a sub-flow is the one it asks in.
 */
export function approvalForBatch(sharedState: Pick<SharedState, 'approvalConversationId' | 'conversationId' | 'requireApproval'>): boolean {
  return approvalSettingNow(sharedState.approvalConversationId ?? sharedState.conversationId, sharedState.requireApproval === true);
}

/**
 * The setting a run starts with. A request that says nothing keeps the
 * conversation's saved value (missing is off); a request that says on or off
 * saves that value for this run and the ones after it.
 */
export function approvalSettingForRun(requested: boolean | undefined, saved: boolean | null | undefined): boolean {
  return requested === undefined ? saved === true : requested;
}

/** `saveDuringRun` for this setting: while it is being saved, the next batch asks. */
export async function saveApprovalSettingDuringRun(...[conversationId, settings, persist]: Parameters<typeof saveDuringRun>): ReturnType<typeof saveDuringRun> {
  const key = workspaceCacheKey(conversationId);
  savesInFlight.set(key, (savesInFlight.get(key) ?? 0) + 1);
  try {
    return await saveDuringRun(conversationId, settings, persist);
  } finally {
    const left = (savesInFlight.get(key) ?? 1) - 1;
    if (left > 0) savesInFlight.set(key, left);
    else savesInFlight.delete(key);
  }
}
