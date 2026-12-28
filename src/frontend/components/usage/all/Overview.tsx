'use client';

import { Box, Stack, Typography } from '@mui/material';
import { QuietButton, Section } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLUJO_NOTICE_KINDS } from '@/shared/types/flujoNotice';
import type { StatisticsAggregateResponse, StatisticsDetailKind } from '@/shared/types/statistics';
import NumberCard, { NumberCards } from '../NumberCard';
import { barsOf, type Period, type UsageBar } from '../period';
import UsageChart from '../UsageChart';
import { isNotReported, useUsageWords, workedShare } from '../useUsageWords';
import Breakdown from './Breakdown';

const LISTS: readonly StatisticsDetailKind[] = ['runs', 'tools', 'subflows'];
type Counts<Name extends string> = Partial<Record<Name, number>>;

/** The counted things with the most frequent first. */
const byCount = <Name extends string>(counts: Counts<Name>) => (Object.entries(counts) as Array<[Name, number]>)
  .filter(([, count]) => count > 0).sort(([, left], [, right]) => right - left);

export interface OverviewProps {
  answer: StatisticsAggregateResponse;
  period: Period;
  today: string;
  hrefOf: (bar: UsageBar) => string;
  onList: (kind: StatisticsDetailKind) => void;
}

export default function Overview({ answer, period, today, hrefOf, onList }: OverviewProps) {
  const { t, tp } = useI18n();
  const words = useUsageWords();
  const { summary } = answer;
  const { usage, cache } = summary;
  const { step, bars } = barsOf(answer.daily, period);
  const sum = (count: (day: UsageBar['days'][number]['summary']) => number) => (bar: UsageBar) =>
    bar.days.reduce((total, day) => total + count(day.summary), 0);
  const runsOf = sum(({ runs }) => runs);
  const tokensOf = sum(day => day.usage.totalTokens);
  const countRows = (rows: Array<{ label: string; count: number }>) => rows.map(({ label, count }) => ({ label, values: [words.count(count)] }));
  const phases = Object.entries(summary.phases) as Array<[keyof typeof summary.phases, NonNullable<(typeof summary.phases)['queue']>]>;

  return (
    <Stack spacing={3} sx={{ pt: 2 }}>
      <NumberCards label={t('usage.cards.all')}>
        <NumberCard title={t('usage.column.runs')} value={words.count(summary.runs)} note={t('usage.card.skipped', { count: words.count(summary.schedulerSkips) })} />
        <NumberCard title={t('usage.column.worked')} value={words.share(workedShare(summary))} note={t('usage.card.failed', { count: words.count(summary.errors) })} />
        <NumberCard
          title={t('usage.column.tokens')}
          value={words.tokens(usage)}
          note={isNotReported(usage)
            ? tp('usage.unreported', usage.unreportedCalls ?? 0)
            : t('usage.card.readWritten', { read: words.short(usage.inputTokens), written: words.short(usage.outputTokens) })}
        />
        <NumberCard title={t('usage.column.runTime')} value={words.duration(summary.runDuration.totalMs)} note={t('usage.card.mostRuns', { time: words.duration(summary.runDuration.p95Ms) })} />
        <NumberCard title={t('usage.column.usesFailed')} value={words.count(summary.toolFailures)} note={t('usage.card.ofUses', { count: words.count(summary.toolCalls) })} />
        {cache.requests > 0 && (
          <NumberCard
            title={t('usage.column.fromMemory')}
            value={words.share(cache.hitRate)}
            note={t('usage.card.cache', { hits: words.count(cache.hits), requests: words.count(cache.requests) })}
          />
        )}
      </NumberCards>
      {bars.length > 1 && (
        <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', lg: 'repeat(2, minmax(0, 1fr))' }, gap: 3 }}>
          <Section title={t(`usage.runs.${step}`)}>
            <UsageChart label={t(`usage.runs.${step}`)} bars={bars} step={step} today={today} valueOf={runsOf} hrefOf={hrefOf}
              describe={bar => tp('usage.runs', runsOf(bar), { count: words.count(runsOf(bar)) })} />
          </Section>
          <Section title={t(`usage.chart.${step}`)}>
            <UsageChart label={t(`usage.chart.${step}`)} bars={bars} step={step} today={today} valueOf={tokensOf} hrefOf={hrefOf}
              describe={bar => t('usage.chart.tokens', { count: words.long(tokensOf(bar)) })} />
          </Section>
        </Box>
      )}
      <Section title={t('usage.list')} description={t('usage.list.help')}>
        <Stack direction="row" sx={{ flexWrap: 'wrap', gap: 0.5, ml: -1.5 }}>
          {LISTS.map(kind => <QuietButton key={kind} onClick={() => onList(kind)}>{t(`usage.list.${kind}`)}</QuietButton>)}
        </Stack>
      </Section>
      <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(320px, 100%), 1fr))', gap: 3 }}>
        <Breakdown title={t('usage.errors')} description={t('usage.errors.help')} empty={t('usage.none')}
          rows={countRows(byCount(summary.errorClasses).map(([name, count]) => ({ label: t(`usage.error.${name}`), count })))} />
        <Breakdown title={t('usage.steering')} description={t('usage.steering.help')} empty={t('usage.steering.none')}
          rows={countRows(byCount(summary.steering ?? {}).filter(([name]) => FLUJO_NOTICE_KINDS.includes(name)).map(([name, count]) => ({ label: t(`usage.steering.${name}`), count })))} />
        <Breakdown title={t('usage.phases')} description={t('usage.phases.help')} empty={t('usage.none')}
          rows={phases.sort(([, left], [, right]) => right.totalMs - left.totalMs).map(([name, time]) => ({
            label: t(`usage.phase.${name}`), values: [words.count(time.count), words.duration(time.totalMs)],
          }))} />
        <Breakdown title={t('usage.contents')} description={t('usage.contents.help')} empty={t('usage.none')}
          rows={countRows(byCount(summary.contentCategories).map(([name, count]) => ({ label: t(`usage.content.${name}`), count })))} />
      </Box>
      {(summary.runsIncomplete > 0 || cache.unknown > 0) && (
        <Typography variant="body2" color="textSecondary">
          {summary.runsIncomplete > 0 && tp('usage.note.incomplete', summary.runsIncomplete, { count: words.count(summary.runsIncomplete) })}{' '}
          {cache.unknown > 0 && tp('usage.note.cacheUnknown', cache.unknown, { count: words.count(cache.unknown) })}
        </Typography>
      )}
    </Stack>
  );
}
