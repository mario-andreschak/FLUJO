/** Keeps every place of a waiting line taken until `release`, so whoever comes next has to wait. */
export async function occupyEveryPlace(work: (held: Promise<void>) => Promise<unknown>, waiting: () => number) {
  let open!: () => void;
  const held = new Promise<void>(resolve => { open = resolve; });
  const before = waiting();
  const working: Promise<unknown>[] = [];
  while (waiting() === before) {
    working.push(work(held));
    await new Promise(resolve => setImmediate(resolve));
  }
  return { places: working.length - 1, release: async () => { open(); await Promise.all(working); } };
}
