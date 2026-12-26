const host = globalThis as typeof globalThis & { __flujoSavesUnderWay?: { now: Set<Promise<unknown>>; lastAt: number } };
const saves = host.__flujoSavesUnderWay ??= { now: new Set(), lastAt: -Infinity };

/** Runs a small save that somebody may wait for, such as a message. Long writes give way to it. */
export async function aSave<T>(save: () => Promise<T>): Promise<T> {
  const running = save();
  saves.now.add(running);
  try { return await running; } finally {
    saves.now.delete(running);
    saves.lastAt = performance.now();
  }
}

/** Whether somebody is at work: one message is several saves with moments between them. */
export const isSavingNowAndThen = (): boolean => saves.now.size > 0 || performance.now() - saves.lastAt < 1_000;

/** Resolves once the saves that run at this moment are through. Later ones are not waited for. */
export const savesUnderWay = async (): Promise<void> => { await Promise.allSettled([...saves.now]); };
