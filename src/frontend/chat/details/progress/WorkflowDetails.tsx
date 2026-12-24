'use client';

import { WorkflowRun, workflowTokens } from '@/frontend/components/Chat/WorkflowRun';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { Mark, Quiet, Waiting } from '../pieces';
import { useDetails } from '../place';
import type { ItemProps } from '../types';
import { markOfRun, useWorkflowRuns } from './Workflows';

/** One workflow: its phases, its helpers and everything that can be done with it. */
export default function WorkflowDetails({ chatId, id }: ItemProps) {
  const { t, formatNumber } = useI18n();
  const { openItem } = useDetails();
  const copy = useWorkflowRuns(chatId);
  const run = copy.value?.find(({ runId }) => runId === id);
  if (!run) return copy.value ? <Quiet>{t('chat.details.notThere')}</Quiet> : <Waiting copy={copy} />;
  const nameOf = (helperChat: string) =>
    run.helpers.find(({ childConversationId }) => childConversationId === helperChat)?.label ?? t('chat.details.helper');
  return (
    <>
      <div style={{ display: 'flex', gap: 10 }}>
        <Mark state={markOfRun[run.status]} />
        <span>
          {t(`chat.details.state.${markOfRun[run.status]}`)}
          {' · '}
          {t('chat.workflow.summary', { helpers: formatNumber(run.helperCount), tokens: formatNumber(workflowTokens(run)) })}
        </span>
      </div>
      {run.description && <Quiet>{run.description}</Quiet>}
      <WorkflowRun
        run={run}
        conversationId={chatId}
        onOpenConversation={helperChat => openItem({ kind: 'chat', id: helperChat, title: nameOf(helperChat) })}
        onChanged={copy.reload}
      />
    </>
  );
}
