import { bindAccountStream, STREAM_RECHECK_MS } from '@/backend/services/accounts/stream';

const request = new Request('http://127.0.0.1/api/live');

function liveStream() {
  const cancelled = jest.fn();
  const body = new ReadableStream<Uint8Array>({ start: source => source.enqueue(new TextEncoder().encode('data: hello\n\n')), cancel: cancelled });
  return { cancelled, response: new Response(body, { headers: { 'content-type': 'text/event-stream' } }) };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

it('opens no stream for somebody who hung up before it began', async () => {
  const { response, cancelled } = liveStream();
  const recheck = jest.fn(async () => true);
  const answer = bindAccountStream(response, request, AbortSignal.abort(), recheck);
  expect(answer.body).toBeNull();
  await jest.advanceTimersByTimeAsync(3 * STREAM_RECHECK_MS);
  expect(cancelled).toHaveBeenCalledTimes(1);
  expect(recheck).not.toHaveBeenCalled();
});

it('ends a stream once its person may no longer see it', async () => {
  const { response, cancelled } = liveStream();
  let isAllowed = true;
  const reader = bindAccountStream(response, request, new AbortController().signal, async () => isAllowed).body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: hello\n\n');
  await jest.advanceTimersByTimeAsync(STREAM_RECHECK_MS);
  expect(cancelled).not.toHaveBeenCalled();
  isAllowed = false;
  const next = reader.read().then(() => 'goes on', (error: Error) => error.message);
  await jest.advanceTimersByTimeAsync(STREAM_RECHECK_MS);
  expect(await next).toBe('Stream authorization ended.');
  expect(cancelled).toHaveBeenCalledTimes(1);
});
