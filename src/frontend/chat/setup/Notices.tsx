'use client';

import { Alert } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import NewVersionNotice from '@/frontend/components/NewVersion/NewVersionNotice';
import { QuietButton } from '@/frontend/components/ui';
import UsageSignalNotice from '@/frontend/components/UsageSignalNotice';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTour } from '@/frontend/contexts/TourContext';
import { useChatStore } from '../store/react';
import { useSetupServices } from './services';
import { useReading } from '@/frontend/hooks/useReading';

/** News is for those who can settle it, and never during a tour. */
function useShowsNews(): boolean {
  const { isActive, isBigTutorialActive } = useTour();
  return useMay('installation') && !isActive && !isBigTutorialActive;
}

/** Tells once that FLUJO counts its users, as soon as it has given somebody an answer. */
export function CountingNotice() {
  return useShowsNews() ? <UsageSignalNotice /> : null;
}

/** What matters for the whole installation, for those who can settle it. Each stands here until then. */
export function Notices() {
  const { t } = useI18n();
  const maySetPassword = useMay('admin');
  const showsNews = useShowsNews();
  const hasChats = useChatStore(({ rows }) => rows.size > 0);
  const services = useSetupServices();
  const keysHaveNoPassword = useReading('password', services.keysHaveNoPassword).value;

  return (
    <>
      {hasChats && <CountingNotice />}
      {maySetPassword && keysHaveNoPassword && (
        <Alert severity="warning" action={<QuietButton href="/settings?section=encryption">{t('chat.start.setPassword')}</QuietButton>}>
          {t('chat.start.noPassword')}
        </Alert>
      )}
      {showsNews && <NewVersionNotice />}
    </>
  );
}
