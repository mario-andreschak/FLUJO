import { useI18n } from '@/frontend/contexts/I18nContext';
import type { StatisticsRankingRow, StatisticsSortField } from '@/shared/types/statistics';
import { useUsageWords, workedCallsShare, workedShare } from './useUsageWords';

export interface NumbersColumn {
  label: string;
  text: (row: StatisticsRankingRow) => string;
  sort?: StatisticsSortField;
}

/** Every column a table with numbers can have. */
export function useNumbersColumns() {
  const { t } = useI18n();
  const words = useUsageWords();
  const { count, duration, share, size } = words;
  return {
    runs: { label: t('usage.column.runs'), sort: 'runs', text: row => count(row.runs) },
    worked: { label: t('usage.column.worked'), text: row => share(workedShare(row)) },
    failed: { label: t('usage.column.failed'), sort: 'errors', text: row => count(row.errors) },
    skipped: { label: t('usage.column.skipped'), text: row => count(row.schedulerSkips) },
    tokens: { label: t('usage.column.tokens'), sort: 'tokens', text: row => words.tokens(row.usage) },
    cost: { label: t('usage.column.cost'), sort: 'cost', text: words.cost },
    runTime: { label: t('usage.column.runTime'), text: row => duration(row.runs ? row.runDuration.totalMs : undefined) },
    requests: { label: t('usage.column.requests'), sort: 'providerAttempts', text: row => count(row.providerAttempts) },
    requestsFailed: { label: t('usage.column.requestsFailed'), sort: 'providerErrors', text: row => count(row.providerErrors) },
    requestTime: { label: t('usage.column.requestTime'), text: row => duration(row.providerDuration.totalMs) },
    fullest: { label: t('usage.column.fullest'), text: row => share(row.peakContextUtilization || undefined) },
    visits: { label: t('usage.column.visits'), sort: 'nodeVisits', text: row => count(row.nodeVisits) },
    uses: { label: t('usage.column.uses'), sort: 'toolCalls', text: row => count(row.toolCalls) },
    usesWorked: { label: t('usage.column.worked'), text: row => share(workedCallsShare(row)) },
    usesFailed: { label: t('usage.column.failed'), sort: 'toolFailures', text: row => count(row.toolFailures) },
    toolsFailed: { label: t('usage.column.usesFailed'), sort: 'toolFailures', text: row => count(row.toolFailures) },
    useTime: { label: t('usage.column.useTime'), text: row => duration(row.toolDuration.averageMs) },
    sent: { label: t('usage.column.sent'), sort: 'requestBytes', text: row => size(row.toolPayload.request.totalBytes) },
    received: { label: t('usage.column.received'), sort: 'responseBytes', text: row => size(row.toolPayload.response.totalBytes) },
    fromMemory: { label: t('usage.column.fromMemory'), sort: 'cacheHitRate', text: row => share(row.cache.requests > 0 ? row.cache.hitRate : undefined) },
    helped: { label: t('usage.column.helped'), sort: 'subflowCalls', text: row => count(row.subflowCalls) },
    helpFailed: { label: t('usage.column.failed'), text: row => count(row.subflowFailures) },
    helpTime: { label: t('usage.column.runTime'), text: row => duration(row.subflowDuration.totalMs) },
  } satisfies Record<string, NumbersColumn>;
}

export type NumbersColumnName = keyof ReturnType<typeof useNumbersColumns>;
