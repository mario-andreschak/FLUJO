'use client';

import { useState } from 'react';
import { IconButton } from '@mui/material';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { useMay } from '@/frontend/access/rights';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useReading } from '@/frontend/hooks/useReading';
import { NAMES_OF_APPS, type OtherApp } from '@/shared/types/broughtChats';
import { BringInSheet } from './BringInSheet';
import styles from './BringIn.module.css';

/** One line on the start page for somebody who worked with other apps on this computer. Used or clicked away, it is gone for good. */
export function BringInLine() {
  const { t, formatList } = useI18n();
  const { settings, settingsHydrated, updateSettings } = useStorage();
  const [open, setOpen] = useState(false);
  const mayChange = useMay('edit');
  const mayUseComputer = useMay('host');
  const isWanted = mayChange && mayUseComputer && settingsHydrated && settings.otherChatsLine !== 'gone';
  const { value } = useReading<{ apps: OtherApp[] }>(isWanted ? '/api/chat-imports/here?apps=1' : null);
  const settle = () => { void updateSettings(now => ({ ...now, otherChatsLine: 'gone' })); };
  const apps = value?.apps ?? [];

  return (
    <>
      {isWanted && apps.length > 0 && (
        <div className={styles.quietLine}>
          <QuietButton
            onClick={() => {
              setOpen(true);
              settle();
            }}
          >
            {t('bringIn.line', { apps: formatList(apps.map(app => NAMES_OF_APPS[app])) })}
          </QuietButton>
          <IconButton size="small" aria-label={t('ui.close')} onClick={settle}><CloseRounded fontSize="small" /></IconButton>
        </div>
      )}
      <BringInSheet open={open} onClose={() => setOpen(false)} />
    </>
  );
}
