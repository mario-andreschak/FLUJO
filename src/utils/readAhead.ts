const AT_ONCE = 16;

/** What `read` gives for each item, in their order. A few are read at the same time, never all of them, so FLUJO stays quick meanwhile. */
export async function* readAhead<T, R>(items: Iterable<T>, read: (item: T) => Promise<R>): AsyncGenerator<R> {
  const reading: Promise<R>[] = [];
  for (const item of items) {
    const next = read(item);
    // The caller gets the error when it is this item's turn.
    next.catch(() => undefined);
    reading.push(next);
    if (reading.length === AT_ONCE) yield await reading.shift()!;
  }
  while (reading.length > 0) yield await reading.shift()!;
}
