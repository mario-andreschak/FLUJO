'use client';

import { EmptyState, MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Period } from './period';

export interface NothingUsedProps {
  firstDay: string | null;
  period: Period;
  isFiltered?: boolean;
  /** Shows all days without filters. */
  everythingHref: string;
}

/** Leads to the numbers there are, or to a first chat when there are none at all. */
export default function NothingUsed({ firstDay, period, isFiltered = false, everythingHref }: NothingUsedProps) {
  const { t } = useI18n();
  if (!firstDay || (period.name === 'all' && !isFiltered)) {
    return <EmptyState title={t('usage.empty.title')} description={t('usage.empty.text')} action={<MainButton href="/chat">{t('usage.empty.action')}</MainButton>} />;
  }
  return <EmptyState title={t(isFiltered ? 'usage.nothing.filtered' : 'usage.nothing.title')} action={<QuietButton href={everythingHref}>{t('usage.nothing.action')}</QuietButton>} />;
}
