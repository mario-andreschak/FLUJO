import type { AntigravityProblemCode } from '@/shared/types/model/antigravityProblems';

const SIGN_IN_REQUIRED = 'Antigravity is not signed in to Google on this computer. Sign in under AI Setup → the model → '
  + 'Sign in with Google, or add a Gemini API key.';

const PROBLEMS: Readonly<Record<AntigravityProblemCode, { text: (detail: ProblemDetail) => string; transient: boolean; status: number }>> = {
  agy_missing: { text: () => 'The Antigravity CLI is not installed on this computer, and FLUJO could not install it.', transient: false, status: 503 },
  agy_outdated: {
    text: detail => `${detail.version ? `Antigravity CLI ${detail.version}` : 'This Antigravity CLI'} is too old for FLUJO. `
      + 'Run "agy update" to get 1.5.22 or newer, then try again.',
    transient: false,
    status: 503,
  },
  agy_unsupported_major: { text: () => 'This Antigravity CLI is newer than FLUJO supports. Update FLUJO.', transient: false, status: 503 },
  agy_incompatible: { text: () => 'This Antigravity CLI does not support the required FLUJO integration. Update the CLI and FLUJO.', transient: false, status: 503 },
  agy_start_failed: { text: () => 'The Antigravity CLI did not start in time. Try again.', transient: true, status: 503 },
  agy_stopped: { text: () => 'The Antigravity CLI stopped unexpectedly. FLUJO starts it again on the next run.', transient: true, status: 503 },
  sign_in_required: { text: () => SIGN_IN_REQUIRED, transient: false, status: 401 },
  sign_in_not_approved: { text: () => 'Google sign-in was not approved. Start sign-in again.', transient: false, status: 502 },
  sign_in_expired: { text: () => 'The sign-in took too long. Start sign-in again.', transient: false, status: 502 },
  subscription_required: { text: () => 'Google requires an eligible Antigravity plan for this account. See https://antigravity.google/docs/plans/', transient: false, status: 502 },
  verification_required: { text: () => 'Google asks to verify this account or its eligibility before Antigravity can use it. Complete that in the official Antigravity CLI, then try again.', transient: false, status: 502 },
  api_key_missing: { text: () => 'Could not resolve the selected Antigravity API key.', transient: false, status: 502 },
  api_key_rejected: { text: () => 'Google rejected this model\'s Gemini API key.', transient: false, status: 502 },
  model_unavailable: { text: () => 'This Antigravity model is not available for this account or key. Reload the model list and choose a listed model.', transient: false, status: 400 },
  effort_unavailable: {
    text: detail => `This Antigravity model does not offer this effort level.${detail.levels?.length ? ` It offers ${detail.levels.join(', ')}.` : ''} Choose one of them in the model settings.`,
    transient: false,
    status: 400,
  },
  quota_exhausted: { text: () => 'Google reports the Antigravity quota for this account or key is used up for now.', transient: false, status: 429 },
  rate_limited: { text: () => 'Google kept refusing for too many requests; try again later.', transient: false, status: 429 },
  google_unavailable: { text: () => 'Google\'s Antigravity service had a problem. Try again.', transient: true, status: 502 },
  network: { text: () => 'Antigravity could not reach Google. Check the internet connection.', transient: true, status: 502 },
  protocol: { text: () => 'The Antigravity CLI sent something FLUJO could not read; it was restarted.', transient: true, status: 502 },
  agent_not_applied: { text: () => 'The Antigravity CLI did not apply FLUJO\'s private agent, so FLUJO stopped before sending anything. Update FLUJO.', transient: false, status: 502 },
  unbound_tool: { text: () => 'Antigravity CLI attempted an unbound native tool.', transient: false, status: 502 },
  memory_wait_expired: { text: () => 'This computer is short on memory for another Antigravity conversation; FLUJO waited and will try again on the next run.', transient: true, status: 503 },
  sign_in_in_progress: { text: () => 'Antigravity is signing in or out on this computer; FLUJO continues when it is done.', transient: true, status: 503 },
};

interface ProblemDetail { version?: string; levels?: string[] }

/** A fixed FLUJO explanation of an Antigravity failure. Nothing the CLI printed is in it. */
export class AntigravityProblem extends Error {
  readonly code: AntigravityProblemCode;
  readonly transient: boolean;
  readonly status: number;
  constructor(code: AntigravityProblemCode, detail: ProblemDetail = {}) {
    const problem = PROBLEMS[code];
    super(problem.text(detail));
    this.name = 'AntigravityProblem';
    this.code = code;
    this.transient = problem.transient;
    this.status = problem.status;
  }
}

export function antigravityProblem(code: AntigravityProblemCode, detail?: ProblemDetail): AntigravityProblem {
  return new AntigravityProblem(code, detail);
}

export function isAntigravityProblem(error: unknown): error is AntigravityProblem {
  return error instanceof AntigravityProblem;
}
