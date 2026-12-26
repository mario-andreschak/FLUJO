"use client";

import { useI18n } from '@/frontend/contexts/I18nContext';
import Said from './Said';

/** Tells screen readers how much a search has found. Stands beside every search field. */
export default function Found({ search, count, where }: {
  search: string;
  /** The name of the list, where one search goes through several. */
  where?: string;
  /** Missing while it is still looked for. */
  count: number | undefined;
}) {
  const { t, tp } = useI18n();
  if (!search.trim() || count === undefined) return <Said>{undefined}</Said>;
  const words = count ? tp('ui.list.found', count) : t('ui.list.nothingFound');
  return <Said>{where ? `${where}: ${words}` : words}</Said>;
}
