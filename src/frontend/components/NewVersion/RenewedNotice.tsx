"use client";

import React, { useSyncExternalStore } from 'react';
import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { outdatedPage } from '@/frontend/services/pageBuild';

/** Another version of FLUJO runs, and the page was not loaded again by itself because something typed here would be lost. */
export default function RenewedNotice() {
  const { t } = useI18n();
  const isOutdated = useSyncExternalStore(outdatedPage.watch, outdatedPage.is, () => false);
  return isOutdated && (
    <Alert
      severity="info"
      sx={{ borderRadius: 0 }}
      action={<QuietButton size="small" onClick={() => window.location.reload()}>{t('newVersion.loadPage')}</QuietButton>}
    >
      {t('newVersion.pageIsOlder')}
    </Alert>
  );
}
