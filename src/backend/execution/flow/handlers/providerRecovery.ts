import { fallbackReason } from '@/backend/services/model/adapters/fallbackAdapter';
import { markAway } from '@/backend/services/model/awayModels';
import type { Model } from '@/shared/types/model';
import { createLogger } from '@/utils/logger';
import type { ExecutionError, Result } from '../errors';
import { extractRetryErrorFacts, planAutomaticRetry, usageLimitResetAt, type AutomaticRetryPlan } from '../retryAfter';
import type { GenerateCompletionOptions } from './modelCompletionContract';

const log = createLogger('backend/execution/flow/handlers/providerRecovery');

type FailedAttempt = Extract<Result<never>, { success: false }>;

export const mayLeaveToStandIn = (opts: GenerateCompletionOptions | undefined): boolean =>
  Boolean(opts?.modelCatalogAdmission?.hasStandIn && opts.leaveToStandIn);

/** This AI cannot answer now and another one may: the step is prepared again for that one instead of waiting. */
export function leftToStandIn(model: Model, opts: GenerateCompletionOptions | undefined, error: ExecutionError): FailedAttempt | undefined {
  const isSignedOut = extractRetryErrorFacts(error).status === 401;
  if (!mayLeaveToStandIn(opts) || !(isSignedOut || fallbackReason(error))) return undefined;
  markAway(model, planAutomaticRetry(error)?.retryAt ?? usageLimitResetAt(error.message));
  return { success: false, error: { ...error, details: { ...error.details, leftToStandIn: true } } };
}

/** The wait goes on whatever the listener does. */
export function tellAboutRetry(
  opts: GenerateCompletionOptions | undefined,
  plan: AutomaticRetryPlan,
  error: ExecutionError,
  { attempt, waitingSince }: { attempt: number; waitingSince: number },
): void {
  try {
    opts?.onRecoveryRetry?.({
      attempt,
      waitingSince,
      retryAt: plan.retryAt,
      failure: {
        category: plan.reason === 'session_limit' ? 'rate_limit' : 'provider_failure',
        message: error.message,
        code: plan.code,
        status: plan.status,
        retryable: true,
      },
    });
  } catch (cause) {
    log.warn('recovery:retry observer failed; continuing with the wait', { error: cause });
  }
}
