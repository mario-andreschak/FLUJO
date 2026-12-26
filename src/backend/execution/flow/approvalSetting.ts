import { calledFromOutside } from '@/backend/services/accounts/outsideCaller';
import { linkedMachineAtWork } from '@/backend/services/fleet/fleetCaller';
import { stricterLevel } from '@/backend/services/approvals/needsApproval';
import type { ApprovalLevel, RequestedApproval } from '@/shared/types/approval';
import type { SharedState } from './types';
import { getConversationStates } from './conversationStateRegistry';
import { workspaceCacheKey } from '@/utils/workspace';

/**
 * When a chat asks before a tool runs (docs/architecture/approval-levels.md).
 *
 * A run reads the level each time it accepts a batch of tool calls, and an
 * agent SDK each time it is about to run a tool, so a change the person saves
 * mid-run applies from the next batch. Calls already on the approval card keep
 * waiting for their decision either way. While a change is being saved, the
 * next batch asks: asking once too often is safe, running a tool unasked is not.
 */

const globalForSaves = globalThis as typeof globalThis & { __flujoApprovalSettingSaves?: Map<string, number> };
const savesInFlight: Map<string, number> = globalForSaves.__flujoApprovalSettingSaves
  ?? (globalForSaves.__flujoApprovalSettingSaves = new Map());

type SavedLevel = Pick<SharedState, 'requireApproval' | 'chosen' | 'broughtIn'>;

/**
 * The level of a chat. `requireApproval` alone means "asks before everything". A chat of an older FLUJO that says nothing
 * never asks; one that was brought in from another app says nothing about it either, and asks when it matters.
 */
export const approvalLevelOf = ({ requireApproval, chosen, broughtIn }: SavedLevel): ApprovalLevel =>
  requireApproval === undefined && broughtIn ? 'matters' : requireApproval === true ? chosen?.level ?? 'ask' : 'never';

/** How a chat keeps its level: outside programs go on reading and writing `requireApproval`. */
export function savedLevel(level: ApprovalLevel, { chosen }: Pick<SharedState, 'chosen'>): Required<Pick<SharedState, 'requireApproval'>> & Pick<SharedState, 'chosen'> {
  const { level: _before, ...others } = chosen ?? {};
  const kept = level === 'matters' ? { ...others, level } : others;
  return { requireApproval: level !== 'never', chosen: Object.keys(kept).length > 0 ? kept : undefined };
}

/** What a request or a caller asks for. Yes keeps "asks when it matters" where a person chose it. */
export function requestedLevel(requested: RequestedApproval, now: ApprovalLevel = 'never'): ApprovalLevel {
  if (typeof requested === 'string') return requested;
  return !requested ? 'never' : now === 'matters' ? now : 'ask';
}

/** The level the next batch of this conversation uses. `fallback` when no run of it is in memory. */
export function approvalLevelNow(conversationId: string | undefined, fallback: ApprovalLevel): ApprovalLevel {
  if (!conversationId) return fallback;
  if (savesInFlight.has(workspaceCacheKey(conversationId))) return 'ask';
  const live = getConversationStates().get(conversationId);
  return live ? approvalLevelOf(live) : fallback;
}

/**
 * The level for the batch a run accepts now: the latest save of the
 * conversation on screen, which for a sub-flow is the one it asks in.
 */
export function levelForBatch(sharedState: SavedLevel & Pick<SharedState, 'approvalConversationId' | 'conversationId'>): ApprovalLevel {
  return approvalLevelNow(sharedState.approvalConversationId ?? sharedState.conversationId, approvalLevelOf(sharedState));
}

/**
 * The level a run starts with. A request that says nothing keeps the chat's; one that says something
 * saves it for this run and the ones after it. A program from outside never makes a chat ask less than
 * it does; a linked machine works at the level of the chat it works for.
 */
export function levelForRun(requested: RequestedApproval | undefined, saved: ApprovalLevel): ApprovalLevel {
  if (requested === undefined) return saved;
  const wanted = requestedLevel(requested, saved);
  return calledFromOutside() && !linkedMachineAtWork() ? stricterLevel(wanted, saved) : wanted;
}

/** Saves this setting. The next batch asks meanwhile. */
export async function saveApprovalSetting<T>(conversationId: string, save: () => Promise<T>): Promise<T> {
  const key = workspaceCacheKey(conversationId);
  savesInFlight.set(key, (savesInFlight.get(key) ?? 0) + 1);
  try {
    return await save();
  } finally {
    const left = (savesInFlight.get(key) ?? 1) - 1;
    if (left > 0) savesInFlight.set(key, left);
    else savesInFlight.delete(key);
  }
}
