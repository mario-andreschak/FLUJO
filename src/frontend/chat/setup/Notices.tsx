'use client';

import { Alert } from '@mui/material';
import NewVersionNotice from '@/frontend/components/NewVersion/NewVersionNotice';
import { QuietButton } from '@/frontend/components/ui';
import UsageSignalNotice from '@/frontend/components/UsageSignalNotice';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTour } from '@/frontend/contexts/TourContext';
import { useChatStore } from '../store/react';
import { useSetupServices } from './services';
import { useReading } from '@/frontend/hooks/useReading';

function useIsTouring(): boolean {
  const { isActive, isBigTutorialActive } = useTour();
  return isActive || isBigTutorialActive;
}

/** Tells once that FLUJO counts its users, as soon as it has given somebody an answer. */
export function CountingNotice() {
  return useIsTouring() ? null : <UsageSignalNotice />;
}

/** What matters for the whole installation. Each stands here until it is settled. */
export function Notices() {
  const { t } = useI18n();
  const isTouring = useIsTouring();
  const hasChats = useChatStore(({ rows }) => rows.size > 0);
  const services = useSetupServices();
  const keysHaveNoPassword = useReading('password', services.keysHaveNoPassword).value;

  return (
    <>
      {hasChats && <CountingNotice />}
      {keysHaveNoPassword && (
        <Alert severity="warning" action={<QuietButton href="/settings?section=encryption">{t('chat.start.setPassword')}</QuietButton>}>
          {t('chat.start.noPassword')}
        </Alert>
      )}
      {!isTouring && <NewVersionNotice />}
    </>
  );
}
