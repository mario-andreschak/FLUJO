import { planAutomaticRetry } from '@/backend/execution/flow/retryAfter';

beforeEach(() => jest.spyOn(Math, 'random').mockReturnValue(0.5));
afterEach(() => jest.restoreAllMocks());

it.each(['server_error', 'provider_response_not_completed', 'provider_stream_incomplete', 'internal_server_error'])(
  'plans continuing recovery for %s with growing pauses', code => {
    expect(planAutomaticRetry({ message: 'interrupted', details: { code } }, { now: 100, retriesUsed: 0 }))
      .toMatchObject({ delayMs: 5_000, retryAt: 5_100, reason: 'provider_interruption' });
    expect(planAutomaticRetry({ message: 'interrupted', details: { code } }, { retriesUsed: 2 })?.delayMs).toBe(20_000);
  });

it.each(['invalid_prompt', 'insufficient_quota', 'context_length_exceeded', 'invalid_api_key', 'content_filter'])(
  'does not blindly replay %s', code => {
    expect(planAutomaticRetry({ message: 'failed', details: { code } })).toBeUndefined();
  });

// A 429 is a busy answer: it is retried with growing pauses (#1706, retryAfterBusy.test.ts).
it.each([400, 401, 402, 403])('does not turn HTTP %s into an interruption retry', status => {
  expect(planAutomaticRetry({ message: 'failed', details: { code: 'server_error', status } })).toBeUndefined();
});

// #757: vLLM answered "503 status code (no body)" while it loaded its model, and the run ended.
it.each([500, 502, 503, 504])('keeps waiting for a model server that answers HTTP %s while it starts', status => {
  const failure = { message: `${status} status code (no body)`, details: { status } };
  const delays = [0, 1, 2].map(retriesUsed => planAutomaticRetry(failure, { now: 100, retriesUsed }));
  expect(delays.map(plan => plan?.reason)).toEqual(['provider_interruption', 'provider_interruption', 'provider_interruption']);
  expect(delays.map(plan => plan?.delayMs)).toEqual([5_000, 10_000, 20_000]);
  expect(delays[0]?.retryAt).toBe(5_100);
});

it('does not ask again when the server fails because the request is too long or of a kind it does not know', () => {
  expect(planAutomaticRetry({ message: 'the request exceeds the context size: maximum context length is 8192', details: { status: 500 } })).toBeUndefined();
  expect(planAutomaticRetry({ message: 'Not implemented', details: { status: 501 } })).toBeUndefined();
});

it('follows the exact Retry-After a starting model server announces however long it is', () => {
  expect(planAutomaticRetry({ message: 'unavailable', details: { status: 503, retryAfter: '2' } }, { now: 0 })?.delayMs).toBe(2_000);
  expect(planAutomaticRetry({ message: 'unavailable', details: { status: 503, retryAfter: '3600' } }, { now: 0 })?.delayMs).toBe(3_600_000);
});
