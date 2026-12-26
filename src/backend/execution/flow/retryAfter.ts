import { isContextOverflowText } from '@/backend/services/model/adapters/contextOverflow';

/**
 * Abort-aware provider recovery.
 *
 * A valid Retry-After is the provider's schedule and is followed exactly.
 * Busy, broken and unreachable providers that name no time are tried again with
 * growing pauses of at most five minutes until the person stops the run.
 * An error that knows whether it passes decides first, then the HTTP status: a
 * refused request (any other 4xx) stays final whatever its text says, so the
 * person sees the real error. Used-up plans stay final too, so durable plan
 * waiting can resume them separately.
 */

const BUSY_STATUSES = new Set([429, 529]);
const TEMPORARY_REFUSALS = new Set([408, 425, 429]);
/** The server does not know this kind of request, today and tomorrow. */
const NEVER_SERVED = new Set([501, 505]);
const BUSY_SIGNATURE = /concurren|overload|too many requests|rate[\s_-]?limit|throttl|try again (later|shortly)|server is busy|capacity/i;
const UNREACHABLE_SIGNATURE = /ECONN|ENET|EHOST|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR|timed out|fetch failed|network error|connection[\s_](error|failed|lost|reset|refused)|socket hang up/i;
/** The address answers, but no wait makes this connection work: a certificate, an encryption or an address problem. */
const PERMANENT_CONNECTION_CODE = /CERT|SIGNATURE|ERR_TLS|ERR_SSL|EPROTO|ERR_INVALID/;
const NOT_BUSY_SIGNATURE = /insufficient[\s_-]?(quota|credits?|balance)|out of credits|credit balance|quota exceeded|exceeded your [a-z ]{0,24}quota|(usage|session|weekly|message|token)[\s_-]{0,3}limit|reached your limit|resets? (at|in|on)\b/i;
/** Nothing ends this by itself: a person has to pay first. */
const NEEDS_MONEY = /insufficient[\s_-]?(quota|credits?|balance)|out of credits|credit balance/i;
const PLAN_LIMIT = /(usage|session|weekly|daily|monthly|quota|\d+[\s-]?hour)[\s_-]{0,3}limit|(reached|hit) your [a-z -]{0,24}limit|quota exceeded|exceeded your [a-z ]{0,24}quota|allowance/i;
const LIMIT_SIGNATURE = /(session|weekly|usage|rate|quota|message|token)[\s_-]{0,3}limit|limit reached|reached your limit|too many requests|rate[\s_-]?limited|quota exceeded|exceeded your [a-z ]{0,24}quota|resets? (at|in|on)\b/i;
const MAX_RETRY_PAUSE_MS = 5 * 60 * 1000;
const FIRST_RETRY_PAUSE_MS = 5_000;
/** The shortest pause after a provider refused again at the very time it had named: 1, 2, 4 ... seconds, at most a minute. */
const LONGEST_REPEATED_FLOOR_MS = 60_000;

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

/** The subset of a normalized error this module reads. */
interface RetryErrorFacts {
  status?: number;
  code?: string;
  /** The error itself knows whether it ends without anybody doing something. */
  transient?: boolean;
  message: string;
  retryAfter?: unknown;
  retryAfterMs?: number;
}

/** Routers put the HTTP status of the provider behind them into the code of an answer that was itself delivered. */
function relayedStatus(code: unknown): number | undefined {
  const status = numberField(code);
  return status !== undefined && status >= 400 && status < 600 ? status : undefined;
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
    status: numberField(details.status) ?? numberField(details.statusCode) ?? relayedStatus(details.code),
    code: stringField(details.code) ?? stringField(details.type) ?? stringField(root.code),
    ...(typeof details.transient === 'boolean' ? { transient: details.transient } : {}),
    message,
    retryAfter: details.retryAfter,
    retryAfterMs: numberField(details.retryAfterMs),
  };
}

/**
 * True when a provider error says the account's usage, rate or credit limit
 * is reached, so hints about model names or keys would only mislead.
 */
export function looksLikeUsageLimit(error: { status?: number; code?: string; type?: string; message?: string } | undefined): boolean {
  if (!error) return false;
  if (error.status === 429) return true;
  const text = `${error.code ?? ''} ${error.type ?? ''} ${error.message ?? ''}`;
  return LIMIT_SIGNATURE.test(text) || NEEDS_MONEY.test(text) || /allowance/i.test(text);
}

/** When a usage limit says it resets, e.g. "resets in 3 hours", "try again at 3:05 PM" or, as Codex says it, "try again at Jan 1st, 2030 12:00 AM". */
export function usageLimitResetAt(message: string, now: number = Date.now()): number | undefined {
  const relative = /\b(?:in|after)\s+(\d+(?:\.\d+)?)\s*(second|minute|hour|day)s?\b/i.exec(message);
  if (relative) {
    const unit = { second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000 }[relative[2].toLowerCase() as 'second'];
    return now + Math.round(Number(relative[1]) * unit);
  }
  const iso = /\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)\b/.exec(message);
  if (iso) {
    const at = Date.parse(iso[1]);
    if (Number.isFinite(at) && at > now) return at;
  }
  const inUtc = /\b(\d{4}-\d{2}-\d{2}) at (\d{2}:\d{2}) UTC\b/.exec(message);
  if (inUtc) {
    const at = Date.parse(`${inUtc[1]}T${inUtc[2]}Z`);
    if (at > now) return at;
  }
  const onClock = /\bat (?:([A-Z][a-z]{2} \d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}:\d{2} [AP]M)\b/.exec(message);
  if (onClock) {
    const day = onClock[1] ? `${onClock[1]}, ${onClock[2]}` : new Date(now).toDateString();
    const at = Date.parse(`${day} ${onClock[3]}`);
    if (Number.isFinite(at) && at > now) return at;
  }
  return undefined;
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

/** The provider takes no more work of this account until its plan starts anew. Only for an error that `planAutomaticRetry` calls final. */
export function isPlanUsedUp(error: unknown): boolean {
  const { status, code, message } = extractRetryErrorFacts(error);
  const text = `${code ?? ''} ${message}`;
  if (isContextOverflowText(text) || (NEEDS_MONEY.test(text) && usageLimitResetAt(message) === undefined)) return false;
  return status === 429 || ((status === undefined || status === 400 || status === 403) && PLAN_LIMIT.test(text));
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

const isTemporaryStatus = (status: number): boolean =>
  TEMPORARY_REFUSALS.has(status) || (status >= 500 && !NEVER_SERVED.has(status));

export function planAutomaticRetry(
  error: unknown,
  options: { now?: number; retriesUsed?: number } = {},
): AutomaticRetryPlan | undefined {
  const now = options.now ?? Date.now();
  const facts = extractRetryErrorFacts(error);
  const text = `${facts.code ?? ''} ${facts.message}`;
  const retriesUsed = options.retriesUsed ?? 0;
  const passes = facts.transient ?? (facts.status !== undefined && isTemporaryStatus(facts.status));
  if (!passes && (facts.transient === false || (facts.status !== undefined && facts.status < 500))) return undefined;
  if (isContextOverflowText(text)) return undefined;
  if (facts.code && PERMANENT_CONNECTION_CODE.test(facts.code)) return undefined;
  const announced = announcedDelayMs(facts, now);
  if (announced === undefined) {
    if (!facts.transient && NOT_BUSY_SIGNATURE.test(text)) return undefined;
    const interrupted = [
      'provider_response_not_completed', 'provider_stream_incomplete',
      'server_error', 'internal_server_error', 'temporarily_unavailable',
    ].includes(facts.code ?? '');
    if (!passes && !interrupted && !isProviderBusyFailure(error) && !UNREACHABLE_SIGNATURE.test(text)) return undefined;
  }
  const repeatedFloorMs = retriesUsed === 0 ? 0 : Math.min(LONGEST_REPEATED_FLOOR_MS, 1_000 * 2 ** (retriesUsed - 1));
  const delayMs = announced === undefined ? busyRetryDelayMs(retriesUsed) : Math.max(announced, repeatedFloorMs);
  return {
    delayMs,
    retryAt: now + delayMs,
    reason: facts.status === 429 || facts.status === 529 ? 'session_limit' : 'provider_interruption',
    status: facts.status,
    code: facts.code,
  };
}

const RETRY_WAIT_POLL_MS = 250;
/** The longest wait one Node timer can represent; longer ones fire at once. */
export const MAX_TIMER_MS = 2 ** 31 - 1;

export async function waitForRetryWindow(
  delayMs: number,
  options: { signal?: AbortSignal; shouldAbort?: () => boolean; pollMs?: number; wake?: (goOn: () => void) => () => void } = {},
): Promise<'ready' | 'aborted'> {
  const { signal, shouldAbort } = options;
  if (signal?.aborted || shouldAbort?.()) return 'aborted';
  if (delayMs <= 0) return 'ready';

  return new Promise<'ready' | 'aborted'>((resolve) => {
    const deadline = Date.now() + delayMs;
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let poll: NodeJS.Timeout | undefined;
    const stopListening = options.wake?.(() => settle('ready'));

    const settle = (outcome: 'ready' | 'aborted') => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (poll) clearInterval(poll);
      stopListening?.();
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
