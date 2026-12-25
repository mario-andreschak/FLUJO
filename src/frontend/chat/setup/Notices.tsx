'use client';

import { Alert } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import NewVersionNotice from '@/frontend/components/NewVersion/NewVersionNotice';
import { QuietButton } from '@/frontend/components/ui';
import UsageSignalNotice from '@/frontend/components/UsageSignalNotice';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTour } from '@/frontend/contexts/TourContext';
import { useSetupServices } from './services';
import { useReading } from '@/frontend/hooks/useReading';

/** What matters for the whole installation, for those who can settle it. Each stands here until then. */
export function Notices() {
  const { t } = useI18n();
  const { isActive, isBigTutorialActive } = useTour();
  const mayRunFlujo = useMay('installation');
  const maySetPassword = useMay('admin');
  const showsNews = mayRunFlujo && !isActive && !isBigTutorialActive;
  const services = useSetupServices();
  const keysHaveNoPassword = useReading('password', services.keysHaveNoPassword).value;

  return (
    <>
      {showsNews && <UsageSignalNotice />}
      {maySetPassword && keysHaveNoPassword && (
        <Alert severity="warning" action={<QuietButton href="/settings?section=encryption">{t('chat.start.setPassword')}</QuietButton>}>
          {t('chat.start.noPassword')}
        </Alert>
      )}
      {showsNews && <NewVersionNotice />}
    </>
  );
}
