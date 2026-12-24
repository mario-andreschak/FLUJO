type Values = Record<string, unknown>;

const isValues = (value: unknown): value is Values => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

export function isSame(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => isSame(item, right[index]));
  }
  if (!isValues(left) || !isValues(right)) return false;
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => isSame(left[key], right[key]));
}

const NAMES = ['ref', 'id', 'key', 'mcpServerName', 'name'] as const;

function nameOf(item: unknown): string | undefined {
  if (typeof item === 'string') return item;
  if (!isValues(item)) return undefined;
  const name = NAMES.map((key) => item[key]).find((value) => typeof value === 'string');
  return name as string | undefined;
}

/** The items under their names, or undefined when they have none of their own to be told apart by. */
function byName(list: readonly unknown[]): Map<string, unknown> | undefined {
  const named = new Map(list.map((item) => [nameOf(item), item]));
  return named.has(undefined) || named.size !== list.length ? undefined : named as Map<string, unknown>;
}

/** The names of the side that moved something, with the names only the other side has behind the one they followed. */
function inOrder(base: readonly string[], mine: readonly string[], theirs: readonly string[]): string[] {
  const common = (list: readonly string[], other: readonly string[]) => list.filter((name) => other.includes(name));
  const moved = !isSame(common(mine, base), common(base, mine));
  const [lead, other] = moved ? [mine, theirs] : [theirs, mine];
  const order = [...lead];
  other.forEach((name, index) => {
    if (order.includes(name)) return;
    const before = other.slice(0, index).reverse().find((earlier) => order.includes(earlier));
    order.splice(before === undefined ? 0 : order.indexOf(before) + 1, 0, name);
  });
  return order;
}

/**
 * Two people changed the same thing at the same time: `mine` and `theirs` both started from `base`. Changes to
 * different parts all stay; where both changed the same part, `mine` counts. Lists are merged item by item when the
 * items have names of their own. What one side deleted and the other changed stays. The values under a key in `whole`
 * belong together and are never mixed.
 */
export function mergeChanges<T>(base: T, mine: T, theirs: T, whole: readonly string[] = []): T {
  const merge = (was: unknown, here: unknown, there: unknown): unknown => {
    if (isSame(was, here) || isSame(here, there)) return there;
    if (isSame(was, there)) return here;
    if (isValues(here) && isValues(there)) {
      const before = isValues(was) ? was : {};
      return Object.fromEntries([...new Set([...Object.keys(there), ...Object.keys(here)])]
        .map((key) => [key, whole.includes(key) && !isSame(before[key], here[key])
          ? here[key]
          : merge(before[key], here[key], there[key])])
        .filter(([, value]) => value !== undefined));
    }
    if (Array.isArray(here) && Array.isArray(there)) {
      const [before, mineByName, theirsByName] = [byName(Array.isArray(was) ? was : []), byName(here), byName(there)];
      if (before && mineByName && theirsByName) {
        return inOrder([...before.keys()], [...mineByName.keys()], [...theirsByName.keys()])
          .map((name) => merge(before.get(name), mineByName.get(name), theirsByName.get(name))
            ?? (isSame(before.get(name), theirsByName.get(name)) ? undefined : theirsByName.get(name)))
          .filter((item) => item !== undefined);
      }
    }
    return here;
  };
  return merge(base, mine, theirs) as T;
}
