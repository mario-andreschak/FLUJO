/**
 * Waiting for what a test needs, instead of sleeping a fixed time (#1626, #1627).
 *
 * A fixed sleep guesses how long the code under test takes; on a loaded CI
 * machine the guess is wrong and the test fails at random. These helpers wait
 * for the state itself. Jest's test timeout bounds every wait, so a state that
 * never comes still fails the test, with the test's own name; the wait then
 * stops, so it cannot keep Jest from exiting.
 *
 * Under jest fake timers, setImmediate and setTimeout are faked too: advance
 * them with jest.advanceTimersByTimeAsync instead of using these helpers.
 */

/** Yield one event-loop turn: pending promise chains and I/O callbacks run first. */
export const nextTurn = () => new Promise<void>(resolve => setImmediate(resolve));

const QUICK_TURNS = 100;
const POLL_MS = 10;

/**
 * Resolve once `reached()` returns true. It checks once per event-loop turn at
 * first, then every few milliseconds, so work in other processes or threads
 * (a child process, a file watcher) can finish without this loop spinning.
 */
export async function waitUntil(reached: () => boolean | Promise<boolean>): Promise<void> {
  const test = expect.getState().currentTestName;
  for (let turn = 0; !(await reached()); turn++) {
    if (expect.getState().currentTestName !== test) throw new Error(`Gave up waiting: "${test}" has ended`);
    if (turn < QUICK_TURNS) await nextTurn();
    else await new Promise<void>(resolve => {
      // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the pause between checks of a condition, not a guessed duration
      const pause = setTimeout(resolve, POLL_MS);
      (pause as { unref?: () => void }).unref?.();
    });
  }
}

/** Resolve once a jest mock has been called at least `count` times. */
export const waitForCalls = (mock: { mock: { calls: unknown[] } }, count = 1) =>
  waitUntil(() => mock.mock.calls.length >= count);
