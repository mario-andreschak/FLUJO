import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { propertyOf } from '@/shared/utils/records';
import { assertHostAccess } from '@/backend/services/accounts/hostAccess';
import {
  ANTIGRAVITY_SIGN_IN_ATTEMPT_MS,
  type AntigravitySignInCancel,
  type AntigravitySignInFinish,
  type AntigravitySignInFlowCode,
  type AntigravitySignInMode,
  type AntigravitySignInStart,
  type AntigravitySignOut,
} from '@/shared/types/model/antigravitySignInFlow';
import { spawnAgy, type AgyChild } from './antigravityAcpConnection';
import { antigravityProblem, isAntigravityProblem } from './antigravityAcpErrors';
import { reopenAntigravityProfile, resetAntigravityProfile, withAntigravityConnection } from './antigravityAcpPool';
import { antigravityAccountProfile, type AntigravityProfile } from './antigravityAcpProfile';
import { antigravitySuspension, assertAntigravitySignInHolder, isAntigravitySignInError } from './antigravitySignIn';
import { oneAfterTheOther } from '@/utils/oneAfterTheOther';

/**
 * Signing Antigravity on this computer in to Google, and out again (#1478).
 *
 * agy owns the sign-in. FLUJO starts Google's own `agy acp --login`, shows the
 * Google link it prints once the link passes strict checks, and hands the code
 * the person pastes to agy's input exactly once. FLUJO never opens a browser,
 * never contacts Google, never reads what agy stores, and never logs or keeps
 * the link, the code or anything agy prints. Sign-out is agy's own ACP
 * `logout`. Only the person the sign-in belongs to may do either, and only
 * with host access, because both start agy on this computer.
 *
 * While an attempt or a sign-out runs, the account profile is reset: new
 * account turns wait and agy's long-running process is stopped, because a
 * login and that process on one profile at once were never tested. The
 * attempt reopens the profile however it ends.
 */

const log = createLogger('backend/services/model/adapters/antigravityAcpSignIn');

/** agy prints Google's link within this long after it starts, or the attempt stops. */
const LINK_WAIT_MS = 90_000;
/** Once the person finished at Google, agy completes the sign-in within this long. */
const FINISH_WAIT_MS = 60_000;
/** agy's last lines can still arrive just after it exited. */
const OUTPUT_DRAIN_MS = 2_000;
/** A stopped agy exits within this long; otherwise the attempt ends without waiting for it. */
const STOP_WAIT_MS = 15_000;
/** What FLUJO keeps of agy's output, only to recognise why a sign-in failed. */
const OUTPUT_KEPT_CHARS = 16 * 1024;
const LINE_KEPT_CHARS = 8 * 1024;
const MAX_ADDRESS_CHARS = 16 * 1024;
const MAX_STATE_CHARS = 512;

/** Where Google sends the person in `code` mode: Antigravity's page that shows the code. */
const CODE_REDIRECT_URI = 'https://antigravity.google/oauth-callback';
const LOOPBACK_REDIRECT = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/$/;
const LINK_CANDIDATE = /https:\/\/accounts\.google\.com\/\S*/;
const PLAIN_CODE = /^[\w./~-]{1,2048}$/;

const FLOW_ERRORS: Readonly<Record<AntigravitySignInFlowCode, { status: number; message: string }>> = {
  sign_in_code_invalid: { status: 400, message: 'Paste the code from the Antigravity page, or the full address of that page.' },
  sign_in_attempt_ended: { status: 404, message: 'This sign-in has ended. Start sign-in again.' },
  sign_in_not_finished: {
    status: 409,
    message: 'Google sign-in is not finished yet. Paste the code from the Antigravity page, or finish in the browser '
      + 'on the computer running FLUJO, then choose Finish sign-in again.',
  },
};

/** A sign-in request FLUJO cannot act on. The message says what to do. */
export class AntigravitySignInFlowError extends Error {
  readonly status: number;
  constructor(readonly code: AntigravitySignInFlowCode) {
    super(FLOW_ERRORS[code].message);
    this.name = 'AntigravitySignInFlowError';
    this.status = FLOW_ERRORS[code].status;
  }
}

export function isAntigravitySignInFlowError(error: unknown): error is AntigravitySignInFlowError {
  return error instanceof AntigravitySignInFlowError;
}

// ---------------------------------------------------------------------------
// Google's link and the person's answer
// ---------------------------------------------------------------------------

interface GoogleLink {
  readonly url: string;
  readonly mode: AntigravitySignInMode;
  readonly state: string;
  readonly redirectUri: string;
}

function parseAddress(text: string): URL | undefined {
  try {
    return new URL(text);
  } catch {
    return undefined;
  }
}

function onlyParameter(url: URL, name: string): string | undefined {
  const values = url.searchParams.getAll(name);
  return values.length === 1 ? values[0] : undefined;
}

function isLoopbackRedirect(redirectUri: string): boolean {
  const port = Number(LOOPBACK_REDIRECT.exec(redirectUri)?.[1]);
  return port >= 1024 && port <= 65_535;
}

/** Google's sign-in link exactly as agy prints it for `--login`, or `undefined` for anything else. */
function googleSignInLink(text: string): GoogleLink | undefined {
  const url = text.length <= MAX_ADDRESS_CHARS && !text.includes('#') ? parseAddress(text) : undefined;
  if (!url || url.origin !== 'https://accounts.google.com' || url.username || url.password) return undefined;
  const mode = url.pathname === '/o/oauth2/auth' ? 'code' : url.pathname === '/o/oauth2/v2/auth' ? 'loopback' : undefined;
  const state = onlyParameter(url, 'state');
  const redirectUri = onlyParameter(url, 'redirect_uri');
  if (!mode || onlyParameter(url, 'response_type') !== 'code' || !redirectUri
    || !state || state.length > MAX_STATE_CHARS || /\s/.test(state)) return undefined;
  if (mode === 'code' ? redirectUri !== CODE_REDIRECT_URI : !isLoopbackRedirect(redirectUri)) return undefined;
  return { url: url.href, mode, state, redirectUri };
}

/** The first Google link in a line agy printed: checked, `malformed`, or `undefined` when there is none. */
function googleLinkIn(line: string): GoogleLink | 'malformed' | undefined {
  const candidate = LINK_CANDIDATE.exec(line)?.[0];
  return candidate === undefined ? undefined : googleSignInLink(candidate) ?? 'malformed';
}

/**
 * What agy reads after its link: the code the Antigravity page shows, or that
 * page's full address answering this very sign-in. `undefined` for anything else.
 */
function loginResponse(link: GoogleLink, pasted: string): string | undefined {
  const value = pasted.trim();
  if (link.mode !== 'code') return undefined;
  if (PLAIN_CODE.test(value)) return value;
  const url = value.length <= MAX_ADDRESS_CHARS && !/\s/.test(value) ? parseAddress(value) : undefined;
  if (!url || `${url.origin}${url.pathname}` !== link.redirectUri || url.username || url.password) return undefined;
  return onlyParameter(url, 'state') === link.state && onlyParameter(url, 'code') ? value : undefined;
}

// ---------------------------------------------------------------------------
// One attempt
// ---------------------------------------------------------------------------

/** Why FLUJO ended an attempt itself. */
type Ending = 'cancelled' | 'expired' | 'superseded' | 'no_link' | 'malformed_link' | 'not_finishing';

const SUBSCRIPTION_SIGNAL = /\bSUBSCRIPTION_REQUIRED\b/;
const NOT_APPROVED_SIGNAL = /\baccess_denied\b|denied access|\bcancell?ed\b/i;
const VERIFICATION_SIGNAL = /verify your (?:account|identity|phone)|account verification|\beligib|phone number|device.?qr/i;

/** FLUJO's reason for a sign-in that ended without success. */
function loginFailure(output: string, ending: Ending | undefined, codeSent: boolean): Error {
  if (ending === 'cancelled' || ending === 'superseded') return new AntigravitySignInFlowError('sign_in_attempt_ended');
  if (ending === 'expired' || ending === 'not_finishing') return antigravityProblem('sign_in_expired');
  if (ending === 'malformed_link') return antigravityProblem('agy_incompatible');
  if (ending === 'no_link') return antigravityProblem('agy_start_failed');
  const suspended = antigravitySuspension(output, true);
  if (suspended) return suspended;
  if (SUBSCRIPTION_SIGNAL.test(output)) return antigravityProblem('subscription_required');
  if (NOT_APPROVED_SIGNAL.test(output)) return antigravityProblem('sign_in_not_approved');
  if (VERIFICATION_SIGNAL.test(output)) return antigravityProblem('verification_required');
  return antigravityProblem(codeSent ? 'sign_in_not_approved' : 'agy_start_failed');
}

const TIMED_OUT = Symbol('timed out');

function within<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<typeof TIMED_OUT>(resolve => {
    timer = setTimeout(resolve, ms, TIMED_OUT);
    timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** agy's output, read to its end so its pipes never fill. Kept bounded, never logged. */
class LoginOutput {
  private kept = '';
  private keeping = true;
  private reportLink: (link: GoogleLink | 'malformed' | undefined) => void = () => undefined;
  /** The first Google link agy printed, or `undefined` once its output ended without one. */
  readonly link = new Promise<GoogleLink | 'malformed' | undefined>(resolve => { this.reportLink = resolve; });
  readonly ended: Promise<void>;

  constructor(child: AgyChild) {
    this.ended = this.read(child);
  }

  get text(): string {
    return this.kept;
  }

  /** Once the attempt has its outcome, nothing agy printed stays in memory. */
  forget(): void {
    this.keeping = false;
    this.kept = '';
  }

  private async read(child: AgyChild): Promise<void> {
    try {
      for await (const line of child.lines) {
        if (this.keeping) this.kept = `${this.kept}\n${line.text.slice(0, LINE_KEPT_CHARS)}`.slice(-OUTPUT_KEPT_CHARS);
        const link = googleLinkIn(line.text);
        if (link) this.reportLink(link);
      }
    } catch {
      // The output ends with the process; its exit decides the outcome.
    }
    this.reportLink(undefined);
  }
}

async function removeLoginLog(profile: AntigravityProfile): Promise<void> {
  await fs.rm(path.join(profile.logDir, 'login.log'), { force: true })
    .catch(() => log.warn('The log of an Antigravity sign-in could not be removed; the next sign-in replaces it.'));
}

/** After an attempt: its log goes, and the profile opens again, signed in or as it was. */
async function releaseProfile(profile: AntigravityProfile, failed: boolean): Promise<void> {
  await removeLoginLog(profile);
  if (failed) {
    reopenAntigravityProfile(profile.id);
    return;
  }
  try {
    await resetAntigravityProfile(profile.id, 'signed-in');
  } catch {
    log.warn('Antigravity is signed in, but FLUJO could not refresh its runs; it opens them again as they were.');
    reopenAntigravityProfile(profile.id);
  }
}

class SignInAttempt {
  readonly id = randomUUID();
  readonly expiresAt = Date.now() + ANTIGRAVITY_SIGN_IN_ATTEMPT_MS;
  link?: GoogleLink;
  codeSent = false;
  private ending?: Ending;
  private exited = false;
  private giveUp: () => void = () => undefined;
  /** Resolves when agy did not exit after being stopped: the attempt then ends without it. */
  private readonly givenUp = new Promise<{ code: null }>(resolve => { this.giveUp = () => resolve({ code: null }); });
  /** Settles once agy has exited and the profile is released: `undefined` when the sign-in worked. */
  readonly outcome: Promise<Error | undefined>;

  constructor(readonly profile: AntigravityProfile, readonly child: AgyChild, readonly output: LoginOutput) {
    this.outcome = this.settle();
    const expiry = setTimeout(() => void this.end('expired'), ANTIGRAVITY_SIGN_IN_ATTEMPT_MS);
    expiry.unref();
    void this.outcome.finally(() => clearTimeout(expiry));
  }

  /** Stops agy unless it already exited, and resolves with how the attempt ended. */
  async end(ending: Ending): Promise<Error | undefined> {
    this.ending ??= ending;
    if (this.exited) return this.outcome;
    const stopped = Promise.all([this.child.stop().catch(() => undefined), this.child.exit.catch(() => undefined)]);
    if (await within(stopped, STOP_WAIT_MS) === TIMED_OUT) {
      log.warn('An Antigravity sign-in did not stop in time; Antigravity runs go on without waiting for it.');
      this.giveUp();
    }
    return this.outcome;
  }

  /** Hands the person's answer to agy once, while agy still waits for it. */
  async answer(response: string): Promise<void> {
    if (this.codeSent || this.ending || this.exited) return;
    this.codeSent = true;
    await this.child.write(`${response}\n`).catch(() => undefined);
  }

  /** The first thing agy does: print Google's link, exit, or neither in time. `signal` gives up waiting. */
  async opening(signal: AbortSignal | undefined): Promise<GoogleLink | Ending | 'exited'> {
    const exited = this.child.exit.then(() => 'exited' as const, () => 'exited' as const);
    const abandoned = new Promise<'cancelled'>(resolve => {
      if (signal?.aborted) resolve('cancelled');
      signal?.addEventListener('abort', () => resolve('cancelled'), { once: true });
    });
    const printed = this.output.link.then<GoogleLink | 'malformed' | 'exited'>(link => link ?? exited);
    const first = await within(Promise.race([printed, exited, abandoned]), LINK_WAIT_MS);
    return first === TIMED_OUT ? 'no_link' : first === 'malformed' ? 'malformed_link' : first;
  }

  private async settle(): Promise<Error | undefined> {
    const exit = await Promise.race([this.child.exit.catch(() => ({ code: null })), this.givenUp]);
    this.exited = true;
    await within(this.output.ended, OUTPUT_DRAIN_MS);
    const failure = exit.code === 0 ? undefined : loginFailure(this.output.text, this.ending, this.codeSent);
    this.output.forget();
    if (this.ending === 'superseded') await removeLoginLog(this.profile);
    else await releaseProfile(this.profile, failure !== undefined);
    if (failure) log.info(`An Antigravity sign-in ended without signing in (${String(propertyOf(failure, 'code') ?? 'unknown')}).`);
    else log.info('Antigravity is signed in to Google on this computer.');
    return failure;
  }
}

// ---------------------------------------------------------------------------
// One state for the whole FLUJO process
// ---------------------------------------------------------------------------

interface SignInState {
  /** The latest attempt, kept after it ended so its outcome can still be read. */
  attempt?: SignInAttempt;
  /** Starts and sign-outs run one after another. */
  turns: Map<string, Promise<unknown>>;
}

/** Each route can load its own copy of this file, and all must see the same attempt. */
const runtime = globalThis as typeof globalThis & { __flujoAntigravityAcpSignIn?: SignInState };
const state: SignInState = runtime.__flujoAntigravityAcpSignIn ??= { turns: new Map() };

const inTurn = <T>(task: () => Promise<T>): Promise<T> => oneAfterTheOther(state.turns, 'sign-in', task);

/** Only with host access, and only the person the computer's sign-in belongs to. */
async function assertMaySignIn(): Promise<void> {
  await assertHostAccess('command-line-model');
  await assertAntigravitySignInHolder();
}

function attemptOf(attemptId: string): { attempt: SignInAttempt; link: GoogleLink } {
  const attempt = state.attempt;
  if (!attempt?.link || attempt.id !== attemptId) throw new AntigravitySignInFlowError('sign_in_attempt_ended');
  return { attempt, link: attempt.link };
}

/**
 * Starts signing in: agy prints Google's link, which the person opens. A new
 * attempt replaces an earlier one. `signal` stops it while it waits for the link.
 */
export async function startAntigravitySignIn(signal?: AbortSignal): Promise<AntigravitySignInStart> {
  await assertMaySignIn();
  return inTurn(async () => {
    await state.attempt?.end('superseded');
    const profile = antigravityAccountProfile();
    await resetAntigravityProfile(profile.id);
    let child: AgyChild;
    try {
      child = await spawnAgy(profile, ['--login'], 'sign-in');
    } catch (error) {
      await releaseProfile(profile, true);
      throw error;
    }
    const attempt = new SignInAttempt(profile, child, new LoginOutput(child));
    const opening = await attempt.opening(signal);
    if (typeof opening === 'object') {
      attempt.link = opening;
      state.attempt = attempt;
      log.info('Antigravity sign-in started; FLUJO shows Google\'s link.');
      return {
        state: 'link', attemptId: attempt.id, url: opening.url, mode: opening.mode,
        expiresInMs: Math.max(0, attempt.expiresAt - Date.now()),
      };
    }
    const failure = opening === 'exited' ? await attempt.outcome : await attempt.end(opening);
    if (failure) throw failure;
    return { state: 'signed_in' };
  });
}

/**
 * Finishes signing in. With `code` (the code or the address of the
 * Antigravity page), agy gets it once; without, agy finishes on its own after
 * the person approved in a browser on this computer.
 */
export async function finishAntigravitySignIn(attemptId: string, code?: string): Promise<AntigravitySignInFinish> {
  await assertMaySignIn();
  const { attempt, link } = attemptOf(attemptId);
  if (code?.trim()) {
    const response = loginResponse(link, code);
    if (!response) throw new AntigravitySignInFlowError('sign_in_code_invalid');
    await attempt.answer(response);
  }
  let failure = await within(attempt.outcome, FINISH_WAIT_MS);
  if (failure === TIMED_OUT) {
    if (!attempt.codeSent) throw new AntigravitySignInFlowError('sign_in_not_finished');
    failure = await attempt.end('not_finishing');
  }
  if (failure) throw failure;
  return { state: 'signed_in' };
}

/** Stops a sign-in attempt. An attempt that already ended is left as it is. */
export async function cancelAntigravitySignIn(attemptId: string): Promise<AntigravitySignInCancel> {
  await assertMaySignIn();
  const attempt = state.attempt;
  if (attempt?.id === attemptId) await attempt.end('cancelled');
  return { state: 'cancelled' };
}

/**
 * Google kept the sign-in but refuses to serve it: no plan, a verification it
 * asks for, or a suspension. Signing out is how the person moves to another
 * Google account, so these do not stop the sign-out.
 */
function refusedButSignedIn(error: unknown): boolean {
  if (isAntigravitySignInError(error)) return error.code === 'antigravity_sign_in_suspended';
  return isAntigravityProblem(error) && (error.code === 'subscription_required' || error.code === 'verification_required');
}

/**
 * Signs Antigravity on this computer out of Google with agy's own ACP
 * `logout`. Already signed out counts as done.
 */
export async function signOutAntigravity(): Promise<AntigravitySignOut> {
  await assertMaySignIn();
  return inTurn(async () => {
    await state.attempt?.end('superseded');
    const profile = antigravityAccountProfile();
    await resetAntigravityProfile(profile.id);
    try {
      await withAntigravityConnection(profile, 'sign-in', async connection => {
        if (!connection.capabilities.logout) throw antigravityProblem('agy_incompatible');
        try {
          await connection.authenticate();
        } catch (error) {
          if (isAntigravityProblem(error) && error.code === 'sign_in_required') return;
          if (!refusedButSignedIn(error)) throw error;
        }
        await connection.logout();
      });
    } catch (error) {
      reopenAntigravityProfile(profile.id);
      throw error;
    }
    await resetAntigravityProfile(profile.id, 'signed-out');
    log.info('Antigravity on this computer is signed out of Google.');
    return { state: 'signed_out' };
  });
}

/** Test-only: end and forget the current attempt. */
export async function _resetAntigravityAcpSignInForTests(): Promise<void> {
  await state.attempt?.end('cancelled');
  state.attempt = undefined;
  state.turns.clear();
}
