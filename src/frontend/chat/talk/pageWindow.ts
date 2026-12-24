import type { TalkPage } from './types';

export function pageWindowOf(
  pages: readonly TalkPage[],
  anchorId: string | undefined,
  budgetBytes: number,
): TalkPage[] {
  if (pages.length === 0) return [];
  const anchorIndex = Math.max(0, pages.findIndex(page => page.id === anchorId));
  const selected = new Set<number>([anchorIndex]);
  let used = Math.max(1, pages[anchorIndex].byteSize);
  let distance = 1;

  while (selected.size < pages.length) {
    let added = false;
    for (const index of [anchorIndex - distance, anchorIndex + distance]) {
      if (index < 0 || index >= pages.length) continue;
      const size = Math.max(1, pages[index].byteSize);
      if (used + size > budgetBytes) continue;
      selected.add(index);
      used += size;
      added = true;
    }
    if (anchorIndex - distance < 0 && anchorIndex + distance >= pages.length) break;
    distance += 1;
    if (!added && used >= budgetBytes) break;
  }

  return [...selected].sort((left, right) => left - right).map(index => pages[index]);
}

export function talkPageBudgetBytes(): number {
  if (typeof navigator === 'undefined') return Number.MAX_SAFE_INTEGER;
  const machine = navigator as Navigator & { deviceMemory?: number };
  const memoryBytes = machine.deviceMemory
    ? machine.deviceMemory * 75 * 1024
    : Math.max(1, navigator.hardwareConcurrency) * 40 * 1024;
  const heapLimit = (
    performance as Performance & { memory?: { jsHeapSizeLimit?: number } }
  ).memory?.jsHeapSizeLimit;
  return heapLimit ? Math.min(memoryBytes, heapLimit / 2048) : memoryBytes;
}
