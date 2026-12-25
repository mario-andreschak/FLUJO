let pauses: jest.SpyInstance | undefined;
afterEach(() => { pauses?.mockRestore(); });

/**
 * FLUJO's pauses before it looks or tries again are over at once for the rest of the test. For a test of what happens
 * after a pause, not of how long it is. Longer waits are time limits and stay as they are.
 */
export function pausesAreOverAtOnce(upToMs = 5_000): void {
  const later = globalThis.setTimeout;
  pauses = jest.spyOn(globalThis, 'setTimeout').mockImplementation(((run: (...input: unknown[]) => void, wait = 0, ...input: unknown[]) =>
    later(run, wait <= upToMs ? 0 : wait, ...input)) as typeof setTimeout);
}
