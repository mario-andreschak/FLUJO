import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ManualCompactionPreview } from '@/shared/types/contextCompaction';
import { inShortTurns } from '@/utils/shortTurn';
import { toApiMessages } from '../buildNodeContext';
import { resolveContextBudget } from '../context/budget';
import type { ContextCheckpoint, ContextCheckpoints } from '../context/checkpoint';
import { planForcedFold } from '../context/turnContext';

/**
 * A person's explicit "/compact" for one conversation (#1225).
 *
 * FLUJO never rewrites the saved chat. The request is a small marker: the
 * next model call folds history into the conversation checkpoint even below
 * the automatic threshold (#1877), and later calls send that checkpoint.
 */
export interface ManualCompactionRequest {
  requestedAt: number;
  /** Set by the first model call after the request, whatever its outcome. */
  attemptedAt?: number;
}

export function isManualCompactionRequest(value: unknown): value is ManualCompactionRequest {
  if (!value || typeof value !== 'object') return false;
  const request = value as Partial<ManualCompactionRequest>;
  return typeof request.requestedAt === 'number' && Number.isFinite(request.requestedAt)
    && (request.attemptedAt === undefined
      || (typeof request.attemptedAt === 'number' && Number.isFinite(request.attemptedAt)));
}

/** True until a model call has tried the fold the request asked for. */
export function isManualCompactionPending(request: unknown): request is ManualCompactionRequest {
  return isManualCompactionRequest(request) && request.attemptedAt === undefined;
}

/** One forced attempt per request, so a request never lingers after it ran. */
export function markManualCompactionAttempted(
  request: ManualCompactionRequest,
  now: number,
): ManualCompactionRequest {
  return { requestedAt: request.requestedAt, attemptedAt: now };
}

/** The checkpoint the next fold builds on: the newest one whose boundary is still in the chat. */
function newestCheckpoint(messages: readonly FlujoChatMessage[], checkpoints: ContextCheckpoints | undefined): ContextCheckpoint | undefined {
  const present = new Set(messages.map(message => message.id));
  let newest: ContextCheckpoint | undefined;
  for (const checkpoint of Object.values(checkpoints ?? {})) {
    if (present.has(checkpoint.boundaryId) && (!newest || checkpoint.createdAt > newest.createdAt)) newest = checkpoint;
  }
  return newest;
}

/** What "/compact" folds at the next model call, worked out from the saved chat. */
export async function previewManualCompaction(
  messages: readonly FlujoChatMessage[],
  checkpoints: ContextCheckpoints | undefined,
  contextWindow?: number,
): Promise<ManualCompactionPreview> {
  const budget = resolveContextBudget({ id: 'compact-preview', contextWindow }, undefined, undefined);
  const plan = await planForcedFold(messages, newestCheckpoint(messages, checkpoints), budget);
  const visible = (list: readonly FlujoChatMessage[]) => list.filter(message => message.role !== 'system' && message.role !== 'developer').length;
  const window = budget.limits.find(limit => limit.name === 'model-window')!;
  const frame = window.measure([]);
  let tokens = frame;
  await inShortTurns(messages, message => { tokens += window.measure(toApiMessages([message])) - frame; });
  return {
    estimatedTokens: Math.round(tokens),
    summarizedMessages: visible(plan.folded),
    keptRecentMessages: visible(plan.kept),
    standingInstructions: plan.rules,
  };
}
