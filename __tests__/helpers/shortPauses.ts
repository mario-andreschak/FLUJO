let later: typeof setTimeout | undefined;
function pausesTakeTheirTime(): void {
  if (later) globalThis.setTimeout = later;
  later = undefined;
}
afterEach(pausesTakeTheirTime);

/**
 * FLUJO's pauses before it looks or tries again are over at once for the rest of the test. For a test of what happens
 * after a pause, not of how long it is. Longer waits are time limits and stay as they are.
 * A spy the test file has on `setTimeout` goes on seeing every call.
 */
export function pausesAreOverAtOnce(upToMs = 5_000): void {
  pausesTakeTheirTime();
  const start = later = globalThis.setTimeout;
  globalThis.setTimeout = ((run: (...input: unknown[]) => void, wait = 0, ...input: unknown[]) =>
    start(run, wait <= upToMs ? 0 : wait, ...input)) as typeof setTimeout;
}
