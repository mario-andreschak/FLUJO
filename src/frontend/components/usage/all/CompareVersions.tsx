'use client';

import { useState } from 'react';
import { Alert, Box, MenuItem, Stack, Typography } from '@mui/material';
import { Field, Section } from '@/frontend/components/ui';
import { MayBeOld } from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { statisticsService, type StatisticsDashboardFilters } from '@/frontend/services/statistics';
import type { StatisticsComparisonMetric, StatisticsComparisonResponse, StatisticsRankingRow } from '@/shared/types/statistics';
import { ReadingBar } from '../Reading';
import { useNumbers } from '../useNumbers';
import { useRowNames } from '../useRowNames';
import { useUsageWords } from '../useUsageWords';
import Breakdown from './Breakdown';

const SHARES: ReadonlySet<StatisticsComparisonMetric> = new Set([
  'failureRate', 'toolFailureRate', 'providerErrorRate', 'cacheHitRate', 'subflowFailureRate',
]);

interface Pair {
  before: string;
  after: string;
  filters: StatisticsDashboardFilters;
}

const read = ({ before, after, filters }: Pair, signal: AbortSignal) =>
  statisticsService.compare(filters, { baselineRevisionIds: [before], candidateRevisionIds: [after] }, signal);

function Differences({ comparison }: { comparison: StatisticsComparisonResponse }) {
  const { t, tp, formatNumber } = useI18n();
  const words = useUsageWords();
  const text = (metric: StatisticsComparisonMetric, value: number, signed = false) => {
    const sign = signed && value > 0 ? '+' : '';
    if (SHARES.has(metric)) return sign + words.share(value);
    if (metric !== 'runDurationP95Ms') return sign + words.short(value);
    return `${value < 0 ? '-' : sign}${words.duration(Math.abs(value))}`;
  };
  const runs = (count: number) => tp('usage.runs', count, { count: words.count(count) });
  return (
    <>
      {comparison.warnings.map(warning => (
        <Alert key={warning} severity={warning === 'observational_comparison' ? 'info' : 'warning'}>{t(`usage.compare.${warning}`)}</Alert>
      ))}
      <Breakdown
        title={t('usage.compare.result')}
        description={t('usage.compare.columns', { before: runs(comparison.baseline.samples), after: runs(comparison.candidate.samples) })}
        empty={t('usage.none')}
        rows={comparison.deltas.map(({ metric, baseline, candidate, absoluteDelta, percentDelta }) => ({
          label: t(`usage.metric.${metric}`),
          values: [
            text(metric, baseline),
            text(metric, candidate),
            text(metric, absoluteDelta, true),
            percentDelta === null ? words.nothing : formatNumber(percentDelta, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }),
          ],
        }))}
      />
    </>
  );
}

function Comparison({ pair }: { pair: Pair }) {
  const { t } = useI18n();
  const { shown, isWaiting, failure, again } = useNumbers(pair, read);
  return (
    <Stack spacing={2}>
      <ReadingBar isReading={isWaiting} />
      {Boolean(failure) && <MayBeOld failure={failure} onTryAgain={again}>{t('usage.failed')}</MayBeOld>}
      {shown && <Differences comparison={shown.answer} />}
    </Stack>
  );
}

/** Two saved versions of a setup side by side. */
export default function CompareVersions({ versions, filters }: { versions: readonly StatisticsRankingRow[]; filters: StatisticsDashboardFilters }) {
  const { t, tp } = useI18n();
  const words = useUsageWords();
  const names = useRowNames()('revisions', versions);
  const [before, setBefore] = useState('');
  const [after, setAfter] = useState('');
  const nameOf = ({ id, runs }: StatisticsRankingRow) => `${names.get(id)} · ${tp('usage.runs', runs, { count: words.count(runs) })}`;
  const known = (id: string) => versions.some(version => version.id === id);

  return (
    <Section title={t('usage.compare.title')} description={t('usage.compare.help')}>
      {versions.length < 2 ? <Typography>{t('usage.compare.none')}</Typography> : (
        <Stack spacing={2}>
          <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', sm: 'repeat(2, minmax(0, 1fr))' }, gap: 2 }}>
            <Field select label={t('usage.compare.before')} value={known(before) ? before : ''} onChange={event => setBefore(event.target.value)}>
              {versions.map(version => <MenuItem key={version.id} value={version.id}>{nameOf(version)}</MenuItem>)}
            </Field>
            <Field select label={t('usage.compare.after')} value={known(after) ? after : ''} onChange={event => setAfter(event.target.value)}>
              {versions.map(version => <MenuItem key={version.id} value={version.id}>{nameOf(version)}</MenuItem>)}
            </Field>
          </Box>
          {known(before) && known(after)
            ? <Comparison pair={{ before, after, filters }} />
            : <Typography color="textSecondary">{t('usage.compare.choose')}</Typography>}
        </Stack>
      )}
    </Section>
  );
}
