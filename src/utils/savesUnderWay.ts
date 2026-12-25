const host = globalThis as typeof globalThis & { __flujoSavesUnderWay?: { now: Set<Promise<unknown>>; begun: number } };
const saves = host.__flujoSavesUnderWay ??= { now: new Set(), begun: 0 };

/** Runs a small save that somebody may wait for, such as a message. Long writes give way to it. */
export async function aSave<T>(save: () => Promise<T>): Promise<T> {
  const running = save();
  saves.now.add(running);
  saves.begun += 1;
  try { return await running; } finally { saves.now.delete(running); }
}

/** How many saves have begun so far. */
export const savesBegun = (): number => saves.begun;

/** Resolves once the saves that run at this moment are through. Later ones are not waited for. */
export const savesUnderWay = async (): Promise<void> => { await Promise.allSettled([...saves.now]); };
