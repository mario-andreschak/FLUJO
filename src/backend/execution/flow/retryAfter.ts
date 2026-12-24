/**
 * Abort-aware provider recovery.
 *
 * A valid Retry-After is the provider's schedule and is followed exactly.
 * Busy and unreachable providers that name no time are tried again with
 * growing pauses of at most five minutes until the person stops the run.
 * Used-up plans and permanent errors stay final so durable plan waiting can
 * resume them separately.
 */

const UNAVAILABLE_STATUSES = new Set([502, 503, 504]);
const BUSY_STATUSES = new Set([429, 529]);
const TIMED_RETRY_STATUSES = new Set([...UNAVAILABLE_STATUSES, ...BUSY_STATUSES]);
const BUSY_SIGNATURE = /concurren|overload|too many requests|rate[\s_-]?limit|throttl|try again (later|shortly)|server is busy|capacity/i;
const UNREACHABLE_SIGNATURE = /ECONN|ENET|EHOST|ETIMEDOUT|timed? ?out|fetch failed|network error|connection (failed|lost|reset|refused)|socket hang up/i;
const NOT_BUSY_SIGNATURE = /insufficient[\s_-]?(quota|credits?|balance)|out of credits|credit balance|quota exceeded|exceeded your [a-z ]{0,24}quota|(usage|session|message|token)[\s_-]{0,3}limit|reached your limit|resets? (at|in|on)\b/i;
const LIMIT_SIGNATURE = /(session|usage|rate|quota|message|token)[\s_-]{0,3}limit|limit reached|reached your limit|too many requests|rate[\s_-]?limited|quota exceeded|exceeded your [a-z ]{0,24}quota|resets? (at|in|on)\b/i;
const MAX_RETRY_PAUSE_MS = 5 * 60 * 1000;
const FIRST_RETRY_PAUSE_MS = 5_000;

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
 * value is not capped or rounded beyond milliseconds.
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

/** Parse a provider's Retry-After without changing the wait it named. */
export function resolveAutomaticRetryDelayMs(
  value: unknown,
  now: number = Date.now(),
): number | undefined {
  return parseRetryAfterMs(value, now);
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
  delayMs: number;
  retryAt: number;
  reason: 'session_limit' | 'provider_interruption';
  status?: number;
  code?: string;
}

function announcedDelayMs(facts: RetryErrorFacts, now: number): number | undefined {
  if (facts.retryAfterMs !== undefined && facts.retryAfterMs >= 0) return facts.retryAfterMs;
  return parseRetryAfterMs(facts.retryAfter, now);
}

/** True when the provider is only busy right now, so waiting and asking again helps. */
export function isProviderBusyFailure(error: unknown): boolean {
  const facts = extractRetryErrorFacts(error);
  const text = `${facts.code ?? ''} ${facts.message}`;
  if (NOT_BUSY_SIGNATURE.test(text)) return false;
  return (facts.status !== undefined && BUSY_STATUSES.has(facts.status)) || BUSY_SIGNATURE.test(text);
}

/** Growing, lightly spread pauses cap at five minutes but never end retries. */
export function busyRetryDelayMs(retriesUsed: number, spread: number = Math.random()): number {
  const base = Math.min(MAX_RETRY_PAUSE_MS, FIRST_RETRY_PAUSE_MS * 2 ** Math.max(0, retriesUsed));
  if (base === MAX_RETRY_PAUSE_MS) return MAX_RETRY_PAUSE_MS;
  return Math.min(
    MAX_RETRY_PAUSE_MS,
    Math.round(base * (0.8 + 0.4 * Math.min(1, Math.max(0, spread)))),
  );
}

export function planAutomaticRetry(
  error: unknown,
  options: { now?: number; retriesUsed?: number } = {},
): AutomaticRetryPlan | undefined {
  const now = options.now ?? Date.now();
  const facts = extractRetryErrorFacts(error);
  const text = `${facts.code ?? ''} ${facts.message}`;
  const announced = announcedDelayMs(facts, now);
  if (announced !== undefined) {
    return {
      delayMs: announced,
      retryAt: now + announced,
      reason: facts.status === 429 ? 'session_limit' : 'provider_interruption',
      status: facts.status,
      code: facts.code,
    };
  }
  if (NOT_BUSY_SIGNATURE.test(text)) return undefined;

  const busy = isProviderBusyFailure(error);
  const unreachable = UNREACHABLE_SIGNATURE.test(text);
  const interrupted = (facts.status === undefined || facts.status >= 500) && [
    'provider_response_not_completed', 'provider_stream_incomplete',
    'server_error', 'internal_server_error', 'temporarily_unavailable',
  ].includes(facts.code ?? '');
  const retryableStatus = facts.status !== undefined && TIMED_RETRY_STATUSES.has(facts.status);
  if (!retryableStatus && !busy && !unreachable && !interrupted) return undefined;
  const delayMs = busyRetryDelayMs(options.retriesUsed ?? 0);
  return {
    delayMs,
    retryAt: now + delayMs,
    reason: facts.status === 429 || facts.status === 529 ? 'session_limit' : 'provider_interruption',
    status: facts.status,
    code: facts.code,
  };
}

const RETRY_WAIT_POLL_MS = 250;
const MAX_TIMER_MS = 2 ** 31 - 1;

export async function waitForRetryWindow(
  delayMs: number,
  options: { signal?: AbortSignal; shouldAbort?: () => boolean; pollMs?: number } = {},
): Promise<'ready' | 'aborted'> {
  const { signal, shouldAbort } = options;
  if (signal?.aborted || shouldAbort?.()) return 'aborted';
  if (delayMs <= 0) return 'ready';

  return new Promise<'ready' | 'aborted'>((resolve) => {
    const deadline = Date.now() + delayMs;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let poll: NodeJS.Timeout | undefined;

    const settle = (outcome: 'ready' | 'aborted') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      signal?.removeEventListener('abort', onAbort);
      resolve(outcome);
    };
    const schedule = () => {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        settle('ready');
        return;
      }
      timer = setTimeout(schedule, Math.min(remaining, MAX_TIMER_MS));
      timer.unref?.();
    };
    const onAbort = () => settle('aborted');

    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    schedule();
    if (shouldAbort) {
      poll = setInterval(() => {
        if (shouldAbort()) settle('aborted');
      }, options.pollMs ?? RETRY_WAIT_POLL_MS);
      poll.unref?.();
    }
  });
}
