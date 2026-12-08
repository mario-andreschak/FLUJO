import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { createLogger } from '@/utils/logger';
import { getDataDir } from '@/utils/paths';
import { mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import type { ModelCaller } from './types';

/**
 * Antigravity models without an API key run on the Google sign-in of the
 * Antigravity CLI on this computer. Google's terms (section 6 of
 * https://antigravity.google/terms/) allow suspending a sign-in that serves
 * other apps as a model or several people, and Google's appeal form says a
 * second violation is permanent. So, for runs on that sign-in:
 *
 * 1. Outside apps never get it as a model (`outsideAppSignInError`).
 * 2. With several people on FLUJO, only the person it belongs to uses it
 *    (`assertAntigravitySignInUse`, rule in `decideComputerSignInUse`).
 * 3. At most four runs use it at once; more wait their turn. A run started
 *    from a tool call of a running run uses that run's place while the run
 *    waits for it (`withAntigravitySignInRun`).
 * 4. Once Google suspends it, FLUJO starts no more runs with it until the
 *    person's own Test model works again or FLUJO restarts
 *    (`antigravitySuspension`, `runAntigravityRecheck`).
 *
 * Models with a Gemini API key are not limited by any of this.
 */

const log = createLogger('backend/services/model/adapters/antigravitySignIn');

/** Which Google sign-in an account run uses: the one in FLUJO's account profile of the Antigravity CLI. */
export function antigravitySignInKey(): string {
  return path.join(getDataDir(), 'antigravity', 'account');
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
const NOT_FOR_OUTSIDE_APPS = 'Google\'s terms do not allow other apps to use that sign-in as a model, directly or '
  + 'through a flow they call.';

/** The refusal an outside app gets; `policy` when it asked for a fallback policy made only of such models. */
export function outsideAppSignInError(policy = false): AntigravitySignInError {
  return new AntigravitySignInError('antigravity_sign_in_not_for_outside_apps', policy
    ? 'Every model in this fallback policy is an Antigravity model without an API key, so it runs on the Google '
      + `sign-in of the computer running FLUJO. ${NOT_FOR_OUTSIDE_APPS} To use this policy from another app, add a `
      + 'Gemini API key to one of its models in FLUJO, or add another model to it.'
    : `${RUNS_ON_SIGN_IN} ${NOT_FOR_OUTSIDE_APPS} To use it from another app, add a Gemini API key to the model `
      + 'in FLUJO, or choose another model.');
}

const ONE_PERSON_MESSAGE = `${RUNS_ON_SIGN_IN} With several people on this FLUJO, only the first admin, who turned `
  + 'on sign-in for several people, may use it, and automatic work only in their own workspace: Google\'s terms do '
  + 'not allow sharing one person\'s Antigravity access. To use Antigravity yourself, add a model with your own '
  + 'Gemini API key (for example a copy of this one) and use that.';

// ---------------------------------------------------------------------------
// One state for the whole FLUJO process
// ---------------------------------------------------------------------------

/** Runs that want a place on one sign-in. */
interface Waiter {
  /** Started from a tool call of a running run: served before runs that started on their own. */
  readonly nested: boolean;
  grant(place: RunPlace): void;
}

interface SignInRuns { running: number; readonly waiting: Waiter[] }

/** The place one account run uses. */
interface RunPlace {
  readonly key: string;
  readonly runs: SignInRuns;
  /** The run that lent this place to a run its tool call started; none for one of the sign-in's own places. */
  readonly lender?: RunPlace;
  released: boolean;
  /** A run started from one of this run's tool calls uses this place now. */
  lent: boolean;
  /** Runs started from this run's tool calls that wait for this place while it is lent, in order. */
  readonly borrowers: Waiter[];
}

interface SignInState {
  /** Sign-in → the message a stopped run gets. */
  readonly suspensions: Map<string, string>;
  readonly runs: Map<string, SignInRuns>;
  /** The place of the account run the current code belongs to. */
  readonly currentRun: AsyncLocalStorage<RunPlace>;
  /** Set inside the person's own Test model. */
  readonly rechecks: AsyncLocalStorage<true>;
}

/**
 * Next.js can load this file more than once in one process (see
 * docs/architecture/execution-module-boundaries.md), and every copy must count
 * the same runs and see the same suspension.
 */
const runtime = globalThis as typeof globalThis & { __flujoAntigravitySignIn?: SignInState };
const state = runtime.__flujoAntigravitySignIn ??= {
  suspensions: new Map(), runs: new Map(), currentRun: new AsyncLocalStorage(), rechecks: new AsyncLocalStorage(),
};

// ---------------------------------------------------------------------------
// Suspensions
// ---------------------------------------------------------------------------

/** Google's error says the sign-in broke its terms (403 PERMISSION_DENIED, reason TOS_VIOLATION). */
const SUSPENSION_SIGNAL = /\bTOS_VIOLATION\b|violation of (?:the )?Terms of Service/i;
/**
 * Google's sentence, and its appeal sentence when one follows, word for word.
 * The sentence ends with a full stop, or with a comma before `Status:` in the
 * form the CLI prints over ACP. Only letters and plain punctuation, so no IDs,
 * addresses or tokens come along.
 */
const GOOGLE_WORDS = /[A-Z][A-Za-z ,'’()-]{0,300}violation of (?:the )?Terms of Service[A-Za-z ,'’()-]{0,200}?(?:\.|(?=,\s*Status:)|$)(?:\s+Please submit an appeal[A-Za-z ,'’()-]{0,200}\.)?/;
const APPEAL_LINK = /https:\/\/forms\.gle\/[A-Za-z0-9]{8,40}\b/;
/** The appeal form Google names in the error and in its answers on the CLI's issue tracker. */
const GOOGLE_APPEAL_FORM = 'https://forms.gle/hGzM9MEUv2azZsrb9';

/** Google's own words and appeal link when its answer says it suspended the account for its terms. */
export function googleSuspensionNotice(diagnostic: string): { words: string; appeal: string } | undefined {
  if (!SUSPENSION_SIGNAL.test(diagnostic)) return undefined;
  const words = GOOGLE_WORDS.exec(diagnostic)?.[0].trim();
  return {
    words: !words ? 'TOS_VIOLATION' : words.endsWith('.') ? words : `${words}.`,
    appeal: APPEAL_LINK.exec(diagnostic)?.[0] ?? GOOGLE_APPEAL_FORM,
  };
}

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
    + `Google says: "${notice.words}" While access is suspended, FLUJO starts no Antigravity runs with this `
    + 'sign-in. Take Antigravity models without an API key out of schedules, triggers and other automatic flows, '
    + `or give them a Gemini API key. To appeal, use ${notice.appeal} while signed in to that Google account. `
    + 'Google\'s appeal form says each account can appeal once and a second violation is permanent, so before you '
    + 'use the sign-in again, check what led to the suspension: other apps, other people, or many runs at once. '
    + 'Once Google has restored access, choose "Test model" on the model to use the sign-in again.';
  const key = antigravitySignInKey();
  if (!state.suspensions.has(key)) {
    log.warn('Google suspended Antigravity for this computer\'s sign-in. FLUJO starts no more runs with it until a Test model works or FLUJO restarts.');
  }
  state.suspensions.set(key, message);
  return new AntigravitySignInError('antigravity_sign_in_suspended', message);
}

/** The person's own Test model: it may run while the sign-in is stopped, and a run that works lifts the stop. */
export function runAntigravityRecheck<T>(task: () => Promise<T>): Promise<T> {
  return state.rechecks.run(true, task);
}

/** Inside the person's own Test model, where a sign-in that needs to be signed in again is tried once more. */
export function isAntigravityRecheck(): boolean {
  return state.rechecks.getStore() === true;
}

/** An account run completed. Only inside the person's own test does that lift a suspension stop. */
export function antigravitySignInWorked(): void {
  if (state.rechecks.getStore() && state.suspensions.delete(antigravitySignInKey())) {
    log.info('Antigravity works again with this computer\'s sign-in; FLUJO uses it again.');
  }
}

function stoppedBySuspension(): string | undefined {
  return state.rechecks.getStore() ? undefined : state.suspensions.get(antigravitySignInKey());
}

/** Signing in or out of the computer's sign-in: only the person it belongs to. Suspension does not block it. */
export async function assertAntigravitySignInHolder(): Promise<void> {
  if (!(await mayUseComputerSignIn())) throw new AntigravitySignInError('antigravity_sign_in_one_person', ONE_PERSON_MESSAGE);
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
 * At most this many account runs use one Google sign-in at once. Four is
 * FLUJO's own choice for one person's use: a few chats and flows can run side
 * by side, while sub-flow workers (up to 16) and parallel handoffs (up to 32)
 * wait their turn instead of opening a burst of runs on one Google account.
 * A place frees itself when its run ends in any way, so the queue empties on
 * its own as runs finish; no restart and no setting is needed.
 */
export const ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS = 4;

function runsOf(key: string): SignInRuns {
  let runs = state.runs.get(key);
  if (!runs) state.runs.set(key, runs = { running: 0, waiting: [] });
  return runs;
}

function forgetIfIdle(key: string, runs: SignInRuns): void {
  if (!runs.running && !runs.waiting.length && state.runs.get(key) === runs) state.runs.delete(key);
}

function newPlace(key: string, runs: SignInRuns, lender?: RunPlace): RunPlace {
  return { key, runs, lender, released: false, lent: false, borrowers: [] };
}

function serveWaiting(key: string, runs: SignInRuns): void {
  while (runs.running < ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS && runs.waiting.length) {
    runs.running++;
    runs.waiting.shift()!.grant(newPlace(key, runs));
  }
}

/** A place its run no longer uses goes to the next run its lender's tool calls started, back to the lender, or to the sign-in. */
function giveBack(place: RunPlace): void {
  const { lender, key, runs } = place;
  if (!lender) {
    runs.running--;
    serveWaiting(key, runs);
    forgetIfIdle(key, runs);
    return;
  }
  const next = lender.borrowers.shift();
  if (next) {
    next.grant(newPlace(key, runs, lender));
    return;
  }
  lender.lent = false;
  if (lender.released) giveBack(lender);
}

function releasePlace(place: RunPlace): void {
  if (place.released) return;
  place.released = true;
  // While a run its tool call started still uses the place, that run gives it back when it ends.
  if (!place.lent) giveBack(place);
}

function waitCancelled(): Error {
  return Object.assign(new Error('Antigravity run cancelled while it waited for a free run.'), { name: 'AbortError' });
}

async function takePlace(key: string, signal: AbortSignal | undefined, onWaiting: (() => void) | undefined): Promise<{ place: RunPlace; waited: boolean }> {
  if (signal?.aborted) throw waitCancelled();
  const runs = runsOf(key);
  const parent = state.currentRun.getStore();
  // A run started from a tool call of a run on this sign-in: that run waits for
  // this one, so this one uses its place, or a free one if a sibling has it.
  const lender = parent && parent.key === key && !parent.released ? parent : undefined;
  if (lender && !lender.lent) {
    lender.lent = true;
    return { place: newPlace(key, runs, lender), waited: false };
  }
  if (runs.running < ANTIGRAVITY_SIGN_IN_PARALLEL_RUNS && !runs.waiting.length) {
    runs.running++;
    return { place: newPlace(key, runs), waited: false };
  }
  onWaiting?.();
  log.info('An Antigravity run waits for a free run on this Google sign-in.');
  const place = await new Promise<RunPlace>((resolve, reject) => {
    const leave = () => {
      const index = runs.waiting.indexOf(waiter);
      if (index >= 0) runs.waiting.splice(index, 1);
      const borrowed = lender ? lender.borrowers.indexOf(waiter) : -1;
      if (borrowed >= 0) lender!.borrowers.splice(borrowed, 1);
      signal?.removeEventListener('abort', cancelled);
    };
    const waiter: Waiter = { nested: Boolean(lender), grant: granted => { leave(); resolve(granted); } };
    const cancelled = () => {
      leave();
      forgetIfIdle(key, runs);
      reject(waitCancelled());
    };
    const firstOnItsOwn = lender ? runs.waiting.findIndex(other => !other.nested) : -1;
    runs.waiting.splice(firstOnItsOwn < 0 ? runs.waiting.length : firstOnItsOwn, 0, waiter);
    lender?.borrowers.push(waiter);
    signal?.addEventListener('abort', cancelled, { once: true });
  });
  return { place, waited: true };
}

/**
 * Run one account turn on the sign-in once a place is free. It waits in order
 * while all places are taken; `signal` ends the wait. A turn started from a
 * tool call of a running turn on the same sign-in uses its parent's place,
 * since the parent waits for it. Several such turns at once share that one
 * place in order, unless a free place comes up first; they go before turns
 * that started on their own.
 */
export async function withAntigravitySignInRun<T>(
  options: { signal?: AbortSignal; onWaiting?: () => void; onStarted?: () => void },
  task: () => Promise<T>,
): Promise<T> {
  const { place, waited } = await takePlace(antigravitySignInKey(), options.signal, options.onWaiting);
  try {
    if (waited) options.onStarted?.();
    return await state.currentRun.run(place, task);
  } finally {
    releasePlace(place);
  }
}

/**
 * Start work that outlives the call starting it, such as a detached sub-flow.
 * Its account runs do not belong to the run whose tool call started it: they
 * wait for a place like any run that starts on its own.
 */
export function outsideAntigravityRun<T>(task: () => T): T {
  return state.currentRun.exit(task);
}

/** How many of the sign-in's places are taken now and how many runs wait. */
export function antigravitySignInRunCount(): { running: number; waiting: number } {
  const runs = state.runs.get(antigravitySignInKey());
  return { running: runs?.running ?? 0, waiting: runs?.waiting.length ?? 0 };
}

/** Test-only: forget suspensions and runs. */
export function _resetAntigravitySignInForTests(): void {
  state.suspensions.clear();
  state.runs.clear();
}
