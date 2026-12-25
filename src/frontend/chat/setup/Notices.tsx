'use client';

import { useState } from 'react';
import { Alert } from '@mui/material';
import { QuietButton } from '@/frontend/components/ui';
import UsageSignalNotice from '@/frontend/components/UsageSignalNotice';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useTour } from '@/frontend/contexts/TourContext';
import { useReloadWhenServerReturns } from '@/frontend/hooks/useReloadWhenServerReturns';
import { useSetupServices } from './services';
import { useDoing } from './useDoing';
import { useLoaded } from './useLoaded';

/** What matters for the whole installation. Each stands here until it is settled. */
export function Notices() {
  const { t } = useI18n();
  const { settings } = useStorage();
  const { isActive, isBigTutorialActive } = useTour();
  const services = useSetupServices();
  const keysHaveNoPassword = useLoaded(services.keysHaveNoPassword, 'password').value;
  const updateIsReady = useLoaded(services.updateIsReady, settings?.update?.checkOnStartup ? 'update' : null).value === true;
  const [state, setState] = useState<'ready' | 'restarting' | 'done'>('ready');
  const updating = useDoing();
  useReloadWhenServerReturns(state === 'restarting');

  return (
    <>
      {!isActive && !isBigTutorialActive && <UsageSignalNotice />}
      {keysHaveNoPassword && (
        <Alert severity="warning" action={<QuietButton href="/settings?section=encryption">{t('chat.start.setPassword')}</QuietButton>}>
          {t('chat.start.noPassword')}
        </Alert>
      )}
      {updateIsReady && state !== 'done' && (
        <Alert
          severity="info"
          action={(
            <QuietButton
              loading={updating.isBusy || state === 'restarting'}
              onClick={() => void updating.run(services.update, isRestarting => setState(isRestarting ? 'restarting' : 'done'))}
            >
              {t('chat.start.updateNow')}
            </QuietButton>
          )}
        >
          {t(updating.failed !== undefined ? 'chat.start.updateFailed' : state === 'restarting' ? 'chat.start.updating' : 'chat.start.updateReady')}
        </Alert>
      )}
    </>
  );
}
