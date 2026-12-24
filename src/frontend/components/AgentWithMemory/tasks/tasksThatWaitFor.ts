import type { PersonaWorkItem } from '@/shared/types/enduringAgent';

/**
 * Tasks that already wait for this one, directly or through others. It cannot wait for them too. A goal waits for
 * its tasks, and its tasks wait for what the goal waits for.
 */
export function tasksThatWaitFor(item: PersonaWorkItem, items: readonly PersonaWorkItem[]): ReadonlySet<string> {
  const byId = new Map(items.map((other) => [other.id, other]));
  const waitsFor = (other: PersonaWorkItem) => [
    ...other.dependencyIds,
    ...(other.goal ? items.filter(({ parentGoalId }) => parentGoalId === other.id).map(({ id }) => id) : []),
    ...(other.parentGoalId ? byId.get(other.parentGoalId)?.dependencyIds ?? [] : []),
  ];
  const found = new Set([item.id]);
  for (let size = 0; size !== found.size;) {
    size = found.size;
    for (const other of items) if (waitsFor(other).some((id) => found.has(id))) found.add(other.id);
  }
  return found;
}
