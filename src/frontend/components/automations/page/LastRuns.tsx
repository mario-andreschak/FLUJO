'use client';

import { useCallback, useEffect, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { plannedExecutionsService, type PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { PlannedExecution, RunNow, ShownRun } from '@/shared/types/plannedExecution';
import { isMissed } from './automationState';
import RunningRuns from './RunningRuns';
import RunRow from './RunRow';
import RunSheet from './RunSheet';
import type { PageNames } from './useAutomationNames';

const AT_FIRST = 5;
const MORE = 10;

interface Runs {
  /** Newest first. */
  shown: ShownRun[];
  /** Where the runs before these begin, or null at the first run ever. */
  older: number | null;
}

/** The runs of one automation, the newest first, as far back as FLUJO has them. */
export default function LastRuns({ execution, lastRun, now, at, names, onRun }: {
  execution: PlannedExecution;
  /** The ones that go on. */
  now: readonly RunNow[];
  lastRun: PlannedExecutionListEntry['lastRun'];
  at: number;
  names: PageNames;
  /** Starts it now, with the data of a run that was broken off when it is named. */
  onRun: (interruptedRunId?: string) => void;
}) {
  const { t } = useI18n();
  const [runs, setRuns] = useState<Runs>();
  const [isFailed, setIsFailed] = useState(false);
  const [count, setCount] = useState(AT_FIRST);
  const [openRun, setOpenRun] = useState<ShownRun>();
  const { id } = execution;

  const read = useCallback(() => plannedExecutionsService.loadRuns(id).then(answer => {
    setIsFailed(!answer);
    if (!answer) return;
    const newest = answer.runs.toReversed();
    setRuns(before => {
      const known = before?.shown.findIndex(({ runId }) => runId === newest.at(-1)?.runId) ?? -1;
      return before && known >= 0 ? { shown: [...newest, ...before.shown.slice(known + 1)], older: before.older } : { shown: newest, older: answer.older };
    });
  }), [id]);
  const news = JSON.stringify([lastRun?.runId, lastRun?.status, lastRun?.finishedAt, lastRun?.interrupted, now.map(({ runId }) => runId)]);
  useEffect(() => { void read(); }, [read, news]);

  const showMore = async () => {
    if (!runs) return;
    let { shown, older } = runs;
    while (older !== null && shown.length < count + MORE) {
      const answer = await plannedExecutionsService.loadRuns(id, older);
      if (!answer) {
        setIsFailed(true);
        break;
      }
      shown = [...shown, ...answer.runs.toReversed()];
      older = answer.older;
    }
    setRuns({ shown, older });
    setCount(count + MORE);
  };

  /** A run that asked has a record already and stands above, for as long as it is not over. */
  const over = runs?.shown.filter(({ runId }) => !now.some(run => run.runId === runId)) ?? [];

  return (
    <>
      {runs?.shown.length === 0 && now.length === 0 && <Typography variant="body2" color="textSecondary">{t('automations.run.none')}</Typography>}
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, mx: -1 }}>
        <RunningRuns runs={now} at={at} />
        {over.slice(0, count).map((record, index) => (
          <RunRow
            key={record.runId}
            record={record}
            at={at}
            names={names}
            onSelect={() => setOpenRun(record)}
            onRunNow={index === 0 && now.length === 0 && isMissed(record) ? onRun : undefined}
          />
        ))}
      </Box>
      {isFailed && (
        <Typography role="alert" variant="body2" color="error">
          {t('automations.run.notRead')} <QuietButton size="small" onClick={() => void read()}>{t('common.tryAgain')}</QuietButton>
        </Typography>
      )}
      {runs && (runs.shown.length > count || runs.older !== null) && (
        <Box sx={{ textAlign: 'right' }}><QuietButton onClick={() => void showMore()}>{t('automations.run.more')}</QuietButton></Box>
      )}
      <RunSheet
        record={openRun && (runs?.shown.find(({ runId }) => runId === openRun.runId) ?? openRun)}
        execution={execution}
        at={at}
        names={names}
        onClose={() => setOpenRun(undefined)}
        onRun={onRun}
      />
    </>
  );
}
