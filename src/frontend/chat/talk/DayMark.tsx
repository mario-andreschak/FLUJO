'use client';

import { useI18n } from '@/frontend/contexts/I18nContext';
import { useServerNow } from '@/frontend/services/serverClock';
import styles from './ReadingColumn.module.css';

/** Stands where the day changes. */
export function DayMark({ at, as: Mark = 'div' }: { at: number; as?: 'div' | 'li' }) {
  const { t, formatDate } = useI18n();
  const now = new Date(useServerNow(60_000));
  const day = new Date(at);
  const dayAfter = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1);
  const isOtherYear = day.getFullYear() !== now.getFullYear();
  const name = day.toDateString() === now.toDateString()
    ? t('chat.talk.today')
    : dayAfter.toDateString() === now.toDateString()
      ? t('chat.talk.yesterday')
      : formatDate(at, { weekday: 'short', day: 'numeric', month: 'short', ...(isOtherYear ? { year: 'numeric' } : {}) });
  return <Mark role={Mark === 'div' ? 'listitem' : undefined} className={styles.day}>{name}</Mark>;
}
