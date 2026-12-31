import {
  ANTIGRAVITY_CLI_URL, ANTIGRAVITY_MINIMUM_VERSION, ANTIGRAVITY_PLANS_URL, type AntigravityProblemCode,
} from '@/shared/types/model/antigravityProblems';
import { antigravitySuspension, type AntigravitySignInError } from './antigravitySignIn';

/**
 * Only FLUJO's fixed texts leave this module. The Antigravity CLI's own text
 * can hold account details (e-mail addresses, project numbers, request ids),
 * so it is read to pick a code and then dropped. Two exceptions: Google's
 * suspension sentence and appeal link, through `antigravitySuspension`, and
 * Google's own sentence for a refusal, through `googleAnswer`, which removes
 * those details.
 */

export interface AntigravityProblemDetail {
  /** The installed CLI version, for the texts about it. */
  version?: string;
  /** The effort levels the model offers, for `effort_unavailable`. */
  levels?: readonly string[];
  /** The effort level that was asked for, for `effort_unavailable`. */
  effort?: string;
  /** `model_unavailable` because the CLI does not know the name at all. */
  unknownModel?: boolean;
  /** `sign_in_required` after agy waited for a Google page it may have opened in a browser on this computer. */
  browserMayHaveOpened?: boolean;
  /** Google's own sentence, from `googleAnswer`. */
  answer?: string;
  /** When Google said the allowance starts anew, for `quota_exhausted`. */
  resetsAt?: number;
}

const RUNTIME_STATUS = 503;
const STATUS: Partial<Record<AntigravityProblemCode, number>> = {
  sign_in_required: 401,
  agy_missing: RUNTIME_STATUS, agy_outdated: RUNTIME_STATUS, agy_unsupported_major: RUNTIME_STATUS,
  agy_incompatible: RUNTIME_STATUS, agy_start_failed: RUNTIME_STATUS, agy_stopped: RUNTIME_STATUS,
  model_unavailable: 400, effort_unavailable: 400, request_rejected: 400, access_denied: 403,
  quota_exhausted: 429, rate_limited: 429,
};
const TRANSIENT: ReadonlySet<AntigravityProblemCode> = new Set<AntigravityProblemCode>([
  'agy_start_failed', 'agy_stopped', 'rate_limited', 'google_unavailable', 'network', 'protocol', 'memory_wait_expired', 'sign_in_in_progress',
]);

const MINUTE_MS = 60_000;

/** The first full minute from `at` on, as `usageLimitResetAt` reads it. */
const fullMinuteInUtc = (at: number): string =>
  `${new Date(Math.ceil(at / MINUTE_MS) * MINUTE_MS).toISOString().slice(0, 16).replace('T', ' at ')} UTC`;

const UPDATE_RANGE = `${ANTIGRAVITY_MINIMUM_VERSION} or newer in the 1.x series`;

function problemText(code: AntigravityProblemCode, detail: AntigravityProblemDetail): string {
  switch (code) {
    case 'agy_missing': return `Could not install the official Antigravity CLI. Check internet access and installation permissions, then retry, or install it from ${ANTIGRAVITY_CLI_URL}.`;
    case 'agy_outdated': return detail.version
      ? `Antigravity CLI ${detail.version} is too old for FLUJO. Run "agy update" to get ${UPDATE_RANGE}, then retry.`
      : `Update the official Antigravity CLI to a supported version (${UPDATE_RANGE}). Run "agy update", then retry.`;
    case 'agy_unsupported_major': return `Antigravity CLI ${detail.version ?? 'on this computer'} is newer than this FLUJO version supports (1.x from ${ANTIGRAVITY_MINIMUM_VERSION}). Update FLUJO, then retry.`;
    case 'agy_incompatible': return 'This Antigravity CLI does not support the required FLUJO integration. Update the CLI and FLUJO.';
    case 'agy_start_failed': return 'The official Antigravity CLI could not start. Repair its installation and retry.';
    case 'agy_stopped': return 'The Antigravity CLI stopped unexpectedly. FLUJO starts it again on the next run.';
    case 'sign_in_required': return `Antigravity is not signed in to Google on this computer.${detail.browserMayHaveOpened
      ? ' If a Google sign-in page opened in a browser on this computer by itself, close it.' : ''} Sign in under AI models → the model → Sign in with Google, or add a Gemini API key.`;
    case 'sign_in_not_approved': return 'Google sign-in was not approved. Start sign-in again.';
    case 'sign_in_expired': return 'The sign-in took too long. Start sign-in again.';
    case 'subscription_required': return `Google requires an eligible Antigravity plan for this account. See ${ANTIGRAVITY_PLANS_URL}`;
    case 'verification_required': return 'Google asks to verify this account or its eligibility for Antigravity. Complete that with Google, then sign in again.';
    case 'api_key_missing': return 'Could not resolve the selected Antigravity API key.';
    case 'api_key_rejected': return 'Google rejected this model\'s Gemini API key.';
    case 'model_unavailable': return detail.unknownModel
      ? 'The Antigravity CLI does not know this model. Reload the model list and choose a listed model.'
      : 'This Antigravity model is not available for this account or key. Reload the model list and choose a listed model.';
    case 'effort_unavailable': return detail.levels?.length
      ? `This Antigravity model has no "${detail.effort ?? 'selected'}" effort level. It offers ${detail.levels.join(', ')}. Choose one of them in the model settings.`
      : 'This Antigravity model has no effort levels. Clear the effort setting in the model settings.';
    case 'quota_exhausted': return `Google reports the Antigravity quota for this account or key is used up for now.${detail.resetsAt === undefined
      ? '' : ` It starts anew on ${fullMinuteInUtc(detail.resetsAt)}.`}`;
    case 'rate_limited': return 'Google kept refusing for too many requests; try again later.';
    case 'google_unavailable': return 'Google\'s Antigravity service had a problem. Try again.';
    case 'request_rejected': return 'Google refused this request as invalid. Retry; if Google refuses it again, choose another model.';
    case 'access_denied': return 'Google refused access for this account or key. Check it with Google, then retry.';
    case 'google_refused': return detail.answer ? 'Google\'s Antigravity service refused this request.' : 'Google\'s Antigravity service refused this request, for example because it is not offered in this country or for this account. Trying again may not help; check the account or key with Google.';
    case 'network': return 'Antigravity could not reach Google. Check the internet connection.';
    case 'protocol': return 'The Antigravity CLI sent something FLUJO could not read; it was restarted.';
    case 'agent_not_applied': return `Antigravity ${detail.version ?? 'on this computer'} does not keep to the limits FLUJO sets for it, so FLUJO sent it nothing. Update FLUJO. Until then, choose another AI model.`;
    case 'unbound_tool': return 'Antigravity CLI attempted an unbound native tool.';
    case 'memory_wait_expired': return 'This computer is short on memory for another Antigravity conversation; FLUJO waited and will try again on the next run.';
    case 'sign_in_in_progress': return 'Antigravity is signing in or out on this computer; FLUJO continues when it is done.';
  }
}

/** A problem with the Antigravity CLI, told in FLUJO's words. */
export class AntigravityProblem extends Error {
  readonly status: number;
  readonly transient: boolean;
  readonly levels?: readonly string[];
  constructor(readonly code: AntigravityProblemCode, detail: AntigravityProblemDetail = {}) {
    super(detail.answer ? `${problemText(code, detail)} Google's answer: "${detail.answer}"` : problemText(code, detail));
    this.name = 'AntigravityProblem';
    this.status = STATUS[code] ?? 502;
    this.transient = TRANSIENT.has(code);
    if (detail.levels) this.levels = [...detail.levels];
  }
}

export function antigravityProblem(code: AntigravityProblemCode, detail?: AntigravityProblemDetail): AntigravityProblem {
  return new AntigravityProblem(code, detail);
}

export function isAntigravityProblem(error: unknown): error is AntigravityProblem {
  return error instanceof AntigravityProblem;
}

export function antigravityAbortError(): Error {
  return Object.assign(new Error('Antigravity CLI run cancelled.'), { name: 'AbortError' });
}

/** A refusal or failure that must reach the person unchanged: FLUJO's own problem or PR 1's sign-in rule. */
export type AntigravityFailure = AntigravityProblem | AntigravitySignInError;

const RUNTIME_CODES: Readonly<Record<string, AntigravityProblemCode>> = {
  AGY_MISSING: 'agy_missing', AGY_OUTDATED: 'agy_outdated', AGY_UNSUPPORTED_MAJOR: 'agy_unsupported_major',
  AGY_INCOMPATIBLE: 'agy_incompatible', AGY_START_FAILED: 'agy_start_failed',
};

/** `bin/antigravity-runtime.cjs` marks its failures with a fixed code and, when known, the version. */
export function runtimeProblem(error: unknown): AntigravityProblem {
  const marked = error as { code?: unknown; version?: unknown } | undefined;
  const code = RUNTIME_CODES[String(marked?.code ?? '')] ?? 'agy_start_failed';
  const version = typeof marked?.version === 'string' && /^\d+\.\d+\.\d+$/.test(marked.version) ? marked.version : undefined;
  return antigravityProblem(code, version ? { version } : {});
}

const MAX_ANSWER_CHARS = 300;

/**
 * Google's own sentence in a notice of the CLI, without what can name the
 * account: e-mail addresses, web addresses, projects and long ids.
 */
export function googleAnswer(text: string): string | undefined {
  const sentence = /\bMessage: ([\s\S]*?)(?:, (?:Status|Details): |$)/.exec(text)?.[1]
    ?? /\(code \d{3}\): ([\s\S]+)$/.exec(text)?.[1]
    ?? /executor error: ([\s\S]+)$/.exec(text)?.[1]
    ?? /^\s*⚠ ([\s\S]+)$/.exec(text)?.[1];
  const clean = sentence
    ?.replace(/[^\s"'<>]+@[^\s"'<>]+/g, '…')
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, '…')
    .replace(/\b(projects?)([\s/:=#"']+)(?=[\w-]*\d)[\w-]+/gi, '$1$2…')
    .replace(/\b(?=[\w-]*\d)[\w-]{20,}\b|\b\d{9,}\b/g, '…')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    .trim();
  if (!clean) return undefined;
  return clean.length > MAX_ANSWER_CHARS ? `${clean.slice(0, MAX_ANSWER_CHARS)}…` : clean;
}

/** The CLI says the same thing in several ways: "Individual quota reached", "You have exhausted your quota on this model". */
const USED_UP = /\bQUOTA_EXHAUSTED\b|exceeded your current quota|\bquota reached\b|exhausted your quota/i;
const DURATION_UNIT_MS: Readonly<Record<string, number>> = { d: 86_400_000, h: 3_600_000, m: MINUTE_MS, s: 1_000 };

/** "Resets in 50m9s.": when the allowance starts anew. */
function quotaResetsAt(text: string): number | undefined {
  const duration = /\bresets in ((?:\d+(?:\.\d+)?[dhms] ?)+)/i.exec(text)?.[1];
  if (!duration) return undefined;
  return Date.now() + [...duration.matchAll(/([\d.]+)([dhms])/gi)]
    .reduce((sum, [, count, unit]) => sum + Number(count) * DURATION_UNIT_MS[unit.toLowerCase()], 0);
}

const VERIFICATION = /\bverify\b|verification|eligib|\bphone\b|device.?qr/i;
/** agy's own words when it waited for a browser sign-in that did not come. */
const BROWSER_SIGN_IN_WAIT = /timed out waiting for authentication|Sign-in timed out|couldn't open a web browser|couldn't complete sign-in/i;

/** A Google sign-in address anywhere in `text`, told by its parsed host name. */
export function mentionsGoogleSignIn(text: string): boolean {
  for (const candidate of text.match(/https:\/\/[^\s"'<>]+/g) ?? []) {
    try {
      if (new URL(candidate).hostname === 'accounts.google.com') return true;
    } catch {
      // Not an address.
    }
  }
  return false;
}

/** A key profile never signs in: lost authentication there means the key did not reach agy or was refused. */
function notAuthenticated(account: boolean, keyCode: AntigravityProblemCode): AntigravityProblem {
  return antigravityProblem(account ? 'sign_in_required' : keyCode);
}

/**
 * A text the CLI wrote (an agent notice in the answer stream, an error
 * message, sign-in output), as a problem. Google suspending the account comes
 * first, so FLUJO always learns of it. Only an outage of Google's service
 * counts as temporary; a notice FLUJO does not know is `fallback`.
 */
export function antigravityTextProblem(text: string, account: boolean, fallback: AntigravityProblemCode = 'google_refused'): AntigravityFailure {
  const refused = (code: AntigravityProblemCode) => antigravityProblem(code, { answer: googleAnswer(text) });
  const suspended = antigravitySuspension(text, account);
  if (suspended) return suspended;
  if (/\bAPI_KEY_INVALID\b|API key not valid/i.test(text)) return antigravityProblem('api_key_rejected');
  if (/\bSUBSCRIPTION_REQUIRED\b/.test(text)) return antigravityProblem('subscription_required');
  if (USED_UP.test(text)) return antigravityProblem('quota_exhausted', { resetsAt: quotaResetsAt(text) });
  if (/\bRATE_LIMIT_EXCEEDED\b|\bError 429\b|RESOURCE_EXHAUSTED/.test(text)) return antigravityProblem('rate_limited');
  if (/\bError 404\b|\bNOT_FOUND\b/.test(text)) return antigravityProblem('model_unavailable');
  if (/\bAuthentication required\b|No browser is available here/i.test(text)) return notAuthenticated(account, 'api_key_missing');
  if (/\bError 401\b|\bUNAUTHENTICATED\b/.test(text)) return notAuthenticated(account, 'api_key_rejected');
  if (VERIFICATION.test(text)) return antigravityProblem('verification_required');
  // Google answers 400 FAILED_PRECONDITION when it does not serve this place or account (country, plan, billing).
  if (/\bFAILED_PRECONDITION\b/.test(text)) return refused('google_refused');
  if (/\bError 400\b|\bINVALID_ARGUMENT\b/.test(text)) return refused('request_rejected');
  if (/\bError 403\b|\bPERMISSION_DENIED\b|\bSERVICE_DISABLED\b/.test(text)) return refused('access_denied');
  if (/\bError 5\d\d\b|\bUNAVAILABLE\b|\bINTERNAL\b|\bDEADLINE_EXCEEDED\b/.test(text)) return refused('google_unavailable');
  if (/network issue connecting to the server/i.test(text)) return antigravityProblem('network');
  if (/failed to construct executor/i.test(text)) return antigravityProblem('agy_incompatible');
  return fallback === 'google_refused' ? refused(fallback) : antigravityProblem(fallback);
}

/** agy reports upstream failures as an answer chunk starting with a warning sign, after optional newlines. */
export function isAgentNotice(text: string): boolean {
  return /^[\r\n]*⚠ /.test(text);
}

interface RpcErrorLike { code: number; message: string }

export function rpcError(error: unknown): RpcErrorLike | undefined {
  const value = error as { code?: unknown; message?: unknown } | undefined;
  return value && typeof value.code === 'number' && typeof value.message === 'string'
    ? { code: value.code, message: value.message } : undefined;
}

/** `authenticate` failed. For the account this usually means nobody signed in to Google yet. */
export function authenticateProblem(error: unknown, account: boolean): AntigravityFailure {
  const rpc = rpcError(error);
  if (!rpc) return antigravityProblem('agy_start_failed');
  if (account && (rpc.code === -32000 || /^No browser is available here/.test(rpc.message) || mentionsGoogleSignIn(rpc.message)
    || BROWSER_SIGN_IN_WAIT.test(rpc.message))) {
    const suspended = antigravitySuspension(rpc.message, true);
    return suspended ?? antigravityProblem('sign_in_required');
  }
  if (!account && (rpc.code === -32000 || /GEMINI_API_KEY is not set/.test(rpc.message))) return antigravityProblem('api_key_missing');
  return antigravityTextProblem(rpc.message, account, 'agy_start_failed');
}

/** `session/set_config_option` refused a model or an effort level. */
export function selectionProblem(error: unknown, effort: string | undefined, levels: readonly string[], account: boolean): AntigravityFailure {
  const rpc = rpcError(error);
  if (rpc && /^Unknown model ID\b/.test(rpc.message)) return antigravityProblem('model_unavailable', { unknownModel: true });
  if (rpc && /^Thinking level\b.*\bis not offered\b/.test(rpc.message)) return antigravityProblem('effort_unavailable', { effort, levels });
  return rpc && rpc.code === -32000 ? notAuthenticated(account, 'agy_stopped') : antigravityProblem('agy_incompatible');
}

/** Any other request failed: sign-in loss and suspension are told as such; the rest is FLUJO's `fallback`. */
export function requestProblem(error: unknown, account: boolean, fallback: AntigravityProblemCode): AntigravityFailure {
  if (isAntigravityProblem(error)) return error;
  const rpc = rpcError(error);
  if (!rpc) return antigravityProblem(fallback);
  // A key profile's agy lost the key it started with: FLUJO starts it again for the next turn.
  if (rpc.code === -32000 && /Authentication required/i.test(rpc.message)) return notAuthenticated(account, 'agy_stopped');
  return antigravitySuspension(rpc.message, account) ?? antigravityProblem(fallback);
}
