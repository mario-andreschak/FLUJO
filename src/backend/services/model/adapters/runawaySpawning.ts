const SAME_CALLS_IN_A_ROW = 32;

/** A model that keeps starting the same helper with the same brief is going round in circles. Different briefs are work, however many. */
export function isSpawningInCircles(calls: ReadonlyArray<{ name: string; args: Record<string, unknown> }>): boolean {
  if (calls.length < SAME_CALLS_IN_A_ROW) return false;
  const recent = calls.slice(-SAME_CALLS_IN_A_ROW).map(({ name, args }) => JSON.stringify([name, args]));
  return recent.every((call) => call === recent[0]);
}
