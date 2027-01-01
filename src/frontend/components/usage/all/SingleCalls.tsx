'use client';

import { useCallback, useEffect, useState } from 'react';
import { Alert, Box, Stack, Typography } from '@mui/material';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { MayBeOld } from '@/frontend/components/shared/NotRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { statisticsService, type StatisticsDashboardFilters } from '@/frontend/services/statistics';
import type { StatisticsDetailKind, StatisticsDetailResponse, StatisticsDetailRow } from '@/shared/types/statistics';
import { ReadingBar } from '../Reading';
import { useOwnWords } from '../useRowNames';
import { useUsageWords } from '../useUsageWords';

export interface SingleCallsProps {
  /** Which list is open. */
  kind?: StatisticsDetailKind;
  filters: StatisticsDashboardFilters;
  onClose: () => void;
}

function useSingleCallWords() {
  const { t, formatDayAndTime } = useI18n();
  const words = useUsageWords();
  const agents = useOwnWords().flows ?? {};
  const titleOf = (row: StatisticsDetailRow): string => {
    if (row.kind === 'run') return `${row.flowName ?? agents[row.flowId ?? ''] ?? row.flowId ?? row.runId} · ${t(`usage.status.${row.status}`)}`;
    if (row.kind === 'tool') return `${row.toolName ?? row.toolId} · ${t(`usage.status.${row.outcome}`)}`;
    return `${row.subflowName ?? row.subflowId} · ${t(`usage.status.${row.outcome}`)}`;
  };
  const factsOf = (row: StatisticsDetailRow): string[] => [
    formatDayAndTime(row.timestamp),
    ...(row.durationMs === undefined ? [] : [words.duration(row.durationMs)]),
    ...(row.kind === 'run' ? [
      `${t('usage.column.uses')}: ${words.count(row.toolCalls)}`,
      `${t('usage.column.tokens')}: ${words.short(row.totalTokens)}`,
      ...(row.personaAttribution ? [`${t('usage.field.personaIds')}: ${row.personaAttribution.personaId}`] : []),
      ...(row.personaAttribution?.activityId ? [`${t('usage.field.activityIds')}: ${row.personaAttribution.activityId}`] : []),
      ...(row.personaAttribution?.behaviorRevisionId ? [`${t('usage.field.behaviorRevisionIds')}: ${row.personaAttribution.behaviorRevisionId}`] : []),
    ] : []),
    ...(row.kind === 'tool' ? [
      ...(row.requestBytes === undefined ? [] : [`${t('usage.column.sent')}: ${words.size(row.requestBytes)}`]),
      ...(row.responseBytes === undefined ? [] : [`${t('usage.column.received')}: ${words.size(row.responseBytes)}`]),
      ...(row.cacheOutcome ? [t(`usage.cache.${row.cacheOutcome}`)] : []),
    ] : []),
    ...(row.kind === 'subflow' ? [
      t(`usage.helperMode.${row.mode}`),
      ...(row.waitMs === undefined ? [] : [`${t('usage.phase.subflowWait')}: ${words.duration(row.waitMs)}`]),
    ] : []),
    ...(row.errorClass ? [t(`usage.error.${row.errorClass}`)] : []),
  ];
  return { titleOf, factsOf };
}

function CallList({ kind, filters }: { kind: StatisticsDetailKind; filters: StatisticsDashboardFilters }) {
  const { t } = useI18n();
  const words = useUsageWords();
  const { titleOf, factsOf } = useSingleCallWords();
  const [rows, setRows] = useState<StatisticsDetailRow[]>([]);
  const [page, setPage] = useState<StatisticsDetailResponse>();
  const [state, setState] = useState<'reading' | 'failed' | 'read'>('reading');

  const read = useCallback((cursor?: string, signal?: AbortSignal) =>
    statisticsService.getDetails(filters, { kind, cursor }, signal).then((next) => {
      if (signal?.aborted) return;
      setRows(known => (cursor ? [...known, ...next.rows] : next.rows));
      setPage(next);
      setState('read');
    }, () => {
      if (!signal?.aborted) setState('failed');
    }), [filters, kind]);
  useEffect(() => {
    const controller = new AbortController();
    void read(undefined, controller.signal);
    return () => controller.abort();
  }, [read]);
  const goOn = () => {
    if (state === 'reading') return;
    setState('reading');
    void read(page?.nextCursor);
  };

  return (
    <Stack spacing={2}>
      <Typography variant="body2" color="textSecondary">{t('usage.all.lead')}</Typography>
      {page?.recordsFrom && (
        <Alert severity="info">{t('usage.list.recordsFrom', { day: words.day(page.recordsFrom) })}</Alert>
      )}
      {page && rows.length === 0 && <Typography>{t('usage.table.empty')}</Typography>}
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {rows.map((row, index) => (
          <Box component="li" key={`${row.runId}-${index}`} sx={{ py: 1, borderBottom: 1, borderColor: 'divider', overflowWrap: 'anywhere' }}>
            <Typography sx={{ fontWeight: 570 }}>{titleOf(row)}</Typography>
            <Typography variant="body2" color="textSecondary">{factsOf(row).join(' · ')}</Typography>
          </Box>
        ))}
      </Box>
      <ReadingBar isReading={state === 'reading'} />
      {state === 'failed' && <MayBeOld failure={undefined} reason="" onTryAgain={goOn}>{t('usage.failed')}</MayBeOld>}
      {page && rows.length > 0 && (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography variant="body2" color="textSecondary">{t('usage.list.shown', { shown: words.count(rows.length), total: words.count(page.total) })}</Typography>
          {page.nextCursor && state !== 'failed' && <QuietButton onClick={goOn} aria-disabled={state === 'reading'}>{t('usage.table.more')}</QuietButton>}
        </Stack>
      )}
    </Stack>
  );
}

/** Single runs, tool uses or helper calls, the newest first. */
export default function SingleCalls({ kind, filters, onClose }: SingleCallsProps) {
  const { t } = useI18n();
  return (
    <Sheet open={kind !== undefined} title={kind ? t(`usage.list.${kind}`) : ''} onClose={onClose}>
      {kind && <CallList key={`${kind} ${JSON.stringify(filters)}`} kind={kind} filters={filters} />}
    </Sheet>
  );
}
