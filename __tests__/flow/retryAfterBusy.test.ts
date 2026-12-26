/**
 * Busy and unreachable providers keep being tried until Stop. A provider's
 * Retry-After is followed exactly, even when it names a long wait.
 */
import {
  busyRetryDelayMs,
  isProviderBusyFailure,
  planAutomaticRetry,
  waitForRetryWindow,
} from '@/backend/execution/flow/retryAfter';

const concurrency429 = {
  message: "This request would exceed your organization's rate limit of 5 concurrent connections.",
  details: { status: 429, code: 'rate_limit_error' },
};

it('treats busy and unreachable provider replies as retryable', () => {
  expect(isProviderBusyFailure(concurrency429)).toBe(true);
  expect(isProviderBusyFailure({ message: 'Overloaded', details: { status: 529, code: 'overloaded_error' } })).toBe(true);
  expect(planAutomaticRetry({ message: 'Service unavailable', details: { status: 503 } }, { retriesUsed: 100 }))
    .toMatchObject({ reason: 'provider_interruption' });
});

it('keeps used-up credits, quotas and usage limits final', () => {
  expect(isProviderBusyFailure({ message: 'You exceeded your current quota, please check your plan.', details: { status: 429, code: 'insufficient_quota' } })).toBe(false);
  expect(planAutomaticRetry({ message: 'You exceeded your current quota.', details: { status: 429, code: 'insufficient_quota' } })).toBeUndefined();
  expect(planAutomaticRetry({ message: 'Usage limit reached. Resets at 5pm.', details: { status: 429 } })).toBeUndefined();
});

it('uses the exact named wait even when the provider also says the usage limit was reached', () => {
  expect(planAutomaticRetry({
    message: 'Usage limit reached. Resets later.',
    details: { status: 429, retryAfter: '7200' },
  }, { now: 0 })).toMatchObject({ delayMs: 7_200_000, retryAt: 7_200_000 });
});

it('grows unannounced pauses up to five minutes without ending by a retry count', () => {
  expect(busyRetryDelayMs(0, 0)).toBe(4_000);
  expect(busyRetryDelayMs(0, 1)).toBe(6_000);
  expect(busyRetryDelayMs(99, 0.5)).toBe(300_000);

  for (const retriesUsed of [0, 6, 40, 1_000]) {
    const plan = planAutomaticRetry(concurrency429, { now: 0, retriesUsed });
    expect(plan).toBeDefined();
    expect(plan).not.toHaveProperty('maxRetries');
    expect(plan).not.toHaveProperty('waitBudgetMs');
  }

  expect(planAutomaticRetry({ message: 'Service unavailable', details: { status: 503 } }, { now: 0, retriesUsed: 1_000 }))
    .toMatchObject({ delayMs: 300_000 });
});

it('tries again after a provider request timer reaches the largest delay Node can represent', () => {
  expect(planAutomaticRetry({ message: 'Request timed out', details: { code: 'ETIMEDOUT' } }, { now: 0 }))
    .toMatchObject({ reason: 'provider_interruption', retryAt: expect.any(Number) });
});

it.each([429, 503])('uses the exact Retry-After from a %s response however long it is', (status) => {
  expect(planAutomaticRetry({ message: 'busy', details: { status, retryAfter: '3600' } }, { now: 0 }))
    .toMatchObject({ delayMs: 3_600_000, retryAt: 3_600_000, status });
  expect(planAutomaticRetry({ message: 'busy', details: { status, retryAfter: '0' } }, { now: 0 }))
    .toMatchObject({ delayMs: 0, retryAt: 0, status });
});

it.each([
  [400, 'The request timed out while the image was downloaded'],
  [400, 'This model has no capacity for this many tokens'],
  [401, 'Connection refused'],
  [404, 'try again later'],
])('shows a refused request (%s) at once whatever its text says', (status, message) => {
  expect(planAutomaticRetry({ message, details: { status } })).toBeUndefined();
  expect(planAutomaticRetry({ message, details: { status, retryAfter: '5' } })).toBeUndefined();
});

it('asks again less and less often when a provider refuses at the very time it named', () => {
  const delays = [0, 1, 2, 3, 6, 7, 40].map(retriesUsed =>
    planAutomaticRetry({ message: 'busy', details: { status: 429, retryAfter: '0' } }, { now: 0, retriesUsed })?.delayMs);
  expect(delays).toEqual([0, 1_000, 2_000, 4_000, 32_000, 60_000, 60_000]);
  expect(planAutomaticRetry({ message: 'busy', details: { status: 429, retryAfter: '600' } }, { now: 0, retriesUsed: 40 })?.delayMs).toBe(600_000);
});

it.each(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'UND_ERR_SOCKET', 'connection_error'])('waits for an address that does not answer (%s)', (code) => {
  expect(planAutomaticRetry({ message: 'Connection error.', details: { code } })).toBeDefined();
});

it.each(['CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_INVALID_URL'])('does not wait for a connection no wait can repair (%s)', (code) => {
  expect(planAutomaticRetry({ message: 'Connection error.', details: { code } })).toBeUndefined();
});

it('reads Retry-After as an HTTP date exactly', () => {
  const now = Date.UTC(2026, 11, 13, 12, 0, 0);
  const retryAfter = new Date(now + 120_000).toUTCString();
  expect(planAutomaticRetry({ message: 'busy', details: { status: 503, retryAfter } }, { now }))
    .toMatchObject({ delayMs: 120_000, retryAt: now + 120_000 });
});

describe('the wait before asking again', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('ends at once on Stop and leaves no timer behind', async () => {
    const controller = new AbortController();
    const wait = waitForRetryWindow(60 * 60 * 1000, { signal: controller.signal, shouldAbort: () => false });
    await jest.advanceTimersByTimeAsync(60_000);
    controller.abort();
    await expect(wait).resolves.toBe('aborted');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('ends at once when the machine it waits for is back', async () => {
    const stopListening = jest.fn();
    let isBack = () => {};
    const wait = waitForRetryWindow(60 * 60 * 1000, { shouldAbort: () => false, wake: goOn => { isBack = goOn; return stopListening; } });
    isBack();
    await expect(wait).resolves.toBe('ready');
    expect(stopListening).toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('ends on the polled Stop flag too', async () => {
    let stopped = false;
    const wait = waitForRetryWindow(60 * 60 * 1000, { shouldAbort: () => stopped });
    stopped = true;
    await jest.advanceTimersByTimeAsync(300);
    await expect(wait).resolves.toBe('aborted');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('waits beyond the largest Node timer without returning early', async () => {
    const delay = 2_147_483_647 + 5_000;
    let finished = false;
    const wait = waitForRetryWindow(delay).then(result => {
      finished = true;
      return result;
    });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(finished).toBe(false);
    await jest.advanceTimersByTimeAsync(delay - 60_000);
    await expect(wait).resolves.toBe('ready');
    expect(jest.getTimerCount()).toBe(0);
  });
});
