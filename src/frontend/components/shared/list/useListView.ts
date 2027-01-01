import { useMemo, useState } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useWorkspaceUiPreference } from '@/frontend/hooks/useUiPreference';
import { compareNames } from '@/utils/shared/compareNames';
import { byOwnOrder, filtered, FOLDERS, optionsOf, searched, sectionsOf, type Facet, type Grouping, type Lens, type Picked, type Section, type Sorting } from './lens';

const OWN = 'own';
const NOTHING_PICKED: Picked = {};
const NONE: readonly string[] = [];

/** How a person looks at one list. What is sorted, put together and closed stays; the search and the filter are for now. */
export function useListLook(name: string, { picked: pickedFirst = NOTHING_PICKED, groupedBy = FOLDERS, closed: closedFirst = NONE, onPick }: {
  picked?: Picked;
  /** How the list is put together until the person chooses something else. */
  groupedBy?: string;
  closed?: readonly string[];
  onPick?: () => void;
} = {}) {
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(pickedFirst);
  const [sort, setSort] = useWorkspaceUiPreference(`flujo-ui:${name}:sort`, OWN);
  const [group, setGroup] = useWorkspaceUiPreference(`flujo-ui:${name}:group`, groupedBy);
  const [closed, setClosed] = useWorkspaceUiPreference(`flujo-ui:${name}:closed`, closedFirst);
  return {
    search, setSearch, picked, setPicked, sort, setSort, group, setGroup, closed,
    toggle: (facet: string, value: string) => {
      onPick?.();
      setPicked(now => {
        const values = now[facet] ?? [];
        return { ...now, [facet]: values.includes(value) ? values.filter(one => one !== value) : [...values, value] };
      });
    },
    clear: () => { onPick?.(); setPicked(NOTHING_PICKED); },
    openOrClose: (key: string) => setClosed(now => now.includes(key) ? now.filter(one => one !== key) : [...now, key]),
  };
}

const noRank = () => Infinity;

/** What a person sees of a list: what they searched for, filtered, sorted and put together. */
export function useListView<Item>({ look, items, lens, rankOf = noRank, firstId }: {
  look: ReturnType<typeof useListLook>;
  items: readonly Item[];
  /** Kept the same while nothing in it changes. */
  lens: Lens<Item>;
  rankOf?: (id: string) => number;
  /** Stands above everything in the person's own order. */
  firstId?: string;
}) {
  const { t } = useI18n();
  const { search, picked } = look;
  const { facets, sorts, groups } = useMemo((): { facets: Facet<Item>[]; sorts: Sorting<Item>[]; groups: Grouping<Item>[] } => {
    const { folderOf, isStarred, nameOf } = lens;
    return {
      facets: [
        ...lens.facets,
        ...(isStarred ? [{ key: 'starred', label: t('ui.list.filter.marks'), valuesOf: (item: Item) => isStarred(item) ? [{ key: 'starred', label: t('ui.list.starred') }] : [], quick: ['starred'] }] : []),
        { key: FOLDERS, label: t('ui.list.folder'), valuesOf: item => [{ key: folderOf(item), label: folderOf(item) || t('ui.list.noFolder') }] },
      ],
      sorts: [
        { key: OWN, label: t('ui.list.sort.own') },
        { key: 'name', label: t('ui.list.sort.name'), compare: (a, b) => compareNames(nameOf(a), nameOf(b)) },
        ...lens.sorts,
      ],
      groups: [
        { key: FOLDERS, label: t('ui.list.folder'), of: item => ({ key: folderOf(item), label: folderOf(item) }) },
        ...lens.groups,
        { key: 'none', label: t('ui.list.group.none') },
      ],
    };
  }, [lens, t]);
  const sort = sorts.find(({ key }) => key === look.sort) ?? sorts[0];
  const group = groups.find(({ key }) => key === look.group) ?? groups[0];

  const found = useMemo(() => searched(items, search, item => [lens.nameOf(item), lens.folderOf(item), ...lens.textsOf(item)]), [items, search, lens]);
  const options = useMemo(() => optionsOf(items, found, facets, picked), [items, found, facets, picked]);
  const sections = useMemo(() => sectionsOf(filtered(found, facets, picked), { lens, sort, group, rankOf, firstId }), [found, facets, picked, lens, sort, group, rankOf, firstId]);
  const shown = useMemo(() => sections.flatMap(section => section.items), [sections]);
  const pickedCount = Object.values(picked).reduce((count, values) => count + values.length, 0);
  const isNarrowed = search.trim() !== '' || pickedCount > 0;
  const closedKey = ({ key }: Section<Item>) => `${group.key}:${key}`;

  return {
    ...look,
    items, lens, firstId, sections, shown, options, pickedCount, isNarrowed,
    sorts, sort, groups, group,
    /** What people look for most, and whatever is chosen. */
    quick: options.flatMap(({ key: facet, options: values }) => values
      .filter(({ key, count, isPicked }) => isPicked || (count > 0 && facets.some(one => one.key === facet && one.quick?.includes(key))))
      .map(value => ({ facet, ...value }))),
    /** Nothing that was searched for hides in a closed folder. */
    isClosed: (section: Section<Item>) => section.title !== undefined && !isNarrowed && look.closed.includes(closedKey(section)),
    openOrClose: (section: Section<Item>) => look.openOrClose(closedKey(section)),
    /** Rows can be put before or after each other. */
    canReorder: !sort.compare,
    /** Rows can be put into another folder. */
    canFile: group.key === FOLDERS,
    /** All in a folder, also those the search or the filter hides. */
    idsIn: (folder: string) => items.filter(item => lens.folderOf(item) === folder).map(lens.idOf),
    /** All there are, in the person's own order. */
    ownIds: () => items.toSorted(byOwnOrder(lens, rankOf)).map(lens.idOf),
  };
}

export type ListView<Item> = ReturnType<typeof useListView<Item>>;
