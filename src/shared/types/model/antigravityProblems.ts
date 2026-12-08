/** Why an Antigravity run, model list, sign-in or sign-out did not work. The UI decides what to offer from the code. */
export const ANTIGRAVITY_PROBLEM_CODES = [
  'agy_missing', 'agy_outdated', 'agy_unsupported_major', 'agy_incompatible', 'agy_start_failed', 'agy_stopped',
  'sign_in_required', 'sign_in_not_approved', 'sign_in_expired', 'subscription_required', 'verification_required',
  'api_key_missing', 'api_key_rejected', 'model_unavailable', 'effort_unavailable', 'quota_exhausted', 'rate_limited',
  'google_unavailable', 'network', 'protocol', 'agent_not_applied', 'unbound_tool', 'memory_wait_expired',
  'sign_in_in_progress',
] as const;
export type AntigravityProblemCode = typeof ANTIGRAVITY_PROBLEM_CODES[number];
