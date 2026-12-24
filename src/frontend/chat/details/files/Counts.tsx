'use client';

import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './Files.module.css';

/** How many lines came and went. */
export function Counts({ of: { added, removed } }: { of: { added: number; removed: number } }) {
  const { t, formatNumber } = useI18n();
  const counted = { added: formatNumber(added), removed: formatNumber(removed) };
  return (
    <span className={styles.counts}>
      <span style={visuallyHidden}>{t('chat.details.file.lines', counted)}</span>
      <span aria-hidden="true">
        {added > 0 && <span className={styles.plus}>+{counted.added}</span>}
        {' '}
        {removed > 0 && <span className={styles.minus}>−{counted.removed}</span>}
      </span>
    </span>
  );
}
