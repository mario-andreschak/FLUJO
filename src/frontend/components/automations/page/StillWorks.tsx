'use client';

import { useState, type ReactNode } from 'react';
import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { chatService } from '@/frontend/services/chat';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import { createLogger } from '@/utils/logger';

const log = createLogger('frontend/components/automations/page/StillWorks');

const NAMED = 3;

/** One that asks works on nothing, and one that waits for its next try ends by itself. */
const workingOf = (entries: readonly PlannedExecutionListEntry[]) => entries
  .map(({ execution, now = [] }) => ({ name: execution.name, runs: now.filter(({ asks, waits }) => !asks && waits?.retryAt === undefined) }))
  .filter(({ runs }) => runs.length > 0);

/** The runs that go on although their automations were switched off, paused or deleted, with a way to stop them. */
export function stillWorks(entries: readonly PlannedExecutionListEntry[]): ReactNode {
  const working = workingOf(entries);
  if (!working.length) return undefined;
  const runs = working.flatMap(one => one.runs);
  return <StillWorks key={runs.map(({ runId }) => runId).join()} names={working.map(({ name }) => name)} count={runs.length} chats={runs.flatMap(({ conversationId }) => conversationId ?? [])} />;
}

function StillWorks({ names, count, chats }: { names: readonly string[]; count: number; chats: readonly string[] }) {
  const { t, tp, formatList } = useI18n();
  const [stop, setStop] = useState<'asked' | 'done' | 'failed'>();
  if (stop === 'done') return null;
  const askToStop = async () => {
    setStop('asked');
    const failed = (await Promise.allSettled(chats.map(id => chatService.cancel(id)))).filter(({ status }) => status === 'rejected');
    if (failed.length) log.warn('Runs could not be stopped', failed);
    setStop(failed.length ? 'failed' : 'done');
  };
  return (
    <>
      {tp('automations.page.stillWorks', count, {
        names: names.length > NAMED ? t('agents.andMore', { name: names[0], count: names.length - 1 }) : formatList([...names]),
      })}
      {' '}
      <QuietButton changes size="small" disabled={stop === 'asked'} onClick={() => void askToStop()}>{tp('automations.page.stopThem', count)}</QuietButton>
      {stop === 'failed' && <Typography role="alert" variant="body2" color="error">{tp('automations.page.notStopped', count)}</Typography>}
    </>
  );
}
