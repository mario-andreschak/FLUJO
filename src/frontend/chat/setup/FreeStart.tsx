'use client';

import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Answerer } from './answerers';
import { KeyForm } from './KeyForm';
import styles from './Setup.module.css';

/** For somebody who pays for no AI and has never seen a key: an account, the key, and pasting it. */
export function FreeStart({ onLocal, onConnected }: {
  /** Opens the other way that costs nothing, where the person may use this computer. */
  onLocal?: () => void;
  onConnected: (answerer: Answerer) => void;
}) {
  const { t } = useI18n();
  return (
    <div className={styles.sheet}>
      <Typography>{t('chat.connect.free.about')}</Typography>
      <KeyForm service="openrouter" isFree onConnected={onConnected} />
      {onLocal && <div><QuietButton className={styles.flush} onClick={onLocal}>{t('chat.connect.free.local')}</QuietButton></div>}
    </div>
  );
}
