import { hasExecutionExtensionContext } from '@/backend/execution/extensions';
import { HostAccessRequiredError } from '@/backend/services/accounts/hostAccess';
import { isAntigravityProblem } from '@/backend/services/model/adapters/antigravityAcpErrors';
import { isAntigravitySignInFlowError } from '@/backend/services/model/adapters/antigravityAcpSignIn';
import { isAntigravitySignInError } from '@/backend/services/model/adapters/antigravitySignIn';
import { HOSTED_CUSTOMER_REFUSED, hostedCustomerModelRefusal } from '@/backend/services/security/hostedCustomer';
import { createLogger } from '@/utils/logger';
import { refusalOf } from '@/shared/refusal';

const log = createLogger('app/api/model/antigravity');

/** Answers of the sign-in routes are for this person only and never stored on the way. */
export function signInReply(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { 'Cache-Control': 'private, no-store' } });
}

/** Signing in or out is the person's own action on this computer; a flow running inside an execution extension never does it. */
export function refusedInsideExtension(): Response | undefined {
  return hasExecutionExtensionContext()
    ? signInReply({ error: 'Antigravity sign-in is not available from here. Use AI models in FLUJO.', code: 'execution_extension' }, 403)
    : undefined;
}

/** A hosted FLUJO never runs Antigravity, so it never starts agy to sign it in either. */
export function refusedOnHostedCustomer(): Response | undefined {
  const refusal = hostedCustomerModelRefusal({ provider: 'antigravity-cli', adapter: 'antigravity-cli' });
  return refusal ? signInReply({ error: refusal, code: HOSTED_CUSTOMER_REFUSED }, 403) : undefined;
}

/** FLUJO's own text and code for a refused or failed sign-in. Nothing agy printed ever goes into an answer. */
export function signInFailure(error: unknown): Response {
  if (isAntigravityProblem(error) || isAntigravitySignInFlowError(error) || isAntigravitySignInError(error)
    || error instanceof HostAccessRequiredError) {
    return signInReply(refusalOf(error), error.status);
  }
  log.warn('An Antigravity sign-in request failed unexpectedly.');
  return signInReply({ error: 'Antigravity sign-in did not work. Try again.' }, 500);
}
