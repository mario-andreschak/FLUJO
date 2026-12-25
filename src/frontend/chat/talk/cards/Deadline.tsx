'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './Cards.module.css';

/** Until when a step waits for the answer. */
export function Deadline({ at }: { at: string | undefined }) {
  const { t, formatDate } = useI18n();
  return at && (
    <p className={styles.small}>
      {t('chat.card.answerBy', { time: formatDate(Date.parse(at), { dateStyle: 'medium', timeStyle: 'short' }) })}
    </p>
  );
}
