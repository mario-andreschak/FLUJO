import type { ExecutionError, Result } from '../errors';
import type { ModelCallResult } from '../types/modelHandler';
import { mapOpenAiUsage, type OpenAiUsageLike } from '@/backend/services/model/adapters/openaiUsage';
import { normalizeMaxTokens } from '@/shared/types/model';
import type { Model } from '@/shared/types/model';
import { resolveModelAdapter } from '@/shared/types/model/provider';
import { ANTHROPIC_LARGEST_DEFAULT_MAX_TOKENS, raisedOutputCap } from '@/backend/services/model/adapters/anthropicOutputCap';

export const EMPTY_STOP_COMPLETION_REASON = 'empty_stop_completion';
export const EMPTY_LENGTH_COMPLETION_REASON = 'empty_length_completion';
export const EMPTY_STOP_RETRIES_BEFORE_SYNTHETIC_MESSAGE = 5;
export const EMPTY_STOP_TEMPERATURE_RETRY = 3;
export const EMPTY_STOP_RETRY_TEMPERATURE = 1 as const;
export const EMPTY_STOP_SYNTHETIC_USER_MESSAGE =
  'Your previous response was empty. Please provide a complete response or make the appropriate tool call.';

/**
 * Collects what attempts cost whose reply was thrown away and retried. A failed
 * attempt carries the provider's usage in its raw response; without this, the
 * tokens of every empty reply were billed but never counted.
 */
export function createDiscardedUsageLedger() {
  let total: NonNullable<ModelCallResult['discardedUsage']> | undefined;
  return {
    note(result: Result<unknown>): void {
      if (result.success) return;
      const raw = (result.error.details?.rawResponse as { usage?: OpenAiUsageLike } | undefined)?.usage;
      const usage = mapOpenAiUsage(raw);
      if (!usage) return;
      const sum = (a?: number, b?: number) => (a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0));
      const cacheReadTokens = sum(total?.cacheReadTokens, usage.cacheReadTokens);
      const cacheWriteTokens = sum(total?.cacheWriteTokens, usage.cacheWriteTokens);
      const costUsd = sum(total?.costUsd, usage.costUsd);
      total = {
        attempts: (total?.attempts ?? 0) + 1,
        promptTokens: (total?.promptTokens ?? 0) + usage.promptTokens,
        completionTokens: (total?.completionTokens ?? 0) + usage.completionTokens,
        totalTokens: (total?.totalTokens ?? 0) + usage.totalTokens,
        ...(cacheReadTokens === undefined ? {} : { cacheReadTokens }),
        ...(cacheWriteTokens === undefined ? {} : { cacheWriteTokens }),
        ...(costUsd === undefined ? {} : { costUsd }),
      };
    },
    attach(result: Result<ModelCallResult>): Result<ModelCallResult> {
      return total && result.success ? { success: true, value: { ...result.value, discardedUsage: total } } : result;
    },
  };
}

export function isEmptyStoppedCompletionError(error: ExecutionError): boolean {
  return error.type === 'model'
    && error.code === 'api_error'
    && (error.details?.reason === EMPTY_STOP_COMPLETION_REASON || error.details?.reason === EMPTY_LENGTH_COMPLETION_REASON);
}

/**
 * The output cap to retry with after a reply ended at the cap with no answer.
 * Replaying the same cap runs out the same way after minutes of generation, so
 * a cap nobody configured is doubled, up to the largest default and a quarter
 * of a known context window. A cap the user set is never changed.
 */
export function raisedCapAfterEmptyLength(
  result: Result<unknown>,
  model: Pick<Model, 'provider' | 'adapter' | 'maxTokens' | 'contextWindow'>,
  outputCapIsDefault: boolean | undefined,
): number | undefined {
  if (result.success || result.error.details?.reason !== EMPTY_LENGTH_COMPLETION_REASON) return undefined;
  if (!outputCapIsDefault || resolveModelAdapter(model.provider, model.adapter) !== 'anthropic'
    || normalizeMaxTokens(model.maxTokens) !== undefined) return undefined;
  const usage = (result.error.details?.rawResponse as { usage?: { completion_tokens?: number } } | undefined)?.usage;
  const window = model.contextWindow;
  const ceiling = Number.isFinite(window) && window! > 0
    ? Math.min(ANTHROPIC_LARGEST_DEFAULT_MAX_TOKENS, Math.floor(window! / 4))
    : ANTHROPIC_LARGEST_DEFAULT_MAX_TOKENS;
  return raisedOutputCap(usage?.completion_tokens ?? 0, ceiling);
}

export interface EmptyLengthRecovery {
  maxTokens?: number;
  reasoningEffort?: string;
  disableReasoning?: boolean;
  unchangedRetries?: number;
  exhausted?: boolean;
}

const LOWER_EFFORT_FOR_RECOVERY: Readonly<Record<string, string>> = {
  max: 'medium',
  xhigh: 'medium',
  high: 'low',
  medium: 'low',
};

/**
 * Chooses what the next attempt changes after a reply ended at the output cap
 * with no answer, because replaying the same request unchanged runs out the
 * same way and bills every attempt in full. Saved settings are never touched:
 * - OpenRouter asks for reasoning to be turned off, with the same cap.
 * - Anthropic raises a cap nobody configured; when that is not possible (the
 *   user set the cap, or it is already the largest) it lowers the thinking
 *   level for this request, so the answer fits in the cap.
 * - With nothing left to change, one plain retry is allowed and then it stops
 *   ('stop'), so the error reaches the user instead of five more billed copies.
 */
export function planEmptyLengthRecovery(
  result: Result<unknown>,
  model: Pick<Model, 'provider' | 'adapter' | 'maxTokens' | 'contextWindow' | 'reasoningEffort'>,
  outputCapIsDefault: boolean | undefined,
  recovery: EmptyLengthRecovery,
): 'continue' | 'stop' {
  if (result.success || result.error.details?.reason !== EMPTY_LENGTH_COMPLETION_REASON) return 'continue';
  if (model.provider === 'openrouter' && (!model.adapter || model.adapter === 'openai' || model.adapter === 'openai-responses')) {
    recovery.disableReasoning = true;
  }
  if (resolveModelAdapter(model.provider, model.adapter) !== 'anthropic') return 'continue';
  const raised = raisedCapAfterEmptyLength(result, model, outputCapIsDefault);
  if (raised !== undefined) {
    recovery.maxTokens = raised;
    return 'continue';
  }
  const lowered = LOWER_EFFORT_FOR_RECOVERY[recovery.reasoningEffort ?? model.reasoningEffort ?? ''];
  if (lowered) {
    recovery.reasoningEffort = lowered;
    return 'continue';
  }
  recovery.unchangedRetries = (recovery.unchangedRetries ?? 0) + 1;
  if (recovery.unchangedRetries < 2) return 'continue';
  recovery.exhausted = true;
  return 'stop';
}
