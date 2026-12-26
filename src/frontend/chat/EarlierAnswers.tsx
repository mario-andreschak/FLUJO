'use client';

import LastRuns from '@/frontend/components/automations/page/LastRuns';
import { useAutomationNames } from '@/frontend/components/automations/page/useAutomationNames';
import { QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { serverNow } from '@/frontend/services/serverClock';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useChatStore } from './store/react';
import styles from './ChatPage.module.css';

const readAutomations = () => plannedExecutionsService.list({ throwOnError: true });

function EarlierRuns({ automation, lastRun, onAsked }: { automation: string; lastRun: string; onAsked: () => void }) {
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

/** Above the answer of an automation: the way to its other answers and to the automation itself. */
export function EarlierAnswers({ chatId, onOpen }: {
  chatId: string;
  onOpen: (chatId: string) => void;
}) {
  const { t } = useI18n();
  const { automation: run, plannedExecutionId: automation } = useChatStore(({ rows }) => rows.get(chatId)) ?? {};
  const [isOpen, setIsOpen] = useKeyedState(chatId, false);
  if (!run || !automation) return null;
  return (
    <nav className={styles.earlier} aria-label={t('chat.automation.title')}>
      {run.atWork && <QuietButton size="small" onClick={() => onOpen(run.atWork!)}>{t('chat.automation.atWork')}</QuietButton>}
      {run.newest !== chatId && <QuietButton size="small" onClick={() => onOpen(run.newest)}>{t('chat.automation.newest')}</QuietButton>}
      <QuietButton size="small" onClick={() => setIsOpen(true)}>{t('chat.automation.earlier')}</QuietButton>
      <QuietButton size="small" href={magicLinkPath({ kind: 'automation', id: automation })}>{t('chat.automation.open')}</QuietButton>
      <Sheet open={isOpen} title={t('chat.automation.earlier')} onClose={() => setIsOpen(false)}>
        {isOpen && <EarlierRuns automation={automation} lastRun={run.newest} onAsked={() => setIsOpen(false)} />}
      </Sheet>
    </nav>
  );
}
