/**
 * Waiting for what a test needs, instead of sleeping a fixed time (#1626, #1627).
 *
 * A fixed sleep guesses how long the code under test takes; on a loaded CI
 * machine the guess is wrong and the test fails at random. These helpers wait
 * for the state itself. Jest's test timeout bounds every wait, so a state that
 * never comes still fails the test, with the test's own name. Once that test
 * has ended the wait stops, so it cannot run on into later tests, and it writes
 * down what never came: Jest itself only says that the time was up.
 *
 * Under jest fake timers that fake setImmediate too, advance them with
 * jest.advanceTimersByTimeAsync instead (these helpers refuse to run). A test
 * that stops only the clock may wait here for work in other processes.
 * Not for `test.concurrent`.
 */

/** A pause passes and is measured also in a test that stopped the clock. */
const { setTimeout: startPause } = jest.requireActual<typeof import('node:timers')>('node:timers');
const now = performance.now.bind(performance);

let finishedTests = 0;
try {
  beforeEach(() => { finishedTests++; });
  afterEach(() => { finishedTests++; });
  afterAll(() => { finishedTests++; });
} catch {
  // Imported while a test runs (a lazy require): Jest refuses new hooks then,
  // and the test's own timeout still bounds the wait.
}

/** Yield one event-loop turn: pending promise chains and I/O callbacks run first. */
export const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));

const QUICK_TURNS = 100;
const POLL_MS = 10;
/** A round that takes longer is slow because the machine is busy, which says nothing about what the test waits for. */
const COUNTED_MS = 100;

function assertRealTimers() {
  if ('clock' in setImmediate || jest.isMockFunction(setImmediate)) {
    throw new Error('waitUntil needs real timers. Under jest fake timers, use jest.advanceTimersByTimeAsync.');
  }
}

export interface WaitOptions {
  /** Give up after this long, where a time limit itself is what a test checks. Slow checks hardly count. */
  timeoutMs?: number;
  /** What is being waited for, for the error message. */
  waitingFor?: string;
}

/** Once a test has ended its page is empty, so a long wait reads it now and then: an open dialog first. A test of the server has no page, or a stand-in without words. */
const PAGE_READ_MS = 10_000;
export const wordsOfPage = () => 'querySelectorAll' in (globalThis.document ?? {})
  ? [...document.querySelectorAll('[role="dialog"]'), document.body].map(part => (part.textContent ?? '').replace(/\s+/g, ' ').trim()).join(' | ').slice(0, 1_500)
  : '';

/**
 * Resolve once `reached()` returns true. It checks once per event-loop turn at
 * first, then every few milliseconds, so work in other processes or threads
 * (a child process, a file watcher) can finish without this loop spinning. A
 * check that works itself (a request, reading files) leaves as much time again
 * to the work it waits for, instead of slowing it down.
 */
export async function waitUntil(
  reached: () => boolean | Promise<boolean>,
  { timeoutMs, waitingFor = 'the condition' }: WaitOptions = {},
): Promise<void> {
  assertRealTimers();
  const test = finishedTests;
  const { currentTestName: name } = expect.getState();
  let waitedMs = 0, page = '', readAgainMs = PAGE_READ_MS;
  for (let turn = 0, asked = now(); !(await reached()); turn++, waitedMs += Math.min(now() - asked, COUNTED_MS), asked = now()) {
    const checkMs = now() - asked;
    if (finishedTests !== test) {
      const ended = `Gave up waiting for ${waitingFor}: the test has ended${name ? ` (${name})` : ''}${page && `. The page said: ${page}`}`;
      process.stderr.write(`${ended}\n`);
      throw new Error(ended);
    }
    if (timeoutMs !== undefined && waitedMs > timeoutMs) {
      throw new Error(`Gave up waiting for ${waitingFor} after ${timeoutMs} ms`);
    }
    if (waitedMs >= readAgainMs) {
      page = wordsOfPage();
      readAgainMs = waitedMs + PAGE_READ_MS;
    }
    if (turn < QUICK_TURNS && checkMs < POLL_MS) await nextTurn();
    else await new Promise<void>(resolve => {
      startPause(resolve, Math.max(POLL_MS, checkMs)).unref();
    });
  }
}

/** Resolve once a jest mock has been called at least `count` times. */
export const waitForCalls = (mock: { mock: { calls: unknown[] } }, count = 1) =>
  waitUntil(() => mock.mock.calls.length >= count, { waitingFor: `${count} call(s) of the mock` });
