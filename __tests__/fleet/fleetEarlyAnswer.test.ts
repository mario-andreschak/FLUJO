/**
 * Answers that start at once (#1894): RunPod's proxy and Cloudflare tunnels give up on an answer that has not
 * started within about 100 seconds, so a fleet call answers 200 at once, sends a newline while it runs, and puts
 * the real status, headers and body after it.
 */

import { FleetError } from '@/backend/services/fleet/errors';
import {
  AnswerLost, EarlyRefusal, earlyAnswer, openEarlyAnswer, STILL_WORKING_MS,
} from '@/backend/services/fleet/earlyAnswer';
import { LONGEST_CALL_MS } from '@/backend/services/fleet/patientFetch';
import { neverDelivered } from '@/backend/services/fleet/inbox';
import { FRAMED_MARK, RPC_MARK } from '@/backend/services/fleet/wire';

function deferred<T>(): { promise: Promise<T>; resolve(value: T): void; reject(error: unknown): void } {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const text = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

describe('an early answer', () => {
  it('starts at once with the fleet mark, then carries the real status, headers and body', async () => {
    const work = deferred<Response>();
    const answer = earlyAnswer('rpc-1', work.promise, () => undefined);
    expect(answer.status).toBe(200);
    expect(answer.headers.get(RPC_MARK)).toBe('rpc-1');
    expect(answer.headers.get(FRAMED_MARK)).toBe('1');
    expect(answer.headers.get('cache-control')).toContain('no-transform');
    const reader = answer.body!.getReader();
    expect(text((await reader.read()).value)).toBe('\n');
    work.resolve(new Response('the real body', { status: 201, headers: { 'content-type': 'text/plain', 'x-thing': 'yes' } }));
    const head = JSON.parse(text((await reader.read()).value)) as { status: number; headers: Record<string, string> };
    expect(head).toMatchObject({ status: 201, headers: { 'content-type': 'text/plain', 'x-thing': 'yes' } });
    expect(text((await reader.read()).value)).toBe('the real body');
    expect((await reader.read()).done).toBe(true);
  });

  it('sends a newline every 15 seconds while the call runs, so no proxy on the way gives up', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    try {
      const answer = earlyAnswer('rpc-2', new Promise<Response>(() => undefined), () => undefined);
      const reader = answer.body!.getReader();
      expect(text((await reader.read()).value)).toBe('\n');
      const next = reader.read();
      await jest.advanceTimersByTimeAsync(STILL_WORKING_MS);
      expect(text((await next).value)).toBe('\n');
      await reader.cancel();
    } finally {
      jest.useRealTimers();
    }
  });

  it('is waited for as long as the other machine says it is at work, and given up when it goes silent', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    try {
      let say: () => void = () => undefined;
      const answer = new Response(new ReadableStream<Uint8Array>({
        start(controller) { say = () => controller.enqueue(new TextEncoder().encode('\n')); },
      }), { headers: { [FRAMED_MARK]: '1' } });
      let outcome: unknown;
      void openEarlyAnswer(answer, LONGEST_CALL_MS).catch((error: unknown) => { outcome = error; });
      for (let passed = 0; passed < 3 * 60 * 60_000; passed += STILL_WORKING_MS) {
        say();
        await jest.advanceTimersByTimeAsync(STILL_WORKING_MS);
      }
      expect(outcome).toBeUndefined();
      await jest.advanceTimersByTimeAsync(3 * 60_000);
      expect(outcome).toBeInstanceOf(AnswerLost);
    } finally {
      jest.useRealTimers();
    }
  });

  it('stops the work when the caller goes away', async () => {
    const stop = jest.fn();
    const answer = earlyAnswer('rpc-3', new Promise<Response>(() => undefined), stop);
    await answer.body!.cancel();
    expect(stop).toHaveBeenCalledTimes(1);
  });
});

describe('opening an early answer', () => {
  it('gives back the real answer as it streams, and any other answer as it is', async () => {
    const work = deferred<Response>();
    const opening = openEarlyAnswer(earlyAnswer('rpc-4', work.promise, () => undefined), 5000);
    work.resolve(new Response('hello', { status: 202, headers: { 'set-cookie': 'a=1' } }));
    const response = await opening;
    expect(response.status).toBe(202);
    expect(response.headers.get('set-cookie')).toBe('a=1');
    expect(await response.text()).toBe('hello');
    const plain = new Response('plain');
    expect(await openEarlyAnswer(plain, 5000)).toBe(plain);
  });

  it('passes the other machine\'s fleet problem back, and says when the call never left a relay', async () => {
    const refused = openEarlyAnswer(earlyAnswer('rpc-5', Promise.reject(FleetError.of('SCOPE_DENIED', 'Not allowed.')), () => undefined), 5000);
    await expect(refused).rejects.toMatchObject({ problem: { code: 'SCOPE_DENIED' }, undelivered: false });
    await expect(refused).rejects.toBeInstanceOf(EarlyRefusal);
    const stuck = neverDelivered(FleetError.of('PEER_UNREACHABLE', 'No open line here.'));
    const relayed = openEarlyAnswer(earlyAnswer('rpc-6', Promise.reject(stuck), () => undefined), 5000);
    await expect(relayed).rejects.toMatchObject({ problem: { code: 'PEER_UNREACHABLE' }, undelivered: true });
  });

  it('waits only as long as the caller does, then stops the work there', async () => {
    const stop = jest.fn();
    const started = Date.now();
    const error = await openEarlyAnswer(earlyAnswer('rpc-7', new Promise<Response>(() => undefined), stop), 300).catch((caught: unknown) => caught);
    expect(Date.now() - started).toBeLessThan(3000);
    expect((error as FleetError).problem.code).toBe('PEER_TIMEOUT');
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('says the answer was lost when it ends before it starts', async () => {
    const cut = new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([10]));
        controller.close();
      },
    }), { headers: { [FRAMED_MARK]: '1', [RPC_MARK]: 'rpc-8' } });
    await expect(openEarlyAnswer(cut, 5000)).rejects.toBeInstanceOf(AnswerLost);
  });
});
