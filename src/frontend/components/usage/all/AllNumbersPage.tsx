'use client';

import { useMemo, useState } from 'react';
import ArrowBackRounded from '@mui/icons-material/ArrowBackRounded';
import { Stack } from '@mui/material';
import { EmptyState, PageHead, QuietButton, Section, TabbedContent } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  addressNameOf, ownTimeZone, statisticsService, todayIn, type StatisticsArrayFilterKey, type StatisticsDashboardFilters,
} from '@/frontend/services/statistics';
import {
  STATISTICS_THIS_MACHINE, type StatisticsAggregateResponse, type StatisticsDetailKind, type StatisticsRankings, type StatisticsSort,
} from '@/shared/types/statistics';
import NumbersTable from '../NumbersTable';
import { addressOfPeriod, periodNamed, type Period } from '../period';
import PeriodChoice from '../PeriodChoice';
import { ReadingBar, ReadingFailed, TimeZoneNote } from '../Reading';
import { ALL_NUMBERS_PAGE, USAGE_PAGE, useUsageAddress } from '../useUsageAddress';
import { useNumbers } from '../useNumbers';
import type { NumbersColumnName } from '../useNumbersColumns';
import ActiveFilters from './ActiveFilters';
import CompareVersions from './CompareVersions';
import FilterSheet from './FilterSheet';
import Overview from './Overview';
import SingleCalls from './SingleCalls';
import { FILTER_FIELDS } from './words';

interface Table {
  rows: keyof StatisticsRankings & ('flows' | 'plannedExecutions' | 'models' | 'providers' | 'credentials' | 'nodes' | 'tools' | 'subflows' | 'apps' | 'machines');
  field: StatisticsArrayFilterKey;
  columns: NumbersColumnName[];
}

const REQUESTS: NumbersColumnName[] = ['requests', 'requestsFailed', 'tokens', 'cost', 'requestTime', 'fullest'];
const USES: NumbersColumnName[] = ['uses', 'usesWorked', 'usesFailed', 'useTime', 'sent', 'received', 'fromMemory'];
/** What can be looked at besides the overview, and the tables it shows. */
const VIEWS = {
  overview: [],
  models: [{ rows: 'models', field: 'modelIds', columns: REQUESTS }],
  flows: [{ rows: 'flows', field: 'flowIds', columns: ['runs', 'worked', 'failed', 'tokens', 'cost', 'runTime', 'toolsFailed'] }],
  automations: [{ rows: 'plannedExecutions', field: 'plannedExecutionIds', columns: ['runs', 'worked', 'failed', 'skipped', 'tokens', 'runTime'] }],
  apps: [{ rows: 'apps', field: 'appIds', columns: USES }, { rows: 'tools', field: 'toolIds', columns: USES }],
  services: [{ rows: 'providers', field: 'providerIds', columns: REQUESTS }, { rows: 'credentials', field: 'credentialIds', columns: REQUESTS }],
  machines: [{ rows: 'machines', field: 'machineIds', columns: ['requests', 'tokens', 'requestTime', 'uses', 'toolsFailed'] }],
  steps: [{ rows: 'nodes', field: 'nodeIds', columns: ['visits', 'runs', 'failed', 'tokens', 'toolsFailed'] }],
  helpers: [{ rows: 'subflows', field: 'subflowIds', columns: ['helped', 'helpFailed', 'helpTime', 'tokens'] }],
  compare: [],
} satisfies Record<string, Table[]>;
type View = keyof typeof VIEWS;
const VIEW_NAMES = Object.keys(VIEWS) as View[];

interface Question {
  period: Period;
  filters: Omit<StatisticsDashboardFilters, 'range'>;
}

const requestOf = ({ period: { from, to }, filters }: Question): StatisticsDashboardFilters => ({ ...filters, range: { from, to } });
const read = (question: Question, signal: AbortSignal) => statisticsService.get(requestOf(question), signal);

const isEmpty = ({ summary }: StatisticsAggregateResponse): boolean =>
  summary.runs + summary.schedulerSkips + summary.providerAttempts + summary.nodeVisits + summary.toolCalls + summary.subflowCalls === 0;

/** Every number FLUJO keeps about its work, with filters, single runs and a comparison of versions. */
export default function AllNumbersPage() {
  const { t } = useI18n();
  const { params, period, filters, hrefWith, hrefOfPeriod, change, choosePeriod } = useUsageAddress(ALL_NUMBERS_PAGE);
  const { shown, isWaiting, hasFailed, again } = useNumbers({ period, filters }, read);
  const [isFiltering, setIsFiltering] = useState(false);
  const [list, setList] = useState<StatisticsDetailKind>();
  const today = todayIn(ownTimeZone());
  const view = VIEW_NAMES.find(name => name === params.get('show')) ?? 'overview';
  const request = useMemo(() => requestOf({ period, filters }), [period, filters]);

  const setFilter = (field: StatisticsArrayFilterKey, values: readonly string[]) => change({ [addressNameOf(field)]: values });
  const setSort = ({ field, direction }: StatisticsSort) => change({ sort: field, direction });
  const withoutFilters = Object.fromEntries(FILTER_FIELDS.map(field => [addressNameOf(field), null]));

  const tableOf = ({ rows, field, columns }: Table, question: Question, answer: StatisticsAggregateResponse) => (
    <Section key={rows} title={t(`usage.table.${rows}`)} description={t('usage.table.help')}>
      <NumbersTable
        key={JSON.stringify(question)}
        label={t(`usage.table.${rows}`)}
        nameLabel={t('usage.column.name')}
        nameOf={row => (row.id === STATISTICS_THIS_MACHINE && rows === 'machines' ? t('usage.thisMachine') : row.name || row.id)}
        columns={columns}
        hrefOf={row => hrefWith({ [addressNameOf(field)]: row.id })}
        rows={answer.rankings[rows]}
        nextCursor={answer.rankingCursors?.[rows]}
        readMore={cursor => statisticsService.getRanking(requestOf(question), { dimension: rows, cursor })}
        sort={question.filters.sort}
        onSort={setSort}
      />
    </Section>
  );
  const content = () => {
    if (!shown) return null;
    const { answer, question } = shown;
    if (isEmpty(answer)) {
      const isFiltered = FILTER_FIELDS.some(field => question.filters[field]);
      return <EmptyState title={t(isFiltered ? 'usage.nothing.filtered' : 'usage.nothing.title')} action={<QuietButton href={hrefWith({ ...withoutFilters, ...addressOfPeriod(periodNamed('all', today)) })}>{t('usage.nothing.action')}</QuietButton>} />;
    }
    return (
      <TabbedContent label={t('usage.view')} tabs={VIEW_NAMES.map(key => ({ key, label: t(`usage.view.${key}`) }))} selected={view} onSelect={key => change({ show: key === 'overview' ? null : key })}>
        <Stack spacing={3} aria-busy={isWaiting}>
          {view === 'overview' && (
            <Overview answer={answer} period={question.period} today={today} onList={setList} hrefOf={bar => hrefOfPeriod({ name: 'days', from: bar.from, to: bar.to })} />
          )}
          {view === 'compare' && <CompareVersions versions={answer.rankings.revisions} filters={request} />}
          {VIEWS[view].map(table => tableOf(table, question, answer))}
        </Stack>
      </TabbedContent>
    );
  };

  return (
    <Stack spacing={2.5} sx={{ width: '100%', maxWidth: 1440, mx: 'auto' }}>
      <div>
        <QuietButton size="small" startIcon={<ArrowBackRounded />} href={hrefWith({ ...withoutFilters, show: null, sort: null, direction: null }, USAGE_PAGE)} sx={{ ml: -1.25, mb: 0.5 }}>
          {t('usage.title')}
        </QuietButton>
        <PageHead
          title={t('usage.all')}
          description={t('usage.all.lead')}
          action={(
            <>
              <QuietButton onClick={() => setIsFiltering(true)}>{t('usage.filter')}</QuietButton>
              <PeriodChoice period={period} today={today} onChoose={choosePeriod} />
            </>
          )}
        />
      </div>
      <ActiveFilters filters={filters} answer={shown?.answer} onChange={setFilter} onClear={() => change(withoutFilters)} />
      {hasFailed && <ReadingFailed onRetry={again} />}
      <TimeZoneNote used={shown?.answer.timeZone} />
      <div>
        <ReadingBar isReading={isWaiting} />
        {content()}
      </div>
      <FilterSheet open={isFiltering} filters={filters} onChange={setFilter} onSort={setSort} onClose={() => setIsFiltering(false)} />
      <SingleCalls kind={list} filters={request} onClose={() => setList(undefined)} />
    </Stack>
  );
}
