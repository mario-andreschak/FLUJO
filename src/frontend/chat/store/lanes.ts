/** Runs what has a lane in common one after the other, in the order it was given. */
export function createLanes() {
  const last = new Map<string, Promise<unknown>>();
  const idle = (names: readonly string[]) => Promise.all(names.map(name => last.get(name)));
  return {
    run<Value>(names: readonly string[], task: () => Promise<Value>): Promise<Value> {
      const turn = idle(names).then(task);
      const settled: Promise<void> = turn.then(() => undefined, () => undefined).then(() => {
        for (const name of names) {
          if (last.get(name) === settled) last.delete(name);
        }
      });
      for (const name of names) last.set(name, settled);
      return turn;
    },
    idle,
    isBusy: (name: string) => last.has(name),
  };
}

export type Lanes = ReturnType<typeof createLanes>;
