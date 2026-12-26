'use client';

import { useCallback, useEffect, useState } from 'react';
import { Box, Typography } from '@mui/material';
import { ItemRow, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { dayAndTime, sentence } from '@/frontend/utils/automationText';
import type { PlannedExecution, RunNow, ShownRun } from '@/shared/types/plannedExecution';
import { withoutHelperNotes } from '@/shared/utils/helperResult';
import { plainLineOf } from '@/shared/utils/lineOf';
import { runState } from './automationState';
import RunningRuns from './RunningRuns';
import RunSheet, { useRunFacts } from './RunSheet';
import type { PageNames } from './useAutomationNames';

const AT_FIRST = 5;
const MORE = 10;

interface Runs {
  /** Newest first. */
  shown: ShownRun[];
  /** Where the runs before these begin, or null at the first run ever. */
  older: number | null;
}

function RunRow({ record, at, names, onSelect }: { record: ShownRun; at: number; names: PageNames; onSelect: () => void }) {
  const i18n = useI18n();
  const { durationOf } = useRunFacts();
  const { state, text, detail } = runState(record, i18n, names);
  const problems = record.problemReports?.length ?? 0;
  const answer = plainLineOf(withoutHelperNotes(record.outputText ?? ''));
  const facts = [
    text,
    state === 'done' ? durationOf(record) : detail,
    ...(record.stalled ? [i18n.t('automations.run.stalled')] : []),
    ...(problems ? [i18n.tp('automations.run.problems', problems)] : []),
  ].filter(Boolean).join(' · ');
  return (
    <Box component="li" sx={{ borderBottom: 1, borderColor: 'divider' }}>
      <ItemRow
        onSelect={onSelect}
        primary={sentence(dayAndTime(record.firedAt, at, i18n))}
        secondary={answer && <Box component="span" sx={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{answer}</Box>}
        state={<Typography component="span" variant="body2" color={state === 'failed' ? 'error' : 'textSecondary'} sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>{facts}</Typography>}
      />
    </Box>
  );
}

/** The runs of one automation, the newest first, as far back as FLUJO has them. */
export default function LastRuns({ execution, lastRunId, now, at, names, onRunAgain }: {
  execution: PlannedExecution;
  /** The ones that go on. */
  now: readonly RunNow[];
  /** A new one makes the list read again. */
  lastRunId?: string;
  at: number;
  names: PageNames;
  onRunAgain: (runId: string) => void;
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
  useEffect(() => { void read(); }, [read, lastRunId]);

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

  return (
    <>
      {runs?.shown.length === 0 && now.length === 0 && <Typography variant="body2" color="textSecondary">{t('automations.run.none')}</Typography>}
      <Box component="ul" sx={{ listStyle: 'none', m: 0, p: 0, mx: -1 }}>
        <RunningRuns runs={now} at={at} />
        {runs?.shown.slice(0, count).map(record => (
          <RunRow key={record.runId} record={record} at={at} names={names} onSelect={() => setOpenRun(record)} />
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
        record={openRun}
        at={at}
        names={names}
        onClose={() => setOpenRun(undefined)}
        onRunAgain={runId => { setOpenRun(undefined); onRunAgain(runId); }}
      />
    </>
  );
}
