'use client';

import { Alert } from '@mui/material';
import { useMay } from '@/frontend/access/rights';
import NewVersionNotice from '@/frontend/components/NewVersion/NewVersionNotice';
import { ButtonRow, QuietButton } from '@/frontend/components/ui';
import UsageSignalNotice from '@/frontend/components/UsageSignalNotice';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useTour } from '@/frontend/contexts/TourContext';
import { useChatStore } from '../store/react';
import { useSetupServices } from './services';
import { useReading } from '@/frontend/hooks/useReading';
import { PhoneLine } from '@/frontend/phone/PhoneLine';

function useShowsNews(): boolean {
  const { isActive, isBigTutorialActive } = useTour();
  const mayRunFlujo = useMay('installation');
  return mayRunFlujo && !isActive && !isBigTutorialActive;
}

/** Tells once that FLUJO counts its users, as soon as it has given somebody an answer. */
export function CountingNotice() {
  return useShowsNews() ? <UsageSignalNotice /> : null;
}

/** What matters for the whole installation, for those who can settle it. Each stands here until then. */
export function Notices() {
  const { t } = useI18n();
  const showsNews = useShowsNews();
  const maySetPassword = useMay('admin');
  const { settings, settingsHydrated, updateSettings } = useStorage();
  const isWanted = maySetPassword && settingsHydrated && settings.noPasswordLine !== 'gone';
  const hasChats = useChatStore(({ rows }) => rows.size > 0);
  const services = useSetupServices();
  const keysHaveNoPassword = useReading(isWanted ? 'password' : null, services.keysHaveNoPassword).value;

  return (
    <>
      {hasChats && <CountingNotice />}
      {isWanted && keysHaveNoPassword && (
        <Alert role="note" severity="warning">
          {t('chat.start.noPassword')}
          <ButtonRow>
            <QuietButton href="/settings?section=encryption">{t('chat.start.setPassword')}</QuietButton>
            <QuietButton onClick={() => { void updateSettings(now => ({ ...now, noPasswordLine: 'gone' })); }}>{t('chat.start.keepWithoutPassword')}</QuietButton>
          </ButtonRow>
        </Alert>
      )}
      {showsNews && <NewVersionNotice />}
      {hasChats && <PhoneLine />}
    </>
  );
}
