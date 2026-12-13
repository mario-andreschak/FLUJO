/**
 * A provider that is only too busy (Anthropic's organization-concurrency 429,
 * an "overloaded" 529) is retried with growing pauses even without a
 * Retry-After (#1706). Used-up credits and usage limits stay final. A 429 or
 * 503 that says when to come back is followed until the waits reach half an
 * hour.
 */
import {
  COME_BACK_WAIT_BUDGET_MS,
  MAX_AUTOMATIC_MODEL_RETRIES,
  MAX_BUSY_RETRIES,
  MAX_COME_BACK_RETRIES,
  busyRetryDelayMs,
  comeBackFloorMs,
  isProviderBusyFailure,
  mayFollowRetryPlan,
  noteRetryPlanFollowed,
  planAutomaticRetry,
  waitForRetryWindow,
  type AutomaticRetryPlan,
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

/** How many times a call is retried, and how long it waits in all, when every answer is the same failure. */
function followAll(failure: unknown, now = 0): { retries: number; waitedMs: number } {
  const used = { retries: 0, waitedMs: 0 };
  for (;;) {
    const plan = planAutomaticRetry(failure, { now, retriesUsed: used.retries });
    if (!plan || !mayFollowRetryPlan(plan, used)) return used;
    used.retries += 1;
    used.waitedMs += plan.delayMs;
  }
}

describe('a busy provider that says when to come back', () => {
  it.each([429, 503])('follows the Retry-After of a %s up to fifteen minutes a wait', (status) => {
    const plan = planAutomaticRetry({ message: 'busy', details: { status, retryAfter: '900' } }, { now: 0 });
    expect(plan).toMatchObject({ delayMs: 900_000, retryAt: 900_000, status, waitBudgetMs: COME_BACK_WAIT_BUDGET_MS });
    expect(plan?.reason).toBe(status === 429 ? 'session_limit' : 'provider_interruption');
  });

  it('reads the Retry-After as an HTTP date too', () => {
    const now = Date.UTC(2026, 11, 13, 12, 0, 0);
    const retryAfter = new Date(now + 120_000).toUTCString();
    expect(planAutomaticRetry({ message: 'busy', details: { status: 503, retryAfter } }, { now })).toMatchObject({ delayMs: 120_000 });
  });

  it('keeps asking until the waits add up to half an hour, however many tries that takes', () => {
    expect(COME_BACK_WAIT_BUDGET_MS).toBe(30 * 60 * 1000);
    expect(followAll({ message: 'Too Many Requests', details: { status: 429, retryAfter: '900' } })).toEqual({ retries: 2, waitedMs: 1_800_000 });
    expect(followAll({ message: 'busy', details: { status: 503, retryAfter: '60' } })).toEqual({ retries: 30, waitedMs: 1_800_000 });
    expect(followAll({ message: 'busy', details: { status: 429, retryAfter: '700' } })).toEqual({ retries: 2, waitedMs: 1_400_000 });
  });

  it('never asks in a tight loop: the shortest wait starts at a second and doubles up to a minute', () => {
    expect(planAutomaticRetry({ message: 'busy', details: { status: 429, retryAfter: '0' } }, { now: 0 })?.delayMs).toBe(1_000);
    expect([0, 1, 2, 3, 4, 5, 6, 7, 50].map(comeBackFloorMs)).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
    // A provider that keeps saying "now" is asked 34 times in the half hour, not 1,800 times.
    const now = followAll({ message: 'busy', details: { status: 429, retryAfter: '0' } });
    expect(now).toEqual({ retries: 34, waitedMs: 1_743_000 });
    expect(now.retries).toBeLessThan(MAX_COME_BACK_RETRIES);
    // A short Retry-After is followed as given while it is longer than the shortest wait.
    const fiveSeconds = { message: 'busy', details: { status: 503, retryAfter: '5' } };
    expect([0, 1, 2, 3, 4].map(retriesUsed => planAutomaticRetry(fiveSeconds, { now: 0, retriesUsed })?.delayMs))
      .toEqual([5_000, 5_000, 5_000, 8_000, 16_000]);
  });

  it('stops a come-back plan at its hard number of tries even with time left', () => {
    const plan = planAutomaticRetry({ message: 'busy', details: { status: 429, retryAfter: '1' } }, { now: 0, retriesUsed: 0 })!;
    expect(mayFollowRetryPlan(plan, { retries: MAX_COME_BACK_RETRIES - 1, waitedMs: 0 })).toBe(true);
    expect(mayFollowRetryPlan(plan, { retries: MAX_COME_BACK_RETRIES, waitedMs: 0 })).toBe(false);
  });

  it('counts a followed plan against the call', () => {
    const used = { retries: 2, waitedMs: 10_000 };
    noteRetryPlanFollowed(used, { delayMs: 5_000, retryAt: 5_000, reason: 'session_limit', maxRetries: 6 });
    expect(used).toEqual({ retries: 3, waitedMs: 15_000 });
  });

  it('keeps the earlier rules without a usable Retry-After', () => {
    const starting = planAutomaticRetry({ message: 'Service unavailable', details: { status: 503 } }, { now: 0 });
    expect(starting).toMatchObject({ delayMs: 5_000, maxRetries: MAX_AUTOMATIC_MODEL_RETRIES });
    expect(starting?.waitBudgetMs).toBeUndefined();
    expect(followAll({ message: 'Service unavailable', details: { status: 503 } })).toEqual({ retries: 3, waitedMs: 60_000 });
    // Longer than fifteen minutes is not a "come back"; a 503 waits its usual 40 seconds at most.
    expect(followAll({ message: 'busy', details: { status: 503, retryAfter: '3600' } })).toEqual({ retries: 3, waitedMs: 120_000 });
    expect(planAutomaticRetry({ message: 'Bad gateway', details: { status: 502, retryAfter: '10' } }, { now: 0 })?.waitBudgetMs).toBeUndefined();
    const busy = planAutomaticRetry(concurrency429, { now: 0 });
    expect(busy).toMatchObject({ maxRetries: MAX_BUSY_RETRIES });
    expect(busy?.waitBudgetMs).toBeUndefined();
  });

  it('keeps credit and usage-limit wording on the earlier rules', () => {
    const quota = { message: 'You exceeded your current quota.', details: { status: 429, code: 'insufficient_quota', retryAfter: '30' } };
    expect(planAutomaticRetry(quota, { now: 0 })?.waitBudgetMs).toBeUndefined();
    expect(followAll(quota)).toEqual({ retries: MAX_AUTOMATIC_MODEL_RETRIES, waitedMs: 90_000 });
    const usage = { message: 'Usage limit reached. Resets at 5pm.', details: { status: 429, retryAfter: '600' } };
    expect(followAll(usage)).toEqual({ retries: MAX_AUTOMATIC_MODEL_RETRIES, waitedMs: 1_800_000 });
    expect(planAutomaticRetry(usage, { now: 0 })?.waitBudgetMs).toBeUndefined();
  });

  it('stops a counted plan at its number of tries', () => {
    const plan = { delayMs: 5_000, retryAt: 5_000, reason: 'provider_interruption', maxRetries: 3 } satisfies AutomaticRetryPlan;
    expect(mayFollowRetryPlan(plan, { retries: 2, waitedMs: 999_999_999 })).toBe(true);
    expect(mayFollowRetryPlan(plan, { retries: 3, waitedMs: 0 })).toBe(false);
  });
});

describe('the wait before asking again', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('ends at once on Stop and leaves no timer behind', async () => {
    const controller = new AbortController();
    const wait = waitForRetryWindow(15 * 60 * 1000, { signal: controller.signal, shouldAbort: () => false });
    await jest.advanceTimersByTimeAsync(60_000);
    controller.abort();
    await expect(wait).resolves.toBe('aborted');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('ends on the polled Stop flag too', async () => {
    let stopped = false;
    const wait = waitForRetryWindow(15 * 60 * 1000, { shouldAbort: () => stopped });
    stopped = true;
    await jest.advanceTimersByTimeAsync(300);
    await expect(wait).resolves.toBe('aborted');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('leaves no timer behind after a full wait', async () => {
    const wait = waitForRetryWindow(5_000, { signal: new AbortController().signal, shouldAbort: () => false });
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(wait).resolves.toBe('ready');
    expect(jest.getTimerCount()).toBe(0);
  });
});
