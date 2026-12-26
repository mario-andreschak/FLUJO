'use client';

import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './ChangedFiles.module.css';

/** How many lines came and went. Nothing for a file without lines. */
export function Counts({ of: { added = 0, removed = 0 } }: { of: { added?: number; removed?: number } }) {
  const { t, formatNumber } = useI18n();
  if (added + removed === 0) return null;
  const counted = { added: formatNumber(added), removed: formatNumber(removed) };
  return (
    <span className={styles.counts}>
      <span style={visuallyHidden}>{t('files.lines', counted)}</span>
      <span aria-hidden="true">
        {added > 0 && <span className={styles.plus}>+{counted.added}</span>}
        {' '}
        {removed > 0 && <span className={styles.minus}>−{counted.removed}</span>}
      </span>
    </span>
  );
}
