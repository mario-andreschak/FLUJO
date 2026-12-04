import type { ExecutionError, Result } from '../errors';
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
