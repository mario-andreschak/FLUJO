'use client';

import { useCallback } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { workflowService } from '@/frontend/services/workflows';
import type { WorkflowRunStatus, WorkflowRunView } from '@/shared/types/workflow';
import { Card, LongList, Section, Took, Waiting, type MarkState } from '../pieces';
import { useDetails } from '../place';
import { useChangesOf, useServerCopy } from '../useServerCopy';

export const markOfRun: Record<WorkflowRunStatus, MarkState> = {
  running: 'working',
  paused: 'paused',
  waiting_for_go_ahead: 'needs-you',
  completed: 'done',
  failed: 'failed',
  stopped: 'stopped',
};

export function useWorkflowRuns(chatId: string) {
  const read = useCallback(() => workflowService.listRuns(chatId), [chatId]);
  return useServerCopy(read, useChangesOf(chatId, 'workflows'));
}

const isOver = ({ status }: WorkflowRunView) => status === 'completed' || status === 'failed' || status === 'stopped';

/** The workflows of this chat. One line each; a press shows phases, helpers and what can be done. */
export function Workflows({ chatId }: { chatId: string }) {
  const { t, tp } = useI18n();
  const { openItem } = useDetails();
  const copy = useWorkflowRuns(chatId);
  if (!copy.value?.length && (copy.refused || !copy.problem)) return null;
  return (
    <Section title={t('chat.details.workflow.title')} section="workflows">
      <Waiting copy={copy} />
      <LongList
        items={copy.value ?? []}
        render={run => (
          <li key={run.runId}>
            <Card
              state={markOfRun[run.status]}
              title={run.name}
              detail={[
                t(`chat.details.state.${markOfRun[run.status]}`),
                isOver(run) ? undefined : run.enteredPhases.at(-1),
                tp('chat.details.helperCount', run.helperCount),
              ].filter(Boolean).join(' · ')}
              side={<Took from={run.createdAt} to={isOver(run) ? run.finishedAt ?? run.updatedAt : undefined} />}
              onOpen={() => openItem({ kind: 'workflow', id: run.runId, title: run.name })}
            />
          </li>
        )}
      />
    </Section>
  );
}
