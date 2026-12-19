/**
 * Why an Antigravity CLI run, model list or sign-in could not go ahead. The
 * backend sends one of these codes with a fixed FLUJO text; the setup screens
 * use the code to offer the right next step (for example "Sign in with Google"
 * for `sign_in_required`).
 */
export const ANTIGRAVITY_PROBLEM_CODES = [
  'agy_missing', 'agy_outdated', 'agy_unsupported_major', 'agy_incompatible', 'agy_start_failed', 'agy_stopped',
  'sign_in_required', 'sign_in_not_approved', 'sign_in_expired', 'subscription_required', 'verification_required',
  'api_key_missing', 'api_key_rejected', 'model_unavailable', 'effort_unavailable', 'quota_exhausted', 'rate_limited',
  'google_unavailable', 'request_rejected', 'access_denied', 'google_refused', 'network', 'protocol', 'agent_not_applied',
  'unbound_tool', 'memory_wait_expired', 'sign_in_in_progress',
] as const;

export type AntigravityProblemCode = typeof ANTIGRAVITY_PROBLEM_CODES[number];

/**
 * The `model:status` kind of a run that goes on in a new Antigravity session
 * after an error: state `restarting` while it waits, `started` once it runs.
 */
export const ANTIGRAVITY_RESTART_STATUS = 'antigravity_restart';

/** The oldest agy FLUJO runs; newer 1.x releases work too. */
export const ANTIGRAVITY_MINIMUM_VERSION = '1.5.22';

/** Google's pages that FLUJO's texts point to. */
export const ANTIGRAVITY_PLANS_URL = 'https://antigravity.google/docs/plans/';
export const ANTIGRAVITY_CLI_URL = 'https://antigravity.google/cli';
/** The appeal form Google names in its suspension answer and on the CLI's issue tracker. */
export const ANTIGRAVITY_APPEAL_FORM = 'https://forms.gle/hGzM9MEUv2azZsrb9';

const APPEAL_LINK = /https:\/\/forms\.gle\/[A-Za-z0-9]{8,40}\b/;

/** The appeal address Google named in `text`, or its usual appeal form. */
export function antigravityAppealLink(text: string): string {
  return APPEAL_LINK.exec(text)?.[0] ?? ANTIGRAVITY_APPEAL_FORM;
}
