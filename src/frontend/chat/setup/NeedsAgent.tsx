'use client';

import { Typography } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import styles from './Setup.module.css';

/** Somebody decided in Settings that no chat uses an AI without an agent. */
export const useNeedsAgent = () => useStorage().settings?.modelAccess?.quickChat === false;

export function NeedsAgent() {
  const { t } = useI18n();
  return (
    <section aria-label={t('chat.setup.needsAgent')} className={styles.group}>
      <Typography color="textSecondary">{t('chat.setup.needsAgent')}</Typography>
      <div>
        <QuietButton href="/flows">{t('chat.setup.toAgents')}</QuietButton>
        <QuietButton href="/settings?section=folderAccess">{t('chat.setup.changeInSettings')}</QuietButton>
      </div>
    </section>
  );
}
