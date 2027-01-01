import { sectionsOf, waysToLook, type Lens } from '@/frontend/components/shared/list/lens';
import { translate } from '@/frontend/i18n/messages';
import type { Translator } from '@/frontend/i18n/core';

export const t: Translator = (key, values) => translate('en', key, values);

/** The headings of a list and the names below them, as a person reads them. */
export function shownIn<Item>(lens: Lens<Item>, items: readonly Item[], { sort = 'own', group = 'folder', order = [], firstId }: { sort?: string; group?: string; order?: readonly string[]; firstId?: string } = {}) {
  const { sorts, groups } = waysToLook(lens, t);
  const rankOf = (id: string) => order.includes(id) ? order.indexOf(id) : Infinity;
  return sectionsOf(items, {
    lens, rankOf, firstId,
    sort: sorts.find(({ key }) => key === sort)!,
    group: groups.find(({ key }) => key === group)!,
  }).map(({ title, items: inside }) => [title, ...inside.map(lens.nameOf)]);
}
