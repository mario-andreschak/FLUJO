'use client';

import { MainButton, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Matter, MatterOptions } from '@/shared/types/chatPage';
import { AskCard } from './Card';
import styles from './Cards.module.css';
import { useMatter } from './matterCards';

/** An agent with memory made a note. It counts only once the person keeps it. */
export function NoteCard({ matter }: { matter: Matter }) {
  const { t } = useI18n();
  const { from, problem, answer } = useMatter(matter);
  const { agent, instead } = matter.options as MatterOptions['note'];
  return (
    <AskCard
      from={from}
      tone="plain"
      title={t('chat.card.wantsToRemember', { name: agent })}
      why={matter.text}
      problem={problem}
      buttons={(
        <>
          <MainButton onClick={() => answer({ action: 'keep' })}>{t('chat.card.keepNote')}</MainButton>
          <QuietButton onClick={() => answer({ action: 'drop' })}>{t('chat.card.dropNote')}</QuietButton>
        </>
      )}
    >
      {instead && <p className={styles.small} dir="auto">{t('chat.card.noteInstead', { text: instead })}</p>}
    </AskCard>
  );
}
