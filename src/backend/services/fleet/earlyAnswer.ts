import type { FleetProblem } from '@/shared/types/fleet';
import { FleetError, problemFrom } from './errors';
import { wasNeverDelivered } from './inbox';
import { FRAMED_MARK, hasNoBody, headersToRecord, isFleetProblem, recordToHeaders, RPC_MARK } from './wire';

/**
 * Answers that start at once (docs/features/fleet.md, "Transport"). A proxy in front of a machine (RunPod's, a
 * Cloudflare tunnel, a gateway) gives up on an answer that has not started within about 100 seconds, while a
 * question to another machine may think for an hour. A caller that sends `x-flujo-fleet-early: 1` gets `200` with
 * `x-flujo-fleet-framed: 1` at once. Its body is a newline at once and every 15 seconds while the call runs, then
 * one line of JSON with the real status and headers (or the fleet problem), then the real body.
 */

export const EARLY_HEADER = 'x-flujo-fleet-early';
export const STILL_WORKING_MS = 15_000;
const SILENT_MS = 8 * STILL_WORKING_MS;
const NEWLINE = 0x0a;

interface Head {
  status: number;
  statusText?: string;
  headers: Record<string, string>;
}

interface Refused {
  problem: FleetProblem;
  undelivered?: boolean;
}

interface Outcome {
  line: string;
  body: ReadableStream<Uint8Array> | null;
}

export function wantsEarlyAnswer(request: Request): boolean {
  return request.headers.get(EARLY_HEADER) === '1';
}

function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(undefined), ms);
    timer.unref?.();
    void work.then(value => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

function outcomeOf(work: Promise<Response>): Promise<Outcome> {
  return work.then(
    response => {
      const head: Head = { status: response.status, statusText: response.statusText, headers: headersToRecord(response.headers) };
      return { line: JSON.stringify(head), body: response.body };
    },
    (error: unknown) => {
      const refused: Refused = { problem: problemFrom(error), ...(wasNeverDelivered(error) ? { undelivered: true } : {}) };
      return { line: JSON.stringify(refused), body: null };
    },
  );
}

/** `work`'s answer as an early answer; `stop` ends the work when the caller goes away. */
export function earlyAnswer(rpcId: string, work: Promise<Response>, stop: () => void): Response {
  const settled = outcomeOf(work);
  let ready: Outcome | undefined;
  void settled.then(outcome => { ready = outcome; });
  const encoder = new TextEncoder();
  let opened = false;
  let cancelled = false;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (reader) {
        const next = await reader.read();
        if (cancelled) return;
        if (next.done) controller.close();
        else controller.enqueue(next.value);
        return;
      }
      const outcome = opened ? ready ?? await within(settled, STILL_WORKING_MS) : undefined;
      opened = true;
      if (cancelled) return;
      if (!outcome) {
        controller.enqueue(new Uint8Array([NEWLINE]));
        return;
      }
      controller.enqueue(encoder.encode(`${outcome.line}\n`));
      if (outcome.body) reader = outcome.body.getReader();
      else controller.close();
    },
    async cancel(reason) {
      cancelled = true;
      stop();
      if (reader) await reader.cancel(reason).catch(() => undefined);
      else void settled.then(outcome => outcome.body?.cancel(reason)).catch(() => undefined);
    },
  }, { highWaterMark: 0 });
  return new Response(body, {
    status: 200,
    headers: {
      [RPC_MARK]: rpcId,
      [FRAMED_MARK]: '1',
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store, no-transform',
      'x-accel-buffering': 'no',
    },
  });
}

/** The early answer ended or broke before the real answer started. */
export class AnswerLost extends Error {}

/** The other machine's fleet layer refused the call inside an early answer. */
export class EarlyRefusal extends Error {
  constructor(readonly problem: FleetProblem, readonly undelivered: boolean) {
    super(problem.detail ? `${problem.message} ${problem.detail}` : problem.message);
  }
}

function joined(first: Uint8Array, second: Uint8Array): Uint8Array {
  if (first.byteLength === 0) return second;
  const both = new Uint8Array(first.byteLength + second.byteLength);
  both.set(first, 0);
  both.set(second, first.byteLength);
  return both;
}

function answerFrom(line: string, rest: Uint8Array, reader: ReadableStreamDefaultReader<Uint8Array>): Response {
  let value: Partial<Head & Refused>;
  try {
    value = JSON.parse(line) as Partial<Head & Refused>;
  } catch {
    throw new AnswerLost('The start of the answer could not be read.');
  }
  if (isFleetProblem(value.problem)) throw new EarlyRefusal(value.problem, value.undelivered === true);
  const status = value.status;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) {
    throw new AnswerLost('The start of the answer has no status.');
  }
  const init = { status, ...(value.statusText ? { statusText: value.statusText } : {}), headers: recordToHeaders(value.headers) };
  if (hasNoBody(status)) {
    void reader.cancel().catch(() => undefined);
    return new Response(null, init);
  }
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      if (rest.byteLength > 0) controller.enqueue(rest.slice());
    },
    async pull(controller) {
      const next = await reader.read();
      if (next.done) controller.close();
      else controller.enqueue(next.value);
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(body, init);
}

/**
 * The real answer inside an early answer, waiting at most `waitMs` for it to start. Any other answer comes back as
 * it is. Throws PEER_TIMEOUT when the wait is over or `signal` cancels it, EarlyRefusal for the other machine's
 * fleet problem, AnswerLost when the answer ended, broke or went silent before it started.
 */
export async function openEarlyAnswer(response: Response, waitMs: number, signal?: AbortSignal): Promise<Response> {
  if (response.headers.get(FRAMED_MARK) !== '1') return response;
  if (!response.body) throw new AnswerLost('The answer was empty.');
  const reader = response.body.getReader();
  let stopped: 'timeout' | 'cancelled' | 'silent' | undefined;
  const stop = (why: 'timeout' | 'cancelled' | 'silent') => {
    stopped ??= why;
    void reader.cancel().catch(() => undefined);
  };
  const timer = setTimeout(() => stop('timeout'), waitMs);
  timer.unref?.();
  const silence = setTimeout(() => stop('silent'), SILENT_MS);
  silence.unref?.();
  const onAbort = () => stop('cancelled');
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) onAbort();
  const stoppedError = () => (stopped === 'silent'
    ? new AnswerLost(`The other machine said nothing for ${SILENT_MS / 60_000} minutes.`)
    : stopped === 'cancelled'
    ? FleetError.of('PEER_TIMEOUT', 'The call was cancelled.')
    : FleetError.of('PEER_TIMEOUT', 'The other machine did not answer in time.', { detail: `No answer within ${Math.round(waitMs / 1000)} seconds.` }));
  try {
    let pending: Uint8Array = new Uint8Array(0);
    for (;;) {
      let next: ReadableStreamReadResult<Uint8Array>;
      try {
        next = await reader.read();
      } catch (error) {
        if (stopped) throw stoppedError();
        throw new AnswerLost(error instanceof Error ? error.message : String(error));
      }
      if (stopped) throw stoppedError();
      if (next.done) throw new AnswerLost('The answer ended before it started.');
      silence.refresh();
      pending = joined(pending, next.value);
      let start = 0;
      while (start < pending.byteLength && pending[start] === NEWLINE) start += 1;
      const end = pending.indexOf(NEWLINE, start);
      if (end === -1) {
        pending = pending.subarray(start);
        continue;
      }
      return answerFrom(new TextDecoder().decode(pending.subarray(start, end)), pending.subarray(end + 1), reader);
    }
  } finally {
    clearTimeout(timer);
    clearTimeout(silence);
    signal?.removeEventListener('abort', onAbort);
  }
}
