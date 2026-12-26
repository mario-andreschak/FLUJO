import { fallbackReason } from '@/backend/services/model/adapters/fallbackAdapter';
import { whenBack } from '@/backend/services/fleet/whenBack';
import { leaveHarnessRequestToStandIn } from '@/backend/services/harness/executionScope';
import { markAway } from '@/backend/services/model/awayModels';
import type { FleetErrorText } from '@/shared/fleetModels';
import type { Model } from '@/shared/types/model';
import { createLogger } from '@/utils/logger';
import type { ExecutionError, Result } from '../errors';
import { extractRetryErrorFacts, planAutomaticRetry, usageLimitResetAt, type AutomaticRetryPlan } from '../retryAfter';
import type { GenerateCompletionOptions } from './modelCompletionContract';

const log = createLogger('backend/execution/flow/handlers/providerRecovery');

type FailedAttempt = Extract<Result<never>, { success: false }>;

const fleetErrorOf = ({ details }: ExecutionError): FleetErrorText | undefined => details?.fleet as FleetErrorText | undefined;

/** The AI runs on another machine: asked again as soon as that one answers. */
export const whenItsMachineIsBack = (error: ExecutionError) => whenBack(fleetErrorOf(error)?.machineId);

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
        fleet: fleetErrorOf(error),
      },
    });
  } catch (cause) {
    log.warn('recovery:retry observer failed; continuing with the wait', { error: cause });
  }
}
