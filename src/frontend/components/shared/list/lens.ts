import type { Translator } from '@/frontend/i18n/core';
import { compareNames } from '@/utils/shared/compareNames';

export interface Named {
  key: string;
  label: string;
}

/** One thing a list can be filtered by, such as the state. */
export interface Facet<Item> extends Named {
  valuesOf: (item: Item) => readonly Named[];
  /** Known values in the order they make sense in. The others follow by name. */
  order?: readonly string[];
  /** Those a person looks for most. They stand above the list while something has them. */
  quick?: readonly string[];
}

export interface Sorting<Item> extends Named {
  /** Missing for the order the person made. */
  compare?: (a: Item, b: Item) => number;
}

export interface Grouping<Item> extends Named {
  /** Missing where all stand together. */
  of?: (item: Item) => Named;
  order?: readonly string[];
}

/** How a list is looked at: what its things are called, how they can be told apart, sorted and put together. */
export interface Lens<Item> {
  idOf: (item: Item) => string;
  nameOf: (item: Item) => string;
  /** Everything the search looks in besides the name. */
  textsOf: (item: Item) => readonly (string | undefined)[];
  folderOf: (item: Item) => string;
  /** Left out for things without a star. */
  isStarred?: (item: Item) => boolean;
  /** How things stand that have no place of their own yet. By name where it is left out. */
  usual?: (a: Item, b: Item) => number;
  facets: readonly Facet<Item>[];
  sorts: readonly Sorting<Item>[];
  groups: readonly Grouping<Item>[];
}

export interface Section<Item> {
  key: string;
  /** Missing for the ones above all headings. */
  title?: string;
  /** Where something dropped here goes: `''` is outside of every folder. Missing where the section is no folder. */
  folder?: string;
  items: Item[];
}

export type Picked = Readonly<Record<string, readonly string[]>>;

/** Small and capital letters and accents do not matter. */
const plain = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Every word has to be somewhere, in any order. */
export function searched<Item>(items: readonly Item[], search: string, textsOf: (item: Item) => readonly (string | undefined)[]): readonly Item[] {
  const words = plain(search).split(/\s+/).filter(Boolean);
  if (words.length === 0) return items;
  return items.filter(item => {
    const text = plain(textsOf(item).filter(Boolean).join('\n'));
    return words.every(word => text.includes(word));
  });
}

const fits = <Item>(item: Item, facet: Facet<Item>, picked: Picked) => {
  const wanted = picked[facet.key];
  return !wanted?.length || facet.valuesOf(item).some(({ key }) => wanted.includes(key));
};

/** One of the chosen values of each facet. `except` leaves one facet out, to count what its other values would show. */
export const filtered = <Item>(items: readonly Item[], facets: readonly Facet<Item>[], picked: Picked, except?: string): readonly Item[] =>
  items.filter(item => facets.every(facet => facet.key === except || fits(item, facet, picked)));

const inOrderOf = (order: readonly string[] = []) => (a: Named, b: Named) => {
  const [first, second] = [a, b].map(({ key }) => order.includes(key) ? order.indexOf(key) : order.length);
  return first - second || Number(!a.key) - Number(!b.key) || compareNames(a.label, b.label);
};

export interface FacetOption extends Named {
  count: number;
  isPicked: boolean;
}

export interface FacetOptions extends Named {
  options: FacetOption[];
}

/** What can be chosen in each facet, and how many of the `found` ones would be shown. A facet where all are the same is no choice. */
export function optionsOf<Item>(items: readonly Item[], found: readonly Item[], facets: readonly Facet<Item>[], picked: Picked): FacetOptions[] {
  return facets.flatMap(facet => {
    const known = new Map(items.flatMap(item => facet.valuesOf(item)).map(value => [value.key, value]));
    const chosen = picked[facet.key] ?? [];
    const counted = new Map<string, number>();
    for (const item of filtered(found, facets, picked, facet.key)) {
      for (const { key } of facet.valuesOf(item)) counted.set(key, (counted.get(key) ?? 0) + 1);
    }
    const isSameForAll = known.size < 2 && items.every(item => facet.valuesOf(item).length > 0);
    if (chosen.length === 0 && (known.size === 0 || isSameForAll)) return [];
    const options = [...known.values()].sort(inOrderOf(facet.order)).map(({ key, label }) => ({ key, label, count: counted.get(key) ?? 0, isPicked: chosen.includes(key) }));
    return [{ key: facet.key, label: facet.label, options }];
  });
}

/** Starred ones first, then the order the person made, and then what has no place in it yet. */
export const byOwnOrder = <Item>({ idOf, nameOf, isStarred, usual }: Pick<Lens<Item>, 'idOf' | 'nameOf' | 'isStarred' | 'usual'>, rankOf: (id: string) => number) => (a: Item, b: Item): number => {
  const ranks = [a, b].map(item => rankOf(idOf(item)));
  return Number(isStarred?.(b) ?? false) - Number(isStarred?.(a) ?? false)
    || (ranks[0] === ranks[1] ? 0 : ranks[0] - ranks[1])
    || (usual?.(a, b) ?? 0)
    || compareNames(nameOf(a), nameOf(b));
};

/** The other way round. The order the person made stays as it is. */
export const reversed = <Item>(sort: Sorting<Item>): Sorting<Item> => {
  const { compare } = sort;
  return compare ? { ...sort, compare: (a, b) => compare(b, a) } : sort;
};

export const FOLDERS = 'folder';
export const OWN_ORDER = 'own';

/** What every list can be filtered, sorted and put together by, with what only this one has. */
export function waysToLook<Item>({ nameOf, folderOf, isStarred, ...lens }: Lens<Item>, t: Translator): { facets: Facet<Item>[]; sorts: Sorting<Item>[]; groups: Grouping<Item>[] } {
  return {
    facets: [
      ...lens.facets,
      ...(isStarred ? [{ key: 'starred', label: t('ui.list.filter.marks'), valuesOf: (item: Item) => isStarred(item) ? [{ key: 'starred', label: t('ui.list.starred') }] : [], quick: ['starred'] }] : []),
      { key: FOLDERS, label: t('ui.list.folder'), valuesOf: item => [{ key: folderOf(item), label: folderOf(item) || t('ui.list.noFolder') }] },
    ],
    sorts: [
      { key: OWN_ORDER, label: t('ui.list.sort.own') },
      { key: 'name', label: t('ui.list.sort.name'), compare: (a, b) => compareNames(nameOf(a), nameOf(b)) },
      ...lens.sorts,
    ],
    groups: [
      { key: FOLDERS, label: t('ui.list.folder'), of: item => ({ key: folderOf(item), label: folderOf(item) }) },
      ...lens.groups,
      { key: 'none', label: t('ui.list.group.none') },
    ],
  };
}

/** `firstId` stands above everything, also above the starred ones, and outside of its folder. */
export function sectionsOf<Item>(items: readonly Item[], { lens, sort, group, rankOf, firstId }: {
  lens: Lens<Item>;
  sort: Sorting<Item>;
  group: Grouping<Item>;
  rankOf: (id: string) => number;
  firstId?: string;
}): Section<Item>[] {
  if (items.length === 0) return [];
  const isFirst = (item: Item) => !sort.compare && lens.idOf(item) === firstId;
  const compare = sort.compare ?? byOwnOrder(lens, rankOf);
  const sorted = items.toSorted((a, b) => Number(isFirst(b)) - Number(isFirst(a)) || compare(a, b) || compareNames(lens.nameOf(a), lens.nameOf(b)));
  if (!group.of) return [{ key: '', items: sorted }];
  const { of } = group;
  const isLoose = (item: Item) => group.key === FOLDERS && (isFirst(item) || !lens.folderOf(item));
  const loose = sorted.filter(isLoose);
  const groups = Map.groupBy(sorted.filter(item => !isLoose(item)), item => of(item).key);
  const titled = [...groups].map(([key, inside]) => ({ key, label: of(inside[0]).label, items: inside })).sort(inOrderOf(group.order));
  return [
    ...(loose.length ? [{ key: '', folder: '', items: loose }] : []),
    ...titled.map(({ key, label, items: inside }) => ({ key, title: label, ...(group.key === FOLDERS ? { folder: key } : {}), items: inside })),
  ];
}
