'use client';

import type { ReactNode } from 'react';
import { Alert } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './Setup.module.css';

/** Nothing until there is a reason. The words of a program stand behind "Details". */
export function Failed({ reason, children }: {
  reason?: string;
  /** What did not work, in a sentence. */
  children: ReactNode;
}) {
  const { t } = useI18n();
  if (reason === undefined) return null;
  return (
    <Alert severity="error">
      {children}
      {reason && (
        <details className={styles.reason}>
          <summary>{t('chat.page.errorDetails')}</summary>
          {reason}
        </details>
      )}
    </Alert>
  );
}
