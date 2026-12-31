"use client";

import { Alert, Box } from '@mui/material';
import { useDoing } from '@/frontend/chat/setup/useDoing';
import { QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { request } from '@/frontend/utils/request';

/** People signed in here before, but nothing says any more whether they still should. FLUJO asks once and does not decide. */
export default function SignInBeforeNotice({ onAnswered }: { onAnswered: () => void }) {
  const { t } = useI18n();
  const { isBusy, failed, run } = useDoing();
  return (
    <Alert severity="warning" sx={{ borderRadius: 0 }}>
      {t('signIn.before.question')}
      {failed !== undefined && <Reason>{failed}</Reason>}
      <Box sx={{ display: 'flex', flexWrap: 'wrap', ml: -1 }}>
        <QuietButton size="small" href="/settings?section=users">{t('settings.users.turnOn.submit')}</QuietButton>
        <QuietButton size="small" loading={isBusy} onClick={() => void run(() => request('/api/accounts/mode', 'POST', { enabled: false }), onAnswered)}>
          {t('signIn.before.leaveOff')}
        </QuietButton>
      </Box>
    </Alert>
  );
}
