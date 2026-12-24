/** `wanted`, or `wanted-2`, `wanted-3`, … when it is taken. */
export function freeName(wanted: string, taken: (candidate: string) => boolean): string {
  let name = wanted;
  for (let number = 2; taken(name); number += 1) name = `${wanted}-${number}`;
  return name;
}

/** Two things with the same name, told apart by one detail: `Research (Team A)`. */
export const nameWithDetail = (name: string, detail: string): string => `${name} (${detail})`;

/** Something people name as they like, and programs address by a name that means only this one. */
interface Named {
  id: string;
  /** Set by FLUJO when another one already has the person's name. */
  apiName?: string;
}

/**
 * Gives every item whose name another one already has its own name for programs
 * (`Research`, `Research-2`). Names given before stay, and the first of several
 * equal ones keeps the plain name.
 */
export function withApiNames<T extends Named>(
  items: readonly T[],
  nameOf: (item: T) => string,
  fold: (name: string) => string = name => name,
): T[] {
  const taken = new Set<string>();
  const named = new Map<T, T>();
  const give = (item: T, wanted: string) => {
    const name = freeName(wanted, candidate => taken.has(fold(candidate)));
    taken.add(fold(name));
    named.set(item, name === (item.apiName ?? nameOf(item)) ? item : { ...item, apiName: name });
  };
  for (const item of items) if (item.apiName) give(item, item.apiName);
  for (const item of items) if (!item.apiName && nameOf(item)) give(item, nameOf(item));
  return items.map(item => named.get(item) ?? item);
}

/** The name for programs `next` is stored with; undefined when its own name is free. A renamed item gets a new one. */
export function apiNameToStore<T extends Named>(
  next: T,
  stored: readonly T[],
  nameOf: (item: T) => string,
  fold?: (name: string) => string,
): string | undefined {
  const before = stored.find(item => item.id === next.id);
  const kept = before && nameOf(before) === nameOf(next) ? before.apiName : undefined;
  const others = stored.filter(item => item.id !== next.id);
  return withApiNames([...others, { ...next, apiName: kept }], nameOf, fold).at(-1)!.apiName;
}
