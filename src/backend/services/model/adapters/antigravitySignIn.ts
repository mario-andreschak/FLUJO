import { AsyncLocalStorage } from 'node:async_hooks';
import os from 'node:os';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import type { ModelCaller } from './types';

/**
 * Antigravity models without an API key run on the Google sign-in of the
 * Antigravity CLI on this computer. Google's terms (section 6 of
 * https://antigravity.google/terms/ and https://antigravity.google/docs/faq)
 * suspend a sign-in that serves other apps as a model or several people, and
 * a second suspension is permanent. So, for runs on that sign-in:
 *
 * 1. Outside apps never get it as a model (`outsideAppSignInError`).
 * 2. With several people on FLUJO, only the person it belongs to uses it
 *    (`assertAntigravitySignInUse`, rule in `decideComputerSignInUse`).
 * 3. At most four runs use it at once; more wait their turn
 *    (`withAntigravitySignInRun`).
 * 4. Once Google suspends it, FLUJO starts no more runs with it until the
 *    person's own Test model works again or FLUJO restarts
 *    (`antigravitySuspension`, `runAntigravityRecheck`).
 *
 * Models with a Gemini API key are not limited by any of this.
 */

const log = createLogger('backend/services/model/adapters/antigravitySignIn');

/** Which Google sign-in an account run uses: the one of the computer's Antigravity CLI. */
export function antigravitySignInKey(): string {
  return path.resolve(process.env.ANTIGRAVITY_CLI_HOME?.trim() || os.homedir());
}

export type AntigravitySignInRule =
  | 'antigravity_sign_in_not_for_outside_apps'
  | 'antigravity_sign_in_one_person'
  | 'antigravity_sign_in_suspended';

/** FLUJO does not use the computer's Google sign-in for this run. The message says why and what to do. */
export class AntigravitySignInError extends Error {
  readonly status = 403;
  constructor(readonly code: AntigravitySignInRule, message: string) {
    super(message);
    this.name = 'AntigravitySignInError';
  }
}

export function isAntigravitySignInError(error: unknown): error is AntigravitySignInError {
  return error instanceof AntigravitySignInError;
}

const RUNS_ON_SIGN_IN = 'This Antigravity model has no API key, so it runs on the Google sign-in of the computer running FLUJO.';
const NOT_FOR_OUTSIDE_APPS = 'Google\'s terms do not allow other apps to use that sign-in as a model.';

/** The refusal an outside app gets; `policy` when it asked for a fallback policy made only of such models. */
export function outsideAppSignInError(policy = false): AntigravitySignInError {
  return new AntigravitySignInError('antigravity_sign_in_not_for_outside_apps', policy
    ? 'Every model in this fallback policy is an Antigravity model without an API key, so it runs on the Google '
      + `sign-in of the computer running FLUJO. ${NOT_FOR_OUTSIDE_APPS} To use this policy from another app, add a `
      + 'Gemini API key to one of its models in FLUJO, or add another model to it.'
    : `${RUNS_ON_SIGN_IN} ${NOT_FOR_OUTSIDE_APPS} To use this model from another app, add a Gemini API key to it in `
      + 'FLUJO, or choose another model.');
}

const ONE_PERSON_MESSAGE = `${RUNS_ON_SIGN_IN} With several people on this FLUJO, only the first admin, who turned `
  + 'on sign-in for several people, may use it, and automatic work only in their own workspace: Google\'s terms do '
  + 'not allow sharing one person\'s Antigravity access. Add your own Gemini API key to this model to use it.';

// ---------------------------------------------------------------------------
// Suspensions
// ---------------------------------------------------------------------------

/** Google's error says the sign-in broke its terms (403 PERMISSION_DENIED, reason TOS_VIOLATION). */
const SUSPENSION_SIGNAL = /\bTOS_VIOLATION\b|violation of (?:the )?Terms of Service/i;
/**
 * Google's sentence, and its appeal sentence when one follows, word for word.
 * Only letters and plain punctuation, so no IDs, addresses or tokens come along.
 */
const GOOGLE_WORDS = /[A-Z][A-Za-z ,'’()-]{0,300}violation of (?:the )?Terms of Service[A-Za-z ,'’()-]{0,200}\.(?:\s+Please submit an appeal[A-Za-z ,'’()-]{0,200}\.)?/;
const APPEAL_LINK = /https:\/\/forms\.gle\/[A-Za-z0-9]{8,40}\b/;
/** The appeal form Google names in the error and in its answers on the CLI's issue tracker. */
const GOOGLE_APPEAL_FORM = 'https://forms.gle/hGzM9MEUv2azZsrb9';

/** Google's own words and appeal link when its answer says it suspended the account for its terms. */
export function googleSuspensionNotice(diagnostic: string): { words: string; appeal: string } | undefined {
  if (!SUSPENSION_SIGNAL.test(diagnostic)) return undefined;
  return {
    words: GOOGLE_WORDS.exec(diagnostic)?.[0].trim() ?? 'TOS_VIOLATION',
    appeal: APPEAL_LINK.exec(diagnostic)?.[0] ?? GOOGLE_APPEAL_FORM,
  };
}

const suspensions = new Map<string, string>();
const rechecks = new AsyncLocalStorage<true>();

/**
 * The error for a run whose CLI reported a suspension, or `undefined`. For an
 * account run it also stops FLUJO from starting more runs on the sign-in.
 */
export function antigravitySuspension(diagnostic: string, account: boolean): AntigravitySignInError | undefined {
  const notice = googleSuspensionNotice(diagnostic);
  if (!notice) return undefined;
  if (!account) {
    return new AntigravitySignInError('antigravity_sign_in_suspended', 'Google refused this run under its Terms of '
      + `Service. Google says: "${notice.words}" It concerns the Google account behind this model's Gemini API key.`);
  }
  const message = 'Google has suspended Antigravity for the Google account signed in on this computer. '
    + `Google says: "${notice.words}" FLUJO no longer starts Antigravity runs with this sign-in, so automatic `
    + 'flows cannot cause a second suspension, which Google makes permanent. Until access is back, take '
    + 'Antigravity models without an API key out of schedules, triggers and other automatic flows, or give them '
    + `a Gemini API key. Google allows one appeal per account: ${notice.appeal} (open it while signed in to that `
    + 'Google account). Once Google has restored access, choose "Test model" on the model to use the sign-in again.';
  const key = antigravitySignInKey();
  if (!suspensions.has(key)) {
    log.warn('Google suspended Antigravity for this computer\'s sign-in. FLUJO starts no more runs with it until a Test model works or FLUJO restarts.');
  }
  suspensions.set(key, message);
  return new AntigravitySignInError('antigravity_sign_in_suspended', message);
}

/** The person's own Test model: it may run while the sign-in is stopped, and a run that works lifts the stop. */
export function runAntigravityRecheck<T>(task: () => Promise<T>): Promise<T> {
  return rechecks.run(true, task);
}

/** An account run completed. Only inside the person's own test does that lift a suspension stop. */
export function antigravitySignInWorked(): void {
  if (rechecks.getStore() && suspensions.delete(antigravitySignInKey())) {
    log.info('Antigravity works again with this computer\'s sign-in; FLUJO uses it again.');
  }
}

function stoppedBySuspension(): string | undefined {
  return rechecks.getStore() ? undefined : suspensions.get(antigravitySignInKey());
}

/** Right before an account run starts: this person may use the sign-in, and Google has not suspended it. */
export async function assertAntigravitySignInUse(): Promise<void> {
  if (!(await mayUseComputerSignIn())) throw new AntigravitySignInError('antigravity_sign_in_one_person', ONE_PERSON_MESSAGE);
  const stopped = stoppedBySuspension();
  if (stopped) throw new AntigravitySignInError('antigravity_sign_in_suspended', stopped);
}

/** Why a fallback policy skips a member that runs on the sign-in right now, or `undefined`. */
export async function antigravitySignInSkip(caller: ModelCaller | undefined): Promise<'needs_api_key' | 'suspended' | undefined> {
  if (caller === 'outside-app' || !(await mayUseComputerSignIn())) return 'needs_api_key';
  return stoppedBySuspension() ? 'suspended' : undefined;
}

// ---------------------------------------------------------------------------
// Runs at once
// ---------------------------------------------------------------------------

/**
 * At most this many account runs use one Google sign-in at once. Google
 * expects one person's own use, and guidance on its developer forum speaks of
 * two to five sessions a person starts. Four keeps a few chats and flows going
 * side by side, while sub-flow workers (up to 16) and parallel handoffs (up to
 * 32) wait their turn instead of opening a burst of runs on one account. A
 * place frees itself when its run ends in any way, so the queue empties on its
 * own as runs finish; no restart and no setting is needed.
 */
export const ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS = 4;

interface RunPlace { readonly key: string; released: boolean }
interface SignInRuns { running: number; readonly waiting: Array<() => void> }

const signInRuns = new Map<string, SignInRuns>();
const currentRun = new AsyncLocalStorage<RunPlace>();

function runsOf(key: string): SignInRuns {
  let runs = signInRuns.get(key);
  if (!runs) signInRuns.set(key, runs = { running: 0, waiting: [] });
  return runs;
}

function forgetIfIdle(key: string, runs: SignInRuns): void {
  if (!runs.running && !runs.waiting.length && signInRuns.get(key) === runs) signInRuns.delete(key);
}

function releasePlace(place: RunPlace): void {
  if (place.released) return;
  place.released = true;
  const runs = signInRuns.get(place.key);
  if (!runs) return;
  runs.running--;
  while (runs.running < ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS && runs.waiting.length) runs.waiting.shift()!();
  forgetIfIdle(place.key, runs);
}

function waitCancelled(): Error {
  return Object.assign(new Error('Antigravity run cancelled while it waited for a free run.'), { name: 'AbortError' });
}

async function takePlace(key: string, signal: AbortSignal | undefined, onWaiting: (() => void) | undefined): Promise<{ place: RunPlace; waited: boolean }> {
  if (signal?.aborted) throw waitCancelled();
  const runs = runsOf(key);
  const parent = currentRun.getStore();
  // A run started from a tool call of a run on the same sign-in: that run
  // waits for this one, so this one must not wait for the place it holds.
  if ((parent && parent.key === key && !parent.released)
    || (runs.running < ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS && !runs.waiting.length)) {
    runs.running++;
    return { place: { key, released: false }, waited: false };
  }
  onWaiting?.();
  log.info('An Antigravity run waits for a free run on this Google sign-in.');
  await new Promise<void>((resolve, reject) => {
    const granted = () => {
      signal?.removeEventListener('abort', cancelled);
      runs.running++;
      resolve();
    };
    const cancelled = () => {
      const index = runs.waiting.indexOf(granted);
      if (index >= 0) runs.waiting.splice(index, 1);
      forgetIfIdle(key, runs);
      reject(waitCancelled());
    };
    runs.waiting.push(granted);
    signal?.addEventListener('abort', cancelled, { once: true });
  });
  return { place: { key, released: false }, waited: true };
}

/**
 * Run one account turn on the sign-in once a place is free. It waits in order
 * while all places are taken; `signal` ends the wait. A turn started from a
 * tool call of a running turn on the same sign-in runs on at once, in its
 * parent's place: its parent waits for it.
 */
export async function withAntigravitySignInRun<T>(
  options: { signal?: AbortSignal; onWaiting?: () => void; onStarted?: () => void },
  task: () => Promise<T>,
): Promise<T> {
  const { place, waited } = await takePlace(antigravitySignInKey(), options.signal, options.onWaiting);
  try {
    if (waited) options.onStarted?.();
    return await currentRun.run(place, task);
  } finally {
    releasePlace(place);
  }
}

/** How many account runs use the sign-in now and how many wait. */
export function antigravitySignInRunCount(): { running: number; waiting: number } {
  const runs = signInRuns.get(antigravitySignInKey());
  return { running: runs?.running ?? 0, waiting: runs?.waiting.length ?? 0 };
}

/** Test-only: forget suspensions and runs. */
export function _resetAntigravitySignInForTests(): void {
  suspensions.clear();
  signInRuns.clear();
}
