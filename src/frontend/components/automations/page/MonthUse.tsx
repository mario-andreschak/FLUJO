'use client';

import Link from 'next/link';
import { Link as TextLink } from '@mui/material';
import { periodNamed } from '@/frontend/components/usage/period';
import { useUsageWords } from '@/frontend/components/usage/useUsageWords';
import { ALL_NUMBERS_PAGE } from '@/frontend/components/usage/useUsageAddress';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { buildStatisticsUrl, ownTimeZone, todayIn } from '@/frontend/services/statistics';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { StatisticsAggregateResponse } from '@/shared/types/statistics';

const COUNTED: readonly ChangeTopic[] = ['usage'];

/** "This month: USD 0.12, 10 runs", and the way to the numbers of this automation. */
export default function MonthUse({ id }: { id: string }) {
  const { t, tp, formatList } = useI18n();
  const words = useUsageWords();
  const { from, to } = periodNamed('month', todayIn(ownTimeZone()));
  const { value } = useReading<StatisticsAggregateResponse>(buildStatisticsUrl({ range: { from, to }, plannedExecutionIds: [id] }, []), request, COUNTED);
  if (!value?.summary.runs) return null;
  const { runs, cost, usage } = value.summary;
  const facts = [
    ...(cost ? [words.money(cost.usd)] : usage.totalTokens ? [t('usage.chart.tokens', { count: words.short(usage.totalTokens) })] : []),
    tp('usage.runs', runs),
  ];
  return (
    <TextLink component={Link} variant="body2" color="textSecondary" href={`${ALL_NUMBERS_PAGE}?period=month&plannedExecutionId=${encodeURIComponent(id)}`}>
      {t('automations.page.thisMonth', { facts: formatList(facts, { type: 'unit' }) })}
    </TextLink>
  );
}
