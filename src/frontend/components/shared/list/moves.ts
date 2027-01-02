import type { Lens, Section } from './lens';

export type Side = 'above' | 'below';

/** What a person did with one or several things of a list: another place, another folder, or both. */
export interface Move {
  ids: readonly string[];
  /** `''` takes them out of every folder. Missing leaves them where they are. */
  folder?: string;
  /** Missing where only the folder changes. */
  near?: { id: string; side: Side };
}

export const movedIn = (order: readonly string[], { ids, near }: Move): string[] => {
  const others = order.filter(id => !ids.includes(id));
  const at = near ? others.indexOf(near.id) : -1;
  if (at < 0) return [...order];
  return others.toSpliced(near!.side === 'above' ? at : at + 1, 0, ...ids);
};

interface Kept {
  id: string;
  rank: number;
  previous?: Kept;
}

/** The most things that stand in the same order in both. */
function unmoved(now: readonly string[], before: readonly string[]): string[] {
  const rankOf = new Map(before.map((id, at) => [id, at]));
  const ends: Kept[] = [];
  for (const id of now) {
    const rank = rankOf.get(id);
    if (rank === undefined) continue;
    const isLast = rank > (ends.at(-1)?.rank ?? -1);
    const length = isLast ? ends.length : ends.findIndex(end => end.rank > rank);
    ends[length] = { id, rank, previous: ends[length - 1] };
  }
  const kept: string[] = [];
  for (let end = ends.at(-1); end; end = end.previous) kept.push(end.id);
  return kept;
}

/** `now` with only `ids` back where they stood in `before`. Whatever else was moved since then stays where it went. */
export function putBackIn(now: readonly string[], before: readonly string[], ids: readonly string[]): string[] {
  const others = now.filter(id => !ids.includes(id));
  const neighbours = new Set(unmoved(others, before));
  return before.reduceRight((order, id, rank) => {
    if (!ids.includes(id)) return order;
    const next = before.slice(rank + 1).find(other => neighbours.has(other));
    const previous = before.slice(0, rank).findLast(other => neighbours.has(other));
    neighbours.add(id);
    if (next !== undefined) return order.toSpliced(order.indexOf(next), 0, id);
    return order.toSpliced(previous === undefined ? order.length : order.indexOf(previous) + 1, 0, id);
  }, others);
}

type Look<Item> = Pick<Lens<Item>, 'idOf' | 'isStarred'>;

/**
 * Where things dropped before the row at `index` really go. Starred ones always stand before the others, so each kind
 * stays on its side. The first place of a list with a `firstId` is open to everything.
 */
export function placeIn<Item>(section: Section<Item>, index: number, dragged: readonly Item[], { idOf, isStarred = () => false }: Look<Item>, firstId?: string): number {
  const { items } = section;
  const hasFirst = items.length > 0 && idOf(items[0]) === firstId;
  if (hasFirst && index === 0) return 0;
  const start = hasFirst ? 1 : 0;
  const border = start + items.slice(start).filter(isStarred).length;
  return dragged[0] !== undefined && isStarred(dragged[0]) ? Math.min(Math.max(index, start), border) : Math.max(index, border);
}

/** Being on top is a place of its own: one thing that goes there keeps its folder. */
const folderAt = <Item>({ folder }: Section<Item>, ids: readonly string[], near: Move['near'], firstId?: string): Pick<Move, 'folder'> =>
  folder === undefined || (ids.length === 1 && near?.side === 'above' && near.id === firstId) ? {} : { folder };

/** The move of things dropped before the row at `index`. */
export function moveTo<Item>(section: Section<Item>, index: number, dragged: readonly Item[], look: Look<Item>, firstId?: string): Move {
  const ids = dragged.map(look.idOf);
  const rows = section.items.map(look.idOf);
  const at = placeIn(section, index, dragged, look, firstId);
  const next = rows.slice(at).find(id => !ids.includes(id));
  const before = rows.slice(0, at).findLast(id => !ids.includes(id));
  const near = next !== undefined ? { id: next, side: 'above' as const } : before !== undefined ? { id: before, side: 'below' as const } : undefined;
  return { ids, ...folderAt(section, ids, near, firstId), ...(near ? { near } : {}) };
}

/** One step up or down. It never leaves the folder or the starred ones without a word. */
export function stepOf<Item>(sections: readonly Section<Item>[], id: string, direction: -1 | 1, look: Look<Item>, firstId?: string): Move | undefined {
  const section = sections.find(({ items }) => items.some(item => look.idOf(item) === id));
  const at = section?.items.findIndex(item => look.idOf(item) === id) ?? -1;
  const item = section?.items[at];
  const neighbour = section?.items[at + direction];
  if (!section || !item || !neighbour) return undefined;
  const isStarred = look.isStarred ?? (() => false);
  const passesTheFirst = [item, neighbour].some(one => look.idOf(one) === firstId);
  if (!passesTheFirst && isStarred(item) !== isStarred(neighbour)) return undefined;
  const near = { id: look.idOf(neighbour), side: direction < 0 ? 'above' as const : 'below' as const };
  return { ids: [id], ...folderAt(section, [id], near, firstId), near };
}
