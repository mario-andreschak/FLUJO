'use client';

import type { ReactNode } from 'react';
import { Alert } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import styles from './Setup.module.css';

/** Nothing until there is a reason. The words of a program stand behind "Details". */
export function Failed({ reason, children, action, onClose }: {
  reason?: string;
  /** What did not work, in a sentence. */
  children: ReactNode;
  /** What the person can do about it. */
  action?: ReactNode;
  /** The person read it. */
  onClose?: () => void;
}) {
  const { t } = useI18n();
  if (reason === undefined) return null;
  return (
    <Alert severity="error" onClose={onClose}>
      {children}
      {reason && (
        <details className={styles.reason}>
          <summary>{t('chat.page.errorDetails')}</summary>
          {reason}
        </details>
      )}
      {action && <div>{action}</div>}
    </Alert>
  );
}

export function ConnectFailed({ reason }: { reason?: string }) {
  const { t } = useI18n();
  return <Failed reason={reason}>{t('chat.connect.failed')}</Failed>;
}
