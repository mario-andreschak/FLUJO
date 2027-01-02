'use client';

import { QuietButton, SecondButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { PersonaCreationDraft } from '@/shared/types/enduringAgent';
import styles from './AllAgents.module.css';
import { useNearTime } from './useNearTime';

/** An agent that somebody began to make. */
export function UnfinishedCard({ draft: { payload, updatedAt }, href, onDiscard }: { draft: PersonaCreationDraft; href: string; onDiscard: () => void }) {
  const { t } = useI18n();
  const near = useNearTime();
  const name = payload.name.trim() || t('agents.noName');
  return (
    <article aria-label={name} className={styles.card} data-quiet>
      <h3>{name}</h3>
      <p>{t('allAgents.unfinished', { time: near(updatedAt) })}</p>
      <div className={styles.actions}>
        <SecondButton href={href}>{t('allAgents.unfinished.goOn')}</SecondButton>
        <QuietButton changes onClick={onDiscard}>{t('allAgents.unfinished.discard')}</QuietButton>
      </div>
    </article>
  );
}

/** An agent whose files cannot be read now. The others are not in the way of it. */
export function UnreadCard({ name, onTryAgain }: { name: string | undefined; onTryAgain: () => Promise<unknown> }) {
  const { t } = useI18n();
  const title = name ?? t('agents.noName');
  return (
    <article aria-label={title} className={styles.card} data-quiet>
      <h3>{title}</h3>
      <p>{t('allAgents.unread')}</p>
      <div className={styles.actions}><QuietButton onClick={() => void onTryAgain()}>{t('ui.tryAgain')}</QuietButton></div>
    </article>
  );
}
