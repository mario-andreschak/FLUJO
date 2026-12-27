import type { FleetCopyResultItem } from '@/shared/types/fleet';

const keyOf = ({ kind, id }: FleetCopyResultItem['item']) => `${kind}:${id}`;

/** One final result per copied item, with a failure in any part winning over earlier success. */
export function onePerCopyItem(results: readonly FleetCopyResultItem[]): FleetCopyResultItem[] {
  const lines = new Map<string, FleetCopyResultItem>();
  for (const result of results) {
    const key = keyOf(result.item);
    const line = lines.get(key);
    if (!line) lines.set(key, result);
    else if (line.ok && !result.ok) lines.set(key, { ...line, ok: false, problem: result.problem });
  }
  return [...lines.values()];
}
