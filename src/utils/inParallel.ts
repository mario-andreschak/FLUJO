const FILES_AT_ONCE = 8;
export const FILES_AT_ONCE_WHEN_SOMEBODY_WAITS = 64;

export async function inParallel<Item>(items: readonly Item[], task: (item: Item) => Promise<void>, atOnce = FILES_AT_ONCE): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(atOnce, items.length) }, async () => {
    while (next < items.length) await task(items[next++]);
  }));
}
