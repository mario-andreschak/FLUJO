"use client";

import { useState } from 'react';
import { Alert, Box } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { request } from '@/frontend/utils/request';

/** People signed in here before, but nothing says any more whether they still should. FLUJO asks once and does not decide. */
export default function SignInBeforeNotice({ onAnswered }: { onAnswered: () => void }) {
  const { t } = useI18n();
  const [isBusy, setIsBusy] = useState(false);
  const [hasFailed, setHasFailed] = useState(false);
  const leaveOff = async () => {
    setIsBusy(true);
    setHasFailed(false);
    try {
      await request('/api/accounts/mode', 'POST', { enabled: false });
      onAnswered();
    } catch {
      setHasFailed(true);
    }
    setIsBusy(false);
  };
  return (
    <Alert severity="warning" sx={{ borderRadius: 0 }}>
      {t('signIn.before.question')}{hasFailed && ` ${t('settings.users.failed')}`}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', ml: -1.5 }}>
        <QuietButton size="small" href="/settings?section=users">{t('settings.users.turnOn.submit')}</QuietButton>
        <QuietButton size="small" loading={isBusy} onClick={() => void leaveOff()}>{t('signIn.before.leaveOff')}</QuietButton>
      </Box>
    </Alert>
  );
}
