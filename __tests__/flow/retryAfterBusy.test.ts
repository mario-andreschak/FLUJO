/**
 * A provider that is only too busy (Anthropic's organization-concurrency 429,
 * an "overloaded" 529) is retried with growing pauses even without a
 * Retry-After (#1706). Used-up credits and usage limits stay final.
 */
import {
  MAX_AUTOMATIC_MODEL_RETRIES,
  MAX_BUSY_RETRIES,
  busyRetryDelayMs,
  isProviderBusyFailure,
  planAutomaticRetry,
} from '@/backend/execution/flow/retryAfter';

const concurrency429 = {
  message: "This request would exceed your organization's rate limit of 5 concurrent connections.",
  details: { status: 429, code: 'rate_limit_error' },
};

it('treats a concurrency 429 and an overloaded 529 as busy', () => {
  expect(isProviderBusyFailure(concurrency429)).toBe(true);
  expect(isProviderBusyFailure({ message: 'Overloaded', details: { status: 529, code: 'overloaded_error' } })).toBe(true);
  expect(isProviderBusyFailure({ message: 'Too Many Requests', details: { status: 429 } })).toBe(true);
});

it('keeps used-up credits, quotas and usage limits final', () => {
  expect(isProviderBusyFailure({ message: 'You exceeded your current quota, please check your plan.', details: { status: 429, code: 'insufficient_quota' } })).toBe(false);
  expect(isProviderBusyFailure({ message: 'Your credit balance is too low.', details: { status: 400 } })).toBe(false);
  expect(planAutomaticRetry({ message: 'You exceeded your current quota.', details: { status: 429, code: 'insufficient_quota' } })).toBeUndefined();
  expect(planAutomaticRetry({ message: 'Usage limit reached. Resets at 5pm.', details: { status: 429 } })).toBeUndefined();
});

it('plans growing pauses with its own, larger retry count', () => {
  const now = 1_000_000;
  const delays = Array.from({ length: MAX_BUSY_RETRIES }, (_, retriesUsed) => planAutomaticRetry(concurrency429, { now, retriesUsed }));
  for (const plan of delays) expect(plan).toMatchObject({ reason: 'session_limit', status: 429, maxRetries: MAX_BUSY_RETRIES });
  const bases = delays.map(plan => plan!.delayMs);
  expect(bases[0]).toBeGreaterThanOrEqual(4_000);
  expect(bases[0]).toBeLessThanOrEqual(6_000);
  expect(bases[MAX_BUSY_RETRIES - 1]).toBeGreaterThan(bases[0] * 10);
  expect(MAX_BUSY_RETRIES).toBeGreaterThan(MAX_AUTOMATIC_MODEL_RETRIES);
});

it('spreads the pause a little so many helpers do not ask again at the same moment', () => {
  expect(busyRetryDelayMs(0, 0)).toBe(4_000);
  expect(busyRetryDelayMs(0, 1)).toBe(6_000);
  expect(busyRetryDelayMs(99, 0.5)).toBe(240_000);
});

it('still follows a usable Retry-After first', () => {
  const plan = planAutomaticRetry({ message: 'rate limited', details: { status: 429, retryAfter: '7' } }, { now: 0 });
  expect(plan).toMatchObject({ delayMs: 7_000, reason: 'session_limit' });
});
