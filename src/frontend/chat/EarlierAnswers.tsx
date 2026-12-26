'use client';

import { QuietButton, Sheet } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { lazyOptional } from '@/frontend/lazy';
import { magicLinkPath } from '@/frontend/utils/magicLink';
import { useKeyedState } from '@/frontend/hooks/useKeyedState';
import { useChatStore } from './store/react';
import styles from './ChatPage.module.css';

const EarlierRuns = lazyOptional(() => import('./EarlierRuns'), { name: 'EarlierRuns' });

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
      {!run.isGone && <QuietButton size="small" href={magicLinkPath({ kind: 'automation', id: automation })}>{t('chat.automation.open')}</QuietButton>}
      <Sheet open={isOpen} title={t('chat.automation.earlier')} onClose={() => setIsOpen(false)}>
        {isOpen && <EarlierRuns automation={automation} lastRun={run.newest} onAsked={() => setIsOpen(false)} onOpen={onOpen} />}
      </Sheet>
    </nav>
  );
}
