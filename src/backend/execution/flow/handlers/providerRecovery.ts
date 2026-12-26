import { fallbackReason } from '@/backend/services/model/adapters/fallbackAdapter';
import { leaveHarnessRequestToStandIn } from '@/backend/services/harness/executionScope';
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

/** Its plan is used up, its provider does not answer or it is signed out: another AI may answer. */
export const cannotAnswerNow = (error: unknown): boolean => extractRetryErrorFacts(error).status === 401 || fallbackReason(error) !== undefined;

/** When this AI may answer again, as far as its provider said so. */
export const answersAgainAt = (error: unknown): number | undefined =>
  planAutomaticRetry(error)?.retryAt ?? usageLimitResetAt(extractRetryErrorFacts(error).message);

/** This AI cannot answer now and another one may: the step is prepared again for that one instead of waiting. */
export function leftToStandIn(model: Model, opts: GenerateCompletionOptions | undefined, error: ExecutionError): FailedAttempt | undefined {
  if (!mayLeaveToStandIn(opts) || !cannotAnswerNow(error)) return undefined;
  markAway(model, answersAgainAt(error));
  leaveHarnessRequestToStandIn(model);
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
