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
  'google_unavailable', 'network', 'protocol', 'agent_not_applied', 'unbound_tool', 'memory_wait_expired',
  'sign_in_in_progress',
] as const;

export type AntigravityProblemCode = typeof ANTIGRAVITY_PROBLEM_CODES[number];

export function isAntigravityProblemCode(value: unknown): value is AntigravityProblemCode {
  return typeof value === 'string' && (ANTIGRAVITY_PROBLEM_CODES as readonly string[]).includes(value);
}
