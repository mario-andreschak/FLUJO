import type { TranslationValues, Translator } from '@/frontend/i18n/core';
import type { TranslationKey } from '@/frontend/i18n/messages';
import {
  ANTIGRAVITY_CLI_URL,
  ANTIGRAVITY_MINIMUM_VERSION,
  ANTIGRAVITY_PLANS_URL,
  antigravityAppealLink,
  type AntigravityProblemCode,
} from '@/shared/types/model/antigravityProblems';

/** A reason FLUJO gave for the computer's Antigravity sign-in: its code and the server's text. */
export interface AntigravityPanelProblem { code?: string; message?: string }

/** FLUJO's words for a reason, in every language. `link` is the address that fills the text's `{link}`. */
export interface AntigravityProblemWords { key: TranslationKey; values: TranslationValues; link?: string }

/** What can go wrong with every AI, so it is told in the same words as for the others. */
const LIKE_ANY_AI = {
  api_key_missing: 'authentication', api_key_rejected: 'authentication', access_denied: 'authorization', google_refused: 'authorization',
  quota_exhausted: 'rate_limit', rate_limited: 'rate_limit', google_unavailable: 'provider', protocol: 'provider', unbound_tool: 'provider',
  agy_stopped: 'provider', request_rejected: 'validation', network: 'network',
} as const satisfies Partial<Record<AntigravityProblemCode, string>>;

const OF_ANTIGRAVITY: Record<Exclude<AntigravityProblemCode, keyof typeof LIKE_ANY_AI>, TranslationKey> = {
  sign_in_required: 'models.antigravitySignIn.notSignedIn',
  sign_in_not_approved: 'models.antigravitySignIn.problem.notApproved',
  sign_in_expired: 'models.antigravitySignIn.problem.expired',
  subscription_required: 'models.antigravitySignIn.problem.subscriptionRequired',
  verification_required: 'models.antigravitySignIn.problem.verificationRequired',
  sign_in_in_progress: 'models.antigravitySignIn.problem.inProgress',
  agy_missing: 'models.antigravitySignIn.problem.agyMissing',
  agy_outdated: 'models.antigravitySignIn.problem.agyOutdated',
  agy_unsupported_major: 'models.antigravitySignIn.problem.agyNewerMajor',
  agy_incompatible: 'models.antigravitySignIn.problem.agyIncompatible',
  agent_not_applied: 'models.antigravitySignIn.problem.agentNotApplied',
  agy_start_failed: 'models.antigravitySignIn.problem.agyStartFailed',
  model_unavailable: 'models.antigravitySignIn.problem.modelUnavailable',
  effort_unavailable: 'models.antigravitySignIn.problem.effortUnavailable',
  memory_wait_expired: 'models.antigravitySignIn.problem.memoryWait',
};

const KEYS = new Map<string, TranslationKey>([
  ...Object.entries(OF_ANTIGRAVITY),
  ['sign_in_attempt_ended', 'models.antigravitySignIn.problem.attemptEnded'],
  ['sign_in_code_invalid', 'models.antigravitySignIn.problem.codeInvalid'],
  ['sign_in_not_finished', 'models.antigravitySignIn.problem.notFinished'],
  ['antigravity_sign_in_one_person', 'models.antigravitySignIn.problem.onePerson'],
  ['antigravity_sign_in_suspended', 'models.antigravitySignIn.problem.suspended'],
  ['HOST_ACCESS_REQUIRED', 'models.antigravitySignIn.problem.hostAccess'],
  ['execution_extension', 'models.antigravitySignIn.problem.extension'],
]);

function linkOf(code: string, message: string): string | undefined {
  if (code === 'agy_missing') return ANTIGRAVITY_CLI_URL;
  if (code === 'subscription_required') return ANTIGRAVITY_PLANS_URL;
  if (code === 'antigravity_sign_in_suspended') return antigravityAppealLink(message);
  return undefined;
}

/** FLUJO's own words for `problem`, or `undefined` when only the server's text describes it. */
export function antigravityProblemWords({ code, message = '' }: AntigravityPanelProblem): AntigravityProblemWords | undefined {
  const key = code === undefined ? undefined : KEYS.get(code);
  if (code === undefined || key === undefined) return undefined;
  return { key, values: { minimum: ANTIGRAVITY_MINIMUM_VERSION }, link: linkOf(code, message) };
}

/** The same as one sentence, for a place that shows no links of its own. */
export function antigravitySays(problem: AntigravityPanelProblem, t: Translator): string | undefined {
  const words = antigravityProblemWords(problem);
  return words && t(words.key, { ...words.values, link: words.link ?? '' });
}

/** A sentence for everything that stops a run of Antigravity. */
export function antigravityRunSays(problem: AntigravityPanelProblem, t: Translator): string | undefined {
  const { code = '' } = problem;
  return antigravitySays(problem, t) ?? (code in LIKE_ANY_AI ? t(`chat.card.error.${LIKE_ANY_AI[code as keyof typeof LIKE_ANY_AI]}`) : undefined);
}
