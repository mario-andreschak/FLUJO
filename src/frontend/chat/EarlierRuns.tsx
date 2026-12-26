'use client';

import LastRuns from '@/frontend/components/automations/page/LastRuns';
import { useAutomationNames } from '@/frontend/components/automations/page/useAutomationNames';
import { useReading } from '@/frontend/hooks/useReading';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { serverNow } from '@/frontend/services/serverClock';

const readAutomations = () => plannedExecutionsService.list({ throwOnError: true });

/** The runs of the automation that wrote a chat, each with its answer. */
export default function EarlierRuns({ automation, lastRun, onAsked }: { automation: string; lastRun: string; onAsked: () => void }) {
  const { value } = useReading('automations', readAutomations);
  const { names } = useAutomationNames(value?.executions, value?.timezone);
  const entry = value?.executions.find(({ execution }) => execution.id === automation);
  return entry && (
    <LastRuns
      execution={entry.execution}
      now={entry.now ?? []}
      lastRunId={lastRun}
      at={serverNow()}
      names={names}
      onRunAgain={run => { void plannedExecutionsService.runNow(automation, run).then(onAsked); }}
    />
  );
}
