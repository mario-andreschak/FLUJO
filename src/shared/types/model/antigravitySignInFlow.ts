import { propertyOf } from '@/shared/utils/records';
import { ANTIGRAVITY_PROBLEM_CODES, type AntigravityProblemCode } from './antigravityProblems';

/**
 * Signing Antigravity on this computer in to Google, and out again, from
 * FLUJO (#1478). FLUJO starts Google's own `agy acp --login`, shows the Google
 * link it prints, and hands the code the person pastes back to it. Sign-out
 * uses agy's own logout. FLUJO never sees or keeps the Google sign-in itself.
 *
 * Routes: POST /api/model/antigravity/sign-in, POST and DELETE
 * /api/model/antigravity/sign-in/<attemptId>, POST /api/model/antigravity/sign-out.
 */

/** A sign-in attempt ends by itself this long after it started. */
export const ANTIGRAVITY_SIGN_IN_ATTEMPT_MS = 5 * 60_000;

/** The largest body the finish request accepts; it carries only the pasted code. */
export const ANTIGRAVITY_SIGN_IN_FINISH_MAX_BYTES = 4096;

/**
 * `code`: Google's page shows a code the person pastes into FLUJO.
 * `loopback`: Google sends the browser back to agy on the computer running
 * FLUJO, so the link must be opened in a browser there; there is no code.
 */
export type AntigravitySignInMode = 'code' | 'loopback';

/**
 * POST /api/model/antigravity/sign-in. `expiresInMs` is the time the link has
 * left when the answer leaves the server, so the browser's clock does not matter.
 */
export type AntigravitySignInStart =
  | { state: 'link'; attemptId: string; url: string; mode: AntigravitySignInMode; expiresInMs: number }
  | { state: 'signed_in' };

/** POST /api/model/antigravity/sign-in/<attemptId> with `{ code? }` */
export interface AntigravitySignInFinish { state: 'signed_in' }

/** DELETE /api/model/antigravity/sign-in/<attemptId> */
export interface AntigravitySignInCancel { state: 'cancelled' }

/** POST /api/model/antigravity/sign-out */
export interface AntigravitySignOut { state: 'signed_out' }

/** Reasons only the sign-in routes give, next to the Antigravity problem codes. */
export const ANTIGRAVITY_SIGN_IN_FLOW_CODES = ['sign_in_code_invalid', 'sign_in_attempt_ended', 'sign_in_not_finished'] as const;
export type AntigravitySignInFlowCode = typeof ANTIGRAVITY_SIGN_IN_FLOW_CODES[number];

/** A refused sign-in, model list or run on the computer's Google sign-in: what FLUJO said, and its code. */
export interface AntigravityProblemReply {
  code: AntigravityProblemCode | AntigravitySignInFlowCode | `antigravity_sign_in_${string}` | 'HOST_ACCESS_REQUIRED';
  message: string;
}

const KNOWN_CODES: ReadonlySet<string> = new Set<string>([...ANTIGRAVITY_PROBLEM_CODES, ...ANTIGRAVITY_SIGN_IN_FLOW_CODES, 'HOST_ACCESS_REQUIRED']);

/**
 * FLUJO's explanation from a failed request about the computer's Antigravity
 * sign-in, or `undefined` for any other failure (network, unexpected answer).
 * The error is the frontend service's, whose `data` holds the server's answer.
 */
export function antigravityProblemReply(error: unknown): AntigravityProblemReply | undefined {
  const code = propertyOf(propertyOf(error, 'data'), 'code') ?? propertyOf(error, 'code');
  if (typeof code !== 'string' || !(error instanceof Error) || !error.message) return undefined;
  if (!KNOWN_CODES.has(code) && !code.startsWith('antigravity_sign_in_')) return undefined;
  return { code: code as AntigravityProblemReply['code'], message: error.message };
}
