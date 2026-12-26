'use client';

import { useMemo, useState } from 'react';
import { Stack } from '@mui/material';
import { PageHead, QuietButton, Section, TabbedContent, WayUp } from '@/frontend/components/ui';
import { ALL_NUMBERS_WIDTH } from '@/frontend/components/ui/pageMargins';
import NotRead, { MayBeOld } from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import {
  addressNameOf, ownTimeZone, statisticsService, todayIn, type StatisticsArrayFilterKey, type StatisticsDashboardFilters,
} from '@/frontend/services/statistics';
import type { StatisticsAggregateResponse, StatisticsDetailKind, StatisticsRankings, StatisticsSort } from '@/shared/types/statistics';
import NothingUsed from '../NothingUsed';
import NumbersSearch from '../NumbersSearch';
import NumbersTable from '../NumbersTable';
import { addressOfPeriod, periodNamed, type Period } from '../period';
import PeriodChoice from '../PeriodChoice';
import { PreparingNote, ReadingBar, TimeZoneNote } from '../Reading';
import { ALL_NUMBERS_PAGE, SEARCH, USAGE_PAGE, useUsageAddress } from '../useUsageAddress';
import { useNumbers } from '../useNumbers';
import type { NumbersColumnName } from '../useNumbersColumns';
import ActiveFilters from './ActiveFilters';
import CompareVersions from './CompareVersions';
import FilterSheet from './FilterSheet';
import Overview from './Overview';
import SingleCalls from './SingleCalls';
import { FILTER_FIELDS, ROWS_OF } from './words';

interface Table {
  rows: 'people' | 'flows' | 'personas' | 'plannedExecutions' | 'models' | 'providers' | 'credentials' | 'nodes' | 'tools' | 'subflows' | 'apps' | 'machines';
  field: StatisticsArrayFilterKey;
  columns: NumbersColumnName[];
}

const RUNS: NumbersColumnName[] = ['runs', 'worked', 'failed', 'tokens', 'cost', 'runTime', 'toolsFailed'];
const REQUESTS: NumbersColumnName[] = ['requests', 'requestsFailed', 'tokens', 'cost', 'requestTime', 'fullest'];
const USES: NumbersColumnName[] = ['uses', 'usesWorked', 'usesFailed', 'useTime', 'sent', 'received', 'fromMemory'];
/** What can be looked at besides the overview, and the tables it shows. */
const VIEWS = {
  overview: [],
  models: [{ rows: 'models', field: 'modelIds', columns: REQUESTS }],
  flows: [{ rows: 'flows', field: 'flowIds', columns: RUNS }, { rows: 'personas', field: 'personaIds', columns: RUNS }],
  automations: [{ rows: 'plannedExecutions', field: 'plannedExecutionIds', columns: ['runs', 'worked', 'failed', 'skipped', 'tokens', 'cost', 'runTime'] }],
  people: [{ rows: 'people', field: 'personIds', columns: RUNS }],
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
  view: View;
}

const requestOf = ({ period: { from, to }, filters }: Omit<Question, 'view'>): StatisticsDashboardFilters => ({ ...filters, range: { from, to } });

/** The rows a view shows, and those with the names of what the numbers are limited to. */
const rankingsOf = ({ view, filters }: Question): Array<keyof StatisticsRankings> => [...new Set([
  ...VIEWS[view].map(({ rows }) => rows),
  ...(view === 'compare' ? ['revisions' as const] : []),
  ...FILTER_FIELDS.flatMap(field => (filters[field] && ROWS_OF[field]) ?? []),
])];
const read = (question: Question, signal: AbortSignal) => statisticsService.get(requestOf(question), rankingsOf(question), signal);

const isEmpty = ({ summary }: StatisticsAggregateResponse): boolean =>
  summary.runs + summary.schedulerSkips + summary.providerAttempts + summary.nodeVisits + summary.toolCalls + summary.subflowCalls === 0;

/** Every number FLUJO keeps about its work, with filters, single runs and a comparison of versions. */
export default function AllNumbersPage() {
  const { t } = useI18n();
  const { params, period, filters, hrefWith, hrefOfPeriod, change, choosePeriod, search, changeSearch } = useUsageAddress(ALL_NUMBERS_PAGE);
  const [isFiltering, setIsFiltering] = useState(false);
  const [list, setList] = useState<StatisticsDetailKind>();
  const today = todayIn(ownTimeZone());
  const view = VIEW_NAMES.find(name => name === params.get('show')) ?? 'overview';
  const { shown, isWaiting, failure, again } = useNumbers({ period, filters, view }, read);
  const request = useMemo(() => requestOf({ period, filters }), [period, filters]);

  const setFilter = (field: StatisticsArrayFilterKey, values: readonly string[]) => change({ [addressNameOf(field)]: values });
  const setSort = ({ field, direction }: StatisticsSort) => change({ sort: field, direction });
  const withoutFilters = Object.fromEntries(FILTER_FIELDS.map(field => [addressNameOf(field), null]));

  const tableOf = ({ rows, field, columns }: Table, question: Question, answer: StatisticsAggregateResponse) => (
    <Section key={rows} title={t(`usage.table.${rows}`)} description={t('usage.table.help')}>
      <NumbersTable
        key={JSON.stringify(question)}
        kind={rows}
        label={t(`usage.table.${rows}`)}
        nameLabel={t('usage.column.name')}
        columns={columns}
        hrefOf={row => hrefWith({ [addressNameOf(field)]: row.id, [SEARCH]: null })}
        rows={answer.rankings[rows]}
        nextCursor={answer.rankingCursors?.[rows]}
        search={search}
        read={(page, signal) => statisticsService.getRanking(requestOf(question), { dimension: rows, ...page }, signal)}
        sort={question.filters.sort}
        onSort={setSort}
      />
    </Section>
  );
  const content = () => {
    if (!shown) return null;
    const { answer, question } = shown;
    if (isEmpty(answer)) {
      return (
        <NothingUsed
          firstDay={answer.firstDay}
          period={question.period}
          isFiltered={FILTER_FIELDS.some(field => question.filters[field])}
          everythingHref={hrefWith({ ...withoutFilters, ...addressOfPeriod(periodNamed('all', today)) })}
        />
      );
    }
    return (
      <TabbedContent label={t('usage.view')} tabs={VIEW_NAMES.filter(key => key !== 'people' || answer.viewer?.seesPeople).map(key => ({ key, label: t(`usage.view.${key}`) }))} selected={view} onSelect={key => change({ show: key === 'overview' ? null : key, [SEARCH]: null })}>
        <Stack spacing={3} aria-busy={isWaiting}>
          {question.view === 'overview' && (
            <Overview answer={answer} period={question.period} today={today} onList={setList} hrefOf={bar => hrefOfPeriod({ name: 'days', from: bar.from, to: bar.to })} />
          )}
          {question.view === 'compare' && <CompareVersions versions={answer.rankings.revisions} filters={request} />}
          <NumbersSearch
            search={search}
            tables={VIEWS[question.view].map(({ rows }) => ({ rows: answer.rankings[rows], nextCursor: answer.rankingCursors?.[rows] }))}
            onSearch={changeSearch}
          />
          {VIEWS[question.view].map(table => tableOf(table, question, answer))}
        </Stack>
      </TabbedContent>
    );
  };

  return (
    <Stack spacing={2.5} sx={{ width: '100%', maxWidth: ALL_NUMBERS_WIDTH, mx: 'auto' }}>
      <div>
        <WayUp href={hrefWith({ ...withoutFilters, show: null, sort: null, direction: null, [SEARCH]: null }, USAGE_PAGE)}>{t('usage.title')}</WayUp>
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
      <ActiveFilters filters={filters} rankings={shown?.answer.rankings} onChange={setFilter} onClear={() => change(withoutFilters)} />
      {Boolean(failure) && (shown ? <MayBeOld failure={failure} onTryAgain={again} /> : <NotRead failure={failure} onTryAgain={again} />)}
      <TimeZoneNote used={shown?.answer.timeZone} />
      <PreparingNote isPreparing={shown?.answer.isPreparing} />
      <div>
        <ReadingBar isReading={isWaiting} />
        {content()}
      </div>
      <FilterSheet open={isFiltering} seesPeople={shown?.answer.viewer?.seesPeople ?? false} period={period} filters={filters} onChange={setFilter} onSort={setSort} onClose={() => setIsFiltering(false)} />
      <SingleCalls kind={list} filters={request} onClose={() => setList(undefined)} />
    </Stack>
  );
}
