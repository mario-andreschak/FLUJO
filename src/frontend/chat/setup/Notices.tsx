'use client';

import { Alert } from '@mui/material';
import NewVersionNotice from '@/frontend/components/NewVersion/NewVersionNotice';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSetupServices } from './services';
import { useLoaded } from './useLoaded';

/** What matters for the whole installation. Each stands here until it is settled. */
export function Notices() {
  const { t } = useI18n();
  const services = useSetupServices();
  const hasNoPassword = useLoaded(services.hasNoPassword, 'password').value;

  return (
    <>
      {hasNoPassword && (
        <Alert severity="warning" action={<QuietButton href="/settings?section=encryption">{t('chat.start.setPassword')}</QuietButton>}>
          {t('chat.start.noPassword')}
        </Alert>
      )}
      <NewVersionNotice />
    </>
  );
}
