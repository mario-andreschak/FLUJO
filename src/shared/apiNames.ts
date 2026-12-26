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

const isNumbered = (name: string, plain: string): boolean =>
  name.startsWith(`${plain}-`) && /^\d+$/.test(name.slice(plain.length + 1));

/**
 * Gives every item whose name another one already has its own name for programs
 * (`Research`, `Research-2`). Names given before stay, then the first of several
 * equal ones keeps the plain name, and only the others get a number.
 */
export function withApiNames<T extends Named>(
  items: readonly T[],
  nameOf: (item: T) => string,
  fold: (name: string) => string = name => name,
): T[] {
  const taken = new Set<string>();
  const names = new Map<T, string>();
  const isTaken = (name: string) => taken.has(fold(name));
  const give = (item: T, name: string) => {
    taken.add(fold(name));
    names.set(item, name);
  };
  for (const item of items) if (item.apiName && !isTaken(item.apiName)) give(item, item.apiName);
  for (const item of items) if (!names.has(item) && nameOf(item) && !isTaken(nameOf(item))) give(item, nameOf(item));
  for (const item of items) if (!names.has(item) && nameOf(item)) give(item, freeName(nameOf(item), isTaken));
  return items.map(item => {
    const name = names.get(item);
    return !name || name === (item.apiName ?? nameOf(item)) ? item : { ...item, apiName: name };
  });
}

/**
 * The name for programs `next` is stored with; undefined when its own name is free.
 * A renamed item gets a new one. One that comes back, from a backup or an earlier version, keeps the one it brings.
 */
export function apiNameToStore<T extends Named>(
  next: T,
  stored: readonly T[],
  nameOf: (item: T) => string,
  fold: (name: string) => string = name => name,
): string | undefined {
  const plain = nameOf(next);
  if (!plain) return undefined;
  const others = withApiNames(stored.filter(item => item.id !== next.id), nameOf, fold);
  const taken = new Set(others.map(item => fold(item.apiName ?? nameOf(item))));
  const isTaken = (name: string) => taken.has(fold(name));
  const before = stored.find(item => item.id === next.id);
  const brought = next.apiName && isNumbered(next.apiName, plain) ? next.apiName : undefined;
  const had = before && nameOf(before) === plain ? before.apiName : brought;
  const name = had && !isTaken(had) ? had : freeName(plain, isTaken);
  return name === plain ? undefined : name;
}

/** Everything `ref` can mean: the one with this id or this name for programs, otherwise all that people call so. */
export function meantBy<T extends Named>(ref: string, items: readonly T[], nameOf: (item: T) => string | undefined): T[] {
  const byId = items.find(item => item.id === ref);
  if (byId) return [byId];
  for (const fold of [(name: string) => name, (name: string) => name.toLowerCase()]) {
    const isMeant = (name: string | undefined) => !!name && fold(name.trim()) === fold(ref.trim());
    const byApiName = items.find(item => isMeant(item.apiName));
    if (byApiName) return [byApiName];
    const alike = items.filter(item => isMeant(nameOf(item)));
    if (alike.length) return alike;
  }
  return [];
}

type Listed = Named & { name?: string; displayName?: string };

/** Asks an AI or a program which of several equal names it means. */
export const whichOne = (ref: string, items: readonly Listed[]): string =>
  `${items.length} have the name "${ref}": ${items
    .map(item => `"${item.apiName ?? (item.displayName || item.name)}" (id ${item.id})`)
    .join(', ')}. Use the id of the one you mean.`;

/** A name that means nothing, or more than one thing. Its message helps the caller to name the right one. */
export class NotOneMeantError extends Error {}

/** The one that was meant, or undefined for an unknown name. Several equal ones are never guessed: the caller is asked. */
export function theOneMeant<T extends Listed>(ref: string, meant: readonly T[]): T | undefined {
  if (meant.length > 1) throw new NotOneMeantError(whichOne(ref, meant));
  return meant[0];
}

const pairsOf = (name: string): Set<string> => {
  const letters = [' ', ...name.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''), ' '];
  return new Set(letters.slice(1).map((letter, index) => letters[index] + letter));
};

/** The names that look like `wanted`, the most alike first. */
export function closestNames(wanted: string, names: Iterable<string>): string[] {
  const pairs = pairsOf(wanted);
  const ranked = [...new Set(names)].map(name => {
    const others = pairsOf(name);
    const shared = [...others].filter(pair => pairs.has(pair)).length;
    return { name, likeness: 2 * shared / (pairs.size + others.size) };
  }).sort((a, b) => b.likeness - a.likeness);
  const best = ranked[0]?.likeness ?? 0;
  return ranked.filter(({ likeness }) => likeness > 0.3 && likeness > best / 2).slice(0, 5).map(({ name }) => name);
}

/** ` The closest names: "Good morning", "Good night".`, or nothing when none comes close. */
export function closestNamesHint(wanted: string, names: Iterable<string>): string {
  const closest = closestNames(wanted, names);
  return closest.length ? ` The closest names: ${closest.map(name => `"${name}"`).join(', ')}.` : '';
}
