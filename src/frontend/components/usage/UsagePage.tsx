'use client';

import { Alert, Stack } from '@mui/material';
import { PageHead, QuietButton, Section, TabbedContent } from '@/frontend/components/ui';
import { USAGE_WIDTH } from '@/frontend/components/ui/pageMargins';
import NotRead, { MayBeOld } from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { addressNameOf, ownTimeZone, statisticsService, todayIn, type StatisticsArrayFilterKey } from '@/frontend/services/statistics';
import type { StatisticsSort } from '@/shared/types/statistics';
import NothingUsed from './NothingUsed';
import NumberCard, { NumberCards } from './NumberCard';
import NumbersSearch from './NumbersSearch';
import NumbersTable from './NumbersTable';
import { addressOfPeriod, barsOf, periodNamed, type Period, type UsageBar } from './period';
import PeriodChoice from './PeriodChoice';
import PlanCards, { usePlans } from './PlanCards';
import UsageChart from './UsageChart';
import { ALL_NUMBERS_PAGE, SEARCH, USAGE_PAGE, useUsageAddress } from './useUsageAddress';
import type { NumbersColumnName } from './useNumbersColumns';
import { useNumbers } from './useNumbers';
import { isNotReported, useUsageWords } from './useUsageWords';
import { PreparingNote, ReadingBar, TimeZoneNote } from './Reading';

interface Table {
  filter: StatisticsArrayFilterKey;
  sort: StatisticsSort;
  columns: NumbersColumnName[];
}

const TABLES = {
  models: { filter: 'modelIds', sort: { field: 'tokens', direction: 'desc' }, columns: ['runs', 'worked', 'tokens', 'cost'] },
  flows: { filter: 'flowIds', sort: { field: 'tokens', direction: 'desc' }, columns: ['runs', 'worked', 'tokens', 'runTime'] },
  apps: { filter: 'appIds', sort: { field: 'toolCalls', direction: 'desc' }, columns: ['uses', 'usesWorked', 'useTime'] },
} satisfies Record<string, Table>;
type By = keyof typeof TABLES;
const BY = Object.keys(TABLES) as By[];

interface Question {
  period: Period;
  by: By;
}

const read = ({ period, by }: Question, signal: AbortSignal) =>
  statisticsService.getUsage({ from: period.from, to: period.to }, by, TABLES[by].sort, signal);

/** What is left of the plans, what was spent, and what was used on the chosen days. */
export default function UsagePage() {
  const { t, tp } = useI18n();
  const words = useUsageWords();
  const { params, period, hrefWith, hrefOfPeriod, change, choosePeriod, search, changeSearch } = useUsageAddress(USAGE_PAGE);
  const by = BY.find(name => name === params.get('by')) ?? 'models';
  const { shown, isWaiting, failure, again } = useNumbers({ period, by }, read);
  const plans = usePlans();
  const isKnown = plans.isRead || !plans.loading;
  const today = todayIn(ownTimeZone());

  const tokensOf = (bar: UsageBar) => bar.days.reduce((sum, { summary }) => sum + summary.usage.totalTokens, 0);
  const describe = (bar: UsageBar) => t('usage.chart.tokens', { count: words.long(tokensOf(bar)) });

  const content = () => {
    if (!shown || !isKnown) return Boolean(failure) && <NotRead failure={failure} onTryAgain={again} />;
    const { answer, question } = shown;
    const { usage, runs, providerAttempts, toolCalls } = answer.total;
    const table = TABLES[question.by];
    const { step, bars } = barsOf(answer.daily, question.period);
    const isNothing = runs + providerAttempts + toolCalls === 0;
    const allNumbers = (changes = {}) => hrefWith({ ...addressOfPeriod(question.period), by: null, [SEARCH]: null, ...changes }, ALL_NUMBERS_PAGE);
    return (
      <Stack spacing={3} aria-busy={isWaiting}>
        {Boolean(failure) && <MayBeOld failure={failure} onTryAgain={again} />}
        <TimeZoneNote used={answer.timeZone} />
        <PreparingNote isPreparing={answer.isPreparing} />
        {plans.failed && !plans.isRead && <Alert severity="error">{t('models.allowance.failed')}</Alert>}
        {(plans.plans.length > 0 || answer.costs.length > 0) && (
          <NumberCards label={t('usage.cards')}>
            <PlanCards plans={plans.plans} rows={plans.rows} now={plans.now} loading={plans.loading} />
            {answer.costs.map(cost => (
              <NumberCard
                key={cost.id}
                title={cost.name ?? cost.id}
                value={words.money(cost.usd)}
                note={`${t('usage.spent')} · ${words.period(question.period)}`}
              />
            ))}
          </NumberCards>
        )}
        {isNothing ? (
          <NothingUsed firstDay={answer.firstDay} period={question.period} everythingHref={hrefOfPeriod(periodNamed('all', today))} />
        ) : (
          <>
            <Section
              title={bars.length > 1 ? t(`usage.chart.${step}`) : words.period(question.period)}
              description={isNotReported(usage) ? undefined : t('usage.chart.total', { count: words.long(usage.totalTokens) })}
            >
              {bars.length > 1 && (
                <UsageChart label={t(`usage.chart.${step}`)} bars={bars} step={step} today={today} valueOf={tokensOf} describe={describe}
                  hrefOf={bar => hrefOfPeriod({ name: 'days', from: bar.from, to: bar.to })} />
              )}
              {usage.unreportedCalls ? <Alert severity="info" sx={{ mt: 2 }}>{tp('usage.unreported', usage.unreportedCalls)}</Alert> : null}
            </Section>
            <div>
              <TabbedContent
                label={t('usage.by')}
                tabs={BY.map(key => ({ key, label: t(`usage.by.${key}`) }))}
                selected={by}
                onSelect={key => change({ by: key === 'models' ? null : key, [SEARCH]: null })}
                action={<QuietButton href={allNumbers()}>{t('usage.all')}</QuietButton>}
              >
                <NumbersSearch search={search} tables={[answer]} onSearch={changeSearch} />
                <NumbersTable
                  key={JSON.stringify(question)}
                  kind={question.by}
                  label={t(`usage.by.${question.by}`)}
                  nameLabel={t(`usage.kind.${question.by}`)}
                  columns={table.columns}
                  hrefOf={row => allNumbers({ [addressNameOf(table.filter)]: row.id })}
                  rows={answer.rows}
                  nextCursor={answer.nextCursor}
                  search={search}
                  read={(page, signal) => statisticsService.getRanking({ range: question.period, sort: table.sort }, { dimension: question.by, ...page }, signal)}
                />
              </TabbedContent>
            </div>
          </>
        )}
      </Stack>
    );
  };

  return (
    <Stack spacing={2.5} sx={{ width: '100%', maxWidth: USAGE_WIDTH, mx: 'auto' }}>
      <PageHead title={t('usage.title')} action={<PeriodChoice period={period} today={today} onChoose={choosePeriod} />} />
      <div>
        <ReadingBar isReading={isWaiting || !isKnown} />
        {content()}
      </div>
    </Stack>
  );
}
