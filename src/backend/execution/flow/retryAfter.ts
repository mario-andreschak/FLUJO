/**
 * Bounded, abort-aware `Retry-After` handling for automatic provider retries
 * (issue #400).
 *
 * A provider that reports a session/rate limit and hands back a *valid, small*
 * `Retry-After` is telling us exactly when the same request may be replayed.
 * Instead of failing the chat turn immediately we wait and retry that single
 * provider call.
 *
 * The policy here is deliberately conservative and centralized so it can be
 * unit-tested in isolation:
 *
 * - only standards-shaped `Retry-After` values are accepted (delta-seconds or
 *   an HTTP-date); malformed, negative, non-finite, or already-expired values
 *   are rejected;
 * - the accepted delay is capped ({@link MAX_AUTOMATIC_RETRY_DELAY_MS}) so a
 *   hostile or nonsensical header cannot park a run for hours;
 * - the number of automatic attempts is capped
 *   ({@link MAX_AUTOMATIC_MODEL_RETRIES});
 * - only a session/rate-limit *signature* (or an explicit 429) with such a
 *   delay is eligible. A generic transport failure keeps the existing
 *   terminal-error behaviour;
 * - a provider that is only too busy right now (Anthropic's organization
 *   concurrency 429, an "overloaded" 529) and sends no usable delay is retried
 *   with growing pauses (#1706). Used-up credits or a usage limit stay final;
 * - a busy provider that says when to come back (a 429 or 503 with such a
 *   delay) is asked again each time it says, until the waits add up to
 *   {@link COME_BACK_WAIT_BUDGET_MS}, so helpers on a shared, busy gateway wait
 *   instead of ending with no answer.
 *
 * Nothing here performs I/O, emits events, or touches persisted state: callers
 * own that. Only sanitized timing metadata leaves this module.
 */

/** Hard cap on a single automatic wait. Longer resets stay a user decision. */
export const MAX_AUTOMATIC_RETRY_DELAY_MS = 15 * 60 * 1000;

/** Hard cap on automatic retries of one logical provider call. */
export const MAX_AUTOMATIC_MODEL_RETRIES = 3;

/**
 * Provider wording that identifies a session/usage/rate limit. Kept narrow on
 * purpose: this gate decides whether a failed call may be replayed at all.
 */
const LIMIT_SIGNATURE =
  /(session|usage|rate|quota|message|token)[\s_-]{0,3}limit|limit reached|reached your limit|too many requests|rate[\s_-]?limited|quota exceeded|exceeded your [a-z ]{0,24}quota|resets? (at|in|on)\b/i;

/**
 * A model server that is still starting, or the gateway in front of one,
 * answers 502, 503 or 504 (#757: vLLM answered 503 while it loaded its model
 * and the run ended). The SDK's own two quick retries are over within seconds;
 * these waits give a starting server about a minute across the automatic
 * retries. A Retry-After it announces is followed, up to the same longest wait.
 */
const UNAVAILABLE_STATUSES = new Set([502, 503, 504]);
const UNAVAILABLE_DELAYS_MS = [5_000, 15_000, 40_000];

/**
 * A provider that is too busy right now, as opposed to an account that ran out.
 * Anthropic answers 429 with "concurrent connections" when an organization runs
 * more requests at once than it may (#1706, load tests on December 10), and 529
 * "overloaded" when the service itself is busy. Neither sends a Retry-After.
 */
const BUSY_SIGNATURE = /concurren|overload|too many requests|rate[\s_-]?limit|throttl|try again (later|shortly)|server is busy|capacity/i;
const NOT_BUSY_SIGNATURE = /insufficient[\s_-]?(quota|credits?|balance)|out of credits|credit balance|quota exceeded|exceeded your [a-z ]{0,24}quota|(usage|session|message|token)[\s_-]{0,3}limit|reached your limit|resets? (at|in|on)\b/i;
const BUSY_STATUSES = new Set([429, 529]);
/** Growing pauses for a busy provider: about eight minutes across all retries. */
const BUSY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 240_000];
export const MAX_BUSY_RETRIES = BUSY_DELAYS_MS.length;

/**
 * A 429 or 503 with a Retry-After of at most {@link MAX_AUTOMATIC_RETRY_DELAY_MS}
 * means "busy, come back then". FLUJO comes back as often as the provider asks,
 * until the waits of one model call add up to this budget; then the call fails
 * as before. The shortest wait is one second and doubles with each try up to a
 * minute, so a provider that keeps saying "now" is asked about 35 times in the
 * half hour, not 1,800 times (the OpenRouter account is shared with a live
 * product, and every try can be three requests with the SDK's own retries).
 */
export const COME_BACK_WAIT_BUDGET_MS = 30 * 60 * 1000;
const COME_BACK_STATUSES = new Set([429, 503]);
const COME_BACK_SHORTEST_WAIT_MS = 1_000;
const COME_BACK_LONGEST_FLOOR_MS = 60_000;
/** A hard stop on top of the budget; the growing shortest wait keeps a call below it. */
export const MAX_COME_BACK_RETRIES = 40;

/** The shortest wait before come-back try `retriesUsed + 1`: 1, 2, 4 ... seconds, at most a minute. */
export function comeBackFloorMs(retriesUsed: number): number {
  return Math.min(COME_BACK_LONGEST_FLOOR_MS, COME_BACK_SHORTEST_WAIT_MS * 2 ** Math.max(0, retriesUsed));
}

/** Purely numeric delta-seconds, per RFC 9110 (integers; we tolerate decimals). */
const DELTA_SECONDS = /^\d+(?:\.\d+)?$/;

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function stringField(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * Parse a `Retry-After` value into a non-negative delay in milliseconds.
 *
 * Accepts delta-seconds (number or numeric string) and HTTP-date strings,
 * measured against `now` (the server clock). Returns `undefined` for missing,
 * malformed, negative, non-finite, or already-expired values. The returned
 * value is NOT capped — see {@link resolveAutomaticRetryDelayMs} for the
 * bounded, retry-eligible form.
 */
export function parseRetryAfterMs(value: unknown, now: number = Date.now()): number | undefined {
  if (value === null || value === undefined) return undefined;

  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return undefined;
    return Math.round(value * 1000);
  }

  const raw = stringField(value);
  if (!raw) return undefined;

  if (DELTA_SECONDS.test(raw)) {
    const seconds = Number(raw);
    if (!Number.isFinite(seconds) || seconds < 0) return undefined;
    return Math.round(seconds * 1000);
  }

  // A leading sign is not a valid delta-seconds production, and a negative wait
  // is meaningless. Reject rather than silently clamping to zero.
  if (/^[+-]/.test(raw)) return undefined;

  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return undefined;
  const delta = parsed - now;
  // Already expired (or clock skew put it in the past): ineligible, per plan.
  if (delta < 0) return undefined;
  return delta;
}

/**
 * Parse and bound a `Retry-After` value for AUTOMATIC replay. Returns
 * `undefined` when the value is unusable or exceeds
 * {@link MAX_AUTOMATIC_RETRY_DELAY_MS}.
 */
export function resolveAutomaticRetryDelayMs(
  value: unknown,
  now: number = Date.now(),
  maxDelayMs: number = MAX_AUTOMATIC_RETRY_DELAY_MS,
): number | undefined {
  const delay = parseRetryAfterMs(value, now);
  if (delay === undefined) return undefined;
  if (delay > maxDelayMs) return undefined;
  return delay;
}

/** The subset of a normalized error this module reads. */
interface RetryErrorFacts {
  status?: number;
  code?: string;
  message: string;
  retryAfter?: unknown;
  retryAfterMs?: number;
}

/** Flatten the normalized model error / raw error into the fields we gate on. */
export function extractRetryErrorFacts(error: unknown): RetryErrorFacts {
  const root = (error && typeof error === 'object' ? error : {}) as Record<string, unknown>;
  const details = (root.details && typeof root.details === 'object'
    ? root.details
    : root.errorDetails && typeof root.errorDetails === 'object'
      ? root.errorDetails
      : root) as Record<string, unknown>;

  const message =
    stringField(root.message) ??
    stringField(details.message) ??
    (typeof error === 'string' ? error : '') ??
    '';

  return {
    status: numberField(details.status) ?? numberField(details.statusCode),
    code: stringField(details.code) ?? stringField(details.type) ?? stringField(root.code),
    message,
    retryAfter: details.retryAfter,
    retryAfterMs: numberField(details.retryAfterMs),
  };
}

const USED_UP_SIGNATURE = /insufficient[\s_-]?(quota|credits?|balance)|allowance|out of credits|credit balance/i;

/**
 * True when a provider error says the account's usage, rate or credit limit
 * is reached, so hints about model names or keys would only mislead.
 */
export function looksLikeUsageLimit(error: { status?: number; code?: string; type?: string; message?: string } | undefined): boolean {
  if (!error) return false;
  if (error.status === 429) return true;
  const text = `${error.code ?? ''} ${error.type ?? ''} ${error.message ?? ''}`;
  return LIMIT_SIGNATURE.test(text) || USED_UP_SIGNATURE.test(text);
}

/**
 * True when the failure carries the session/usage/rate-limit signature this
 * feature targets. Status 429 counts on its own; otherwise the provider must
 * say so in the code/type/message.
 */
export function isSessionLimitFailure(error: unknown): boolean {
  const facts = extractRetryErrorFacts(error);
  if (facts.status === 429) return true;
  
  // Also check for provider-specific rate limit patterns
  // AtlasCloud 400 "bad request" with rate limit context
  // Nvidia "Service temporarily overloaded"
  // Connection errors with undefined status
  const combined = `${facts.code ?? ''} ${facts.message}`.toLowerCase();
  
  // Check for the standard limit signature
  if (LIMIT_SIGNATURE.test(combined)) return true;
  
  // Additional provider-specific patterns that indicate rate limiting
  const providerRateLimitPatterns = [
    'service temporarily overloaded',
    'temporarily overloaded',
    'provider returned error',
    'upstream error',
    'bad request',
    'rate limit',
    'quota',
    'too many requests',
    'throttle',
    'throttled',
  ];
  
  return providerRateLimitPatterns.some(pattern => combined.includes(pattern));
}

export interface AutomaticRetryPlan {
  /** Bounded wait before the replay. */
  delayMs: number;
  /** Absolute deadline (server clock) for UI countdowns. */
  retryAt: number;
  /** Sanitized, non-sensitive reason surfaced to the UI. */
  reason: 'session_limit' | 'provider_interruption';
  /** HTTP status of the failure, when the provider reported one. */
  status?: number;
  /** Provider code/type, when present. */
  code?: string;
  /** Automatic retries this kind of failure may use in all. */
  maxRetries: number;
  /**
   * Set when a busy provider said when to come back: the retries end when the
   * waits of the call would pass this total, not after a number of tries.
   */
  waitBudgetMs?: number;
}

/**
 * Whether a plan may still be followed, given the retries and the waiting one
 * model call has used so far.
 */
export function mayFollowRetryPlan(plan: AutomaticRetryPlan, used: RetryUse): boolean {
  if (used.retries >= plan.maxRetries) return false;
  return plan.waitBudgetMs === undefined || used.waitedMs + plan.delayMs <= plan.waitBudgetMs;
}

/** The automatic retries and the waiting one logical model call has used. */
export interface RetryUse { retries: number; waitedMs: number }

/** Count a plan that is about to be followed against the call's budget. */
export function noteRetryPlanFollowed(used: RetryUse, plan: AutomaticRetryPlan): void {
  used.retries += 1;
  used.waitedMs += plan.delayMs;
}

/** The delay a provider announced, in milliseconds, or `undefined` when it named none we can use. */
function announcedDelayMs(facts: RetryErrorFacts, now: number): number | undefined {
  if (facts.retryAfterMs !== undefined && facts.retryAfterMs >= 0) return facts.retryAfterMs;
  return parseRetryAfterMs(facts.retryAfter, now);
}

/** "Busy, come back then": a 429 or 503 with a usable Retry-After and no credit or usage-limit wording. */
function planComeBack(facts: RetryErrorFacts, now: number, maxDelayMs: number, retriesUsed: number): AutomaticRetryPlan | undefined {
  if (facts.status === undefined || !COME_BACK_STATUSES.has(facts.status)) return undefined;
  if (NOT_BUSY_SIGNATURE.test(`${facts.code ?? ''} ${facts.message}`)) return undefined;
  const announced = announcedDelayMs(facts, now);
  if (announced === undefined || announced > maxDelayMs) return undefined;
  const delayMs = Math.max(comeBackFloorMs(retriesUsed), announced);
  return {
    delayMs,
    retryAt: now + delayMs,
    reason: facts.status === 429 ? 'session_limit' : 'provider_interruption',
    status: facts.status,
    code: facts.code,
    maxRetries: MAX_COME_BACK_RETRIES,
    waitBudgetMs: COME_BACK_WAIT_BUDGET_MS,
  };
}

/** True when the provider is only busy right now, so waiting and asking again helps. */
export function isProviderBusyFailure(error: unknown): boolean {
  const facts = extractRetryErrorFacts(error);
  const text = `${facts.code ?? ''} ${facts.message}`;
  if (NOT_BUSY_SIGNATURE.test(text)) return false;
  return (facts.status !== undefined && BUSY_STATUSES.has(facts.status)) || BUSY_SIGNATURE.test(text);
}

/** The pause before busy retry number `retriesUsed + 1`, spread a little so many helpers do not ask at once. */
export function busyRetryDelayMs(retriesUsed: number, spread: number = Math.random()): number {
  const base = BUSY_DELAYS_MS[Math.min(Math.max(0, retriesUsed), BUSY_DELAYS_MS.length - 1)];
  return Math.round(base * (0.8 + 0.4 * Math.min(1, Math.max(0, spread))));
}

/**
 * Decide whether a failed provider call may be replayed automatically.
 *
 * Returns the bounded plan, or `undefined` when the failure is not an eligible
 * session/rate limit, carries no usable `Retry-After`, or asks for a wait
 * beyond the configured maximum.
 */
export function planAutomaticRetry(
  error: unknown,
  options: { now?: number; maxDelayMs?: number; retriesUsed?: number } = {},
): AutomaticRetryPlan | undefined {
  const now = options.now ?? Date.now();
  const facts = extractRetryErrorFacts(error);
  const comeBack = planComeBack(facts, now, options.maxDelayMs ?? MAX_AUTOMATIC_RETRY_DELAY_MS, options.retriesUsed ?? 0);
  if (comeBack) return comeBack;
  if (facts.status !== undefined && UNAVAILABLE_STATUSES.has(facts.status)) {
    const longest = UNAVAILABLE_DELAYS_MS[UNAVAILABLE_DELAYS_MS.length - 1];
    const announced = facts.retryAfterMs ?? parseRetryAfterMs(facts.retryAfter, now);
    const delayMs = announced !== undefined
      ? Math.min(announced, longest)
      : UNAVAILABLE_DELAYS_MS[Math.min(options.retriesUsed ?? 0, UNAVAILABLE_DELAYS_MS.length - 1)];
    return { delayMs, retryAt: now + delayMs, reason: 'provider_interruption', status: facts.status, code: facts.code, maxRetries: MAX_AUTOMATIC_MODEL_RETRIES };
  }
  // Responses endpoints can fail inside an HTTP 200 envelope. These codes
  // describe interrupted inference, not invalid credentials/input or an
  // exhausted allowance. Callers must still enforce the no-output/no-effects
  // replay boundary. Never select a different model or provider here.
  if ((facts.status === undefined || facts.status >= 500) && [
    'provider_response_not_completed', 'provider_stream_incomplete',
    'server_error', 'internal_server_error', 'temporarily_unavailable',
  ].includes(facts.code ?? '')) {
    const delayMs = Math.min(8_000, 1_000 * 2 ** (options.retriesUsed ?? 0));
    return { delayMs, retryAt: now + delayMs, reason: 'provider_interruption', status: facts.status, code: facts.code, maxRetries: MAX_AUTOMATIC_MODEL_RETRIES };
  }
  const busy = isProviderBusyFailure(error);
  if (!busy && !isSessionLimitFailure(error)) return undefined;

  const delayMs =
    facts.retryAfterMs !== undefined && facts.retryAfterMs >= 0
      ? (facts.retryAfterMs <= (options.maxDelayMs ?? MAX_AUTOMATIC_RETRY_DELAY_MS)
          ? facts.retryAfterMs
          : undefined)
      : resolveAutomaticRetryDelayMs(facts.retryAfter, now, options.maxDelayMs);

  if (delayMs === undefined) {
    if (!busy) return undefined;
    const pause = busyRetryDelayMs(options.retriesUsed ?? 0);
    return { delayMs: pause, retryAt: now + pause, reason: 'session_limit', status: facts.status, code: facts.code, maxRetries: MAX_BUSY_RETRIES };
  }

  return {
    delayMs,
    retryAt: now + delayMs,
    reason: 'session_limit',
    status: facts.status,
    code: facts.code,
    maxRetries: busy ? Math.max(MAX_AUTOMATIC_MODEL_RETRIES, MAX_BUSY_RETRIES) : MAX_AUTOMATIC_MODEL_RETRIES,
  };
}

/** How often the abort-aware wait re-checks a polled cancellation flag. */
const RETRY_WAIT_POLL_MS = 250;

/**
 * Sleep until the retry deadline, or bail out early on cancellation.
 *
 * Resolves `'ready'` when the full delay elapsed and `'aborted'` when the run
 * was cancelled (either via the shared `AbortSignal` or the polled
 * `shouldAbort` flag used by the Stop button). Every timer is cleared on both
 * paths, so no stray timer can fire a second provider call.
 */
export async function waitForRetryWindow(
  delayMs: number,
  options: { signal?: AbortSignal; shouldAbort?: () => boolean; pollMs?: number } = {},
): Promise<'ready' | 'aborted'> {
  const { signal, shouldAbort } = options;
  if (signal?.aborted || shouldAbort?.()) return 'aborted';
  if (delayMs <= 0) return 'ready';

  return new Promise<'ready' | 'aborted'>((resolve) => {
    let settled = false;
    let poll: NodeJS.Timeout | undefined;

    // `timer` below is declared after this closure; settle() is only ever
    // reached from the timer/poll/abort callbacks, all created afterwards.
    const settle = (outcome: 'ready' | 'aborted') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve(outcome);
    };

    function onAbort() {
      settle('aborted');
    }

    const timer = setTimeout(() => settle('ready'), delayMs);
    timer.unref?.();

    if (shouldAbort) {
      poll = setInterval(() => {
        if (shouldAbort()) settle('aborted');
      }, options.pollMs ?? RETRY_WAIT_POLL_MS);
      poll.unref?.();
    }

    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
