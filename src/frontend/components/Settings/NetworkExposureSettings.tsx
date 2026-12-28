"use client";

import React, { useState } from 'react';
import { Alert, Box, Typography } from '@mui/material';
import { sandboxEndpointCache } from '@/frontend/components/Chat/appViewEndpoints';
import { StartAgain } from '@/frontend/components/NewVersion/StartAgain';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import NotSaved from '@/frontend/components/shared/NotSaved';
import { useReading, type Reading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import type { ChangeTopic } from '@/shared/types/changes';
import type { ExposureMode, NetworkExposure } from '@/shared/types/storage';
import { TurnOnForm } from './accounts/SignIn';
import CloseForOthers from './CloseForOthers';
import { ChoiceRow, SwitchRow } from './SavedRow';
import ServerAddressField from './ServerAddressField';

const ADDRESS = '/api/network-exposure';
const VERSIONS: readonly ChangeTopic[] = ['versions'];

const EXPLANATIONS = {
  localhost: 'settings.network.localhostDescription',
  network: 'settings.network.networkWarning',
  public: 'settings.network.publicWarning',
} as const;

const save = (change: { chosen?: ExposureMode; acceptsAllPages?: boolean }) => request<NetworkExposure>(ADDRESS, 'PATCH', change);

function reloadWholePage() {
  window.location.reload();
}

const USUALLY: NetworkExposure = {
  active: 'localhost',
  chosen: 'localhost',
  acceptsAllPages: false,
  isHeldBack: false,
  isSignInSetUp: false,
  isOnlyPerson: true,
  installMode: 'npm',
  appViewPort: 0,
  appViewAddressSet: false,
};

/** Who can open this FLUJO: this computer, the devices at home, or everybody. */
export default function NetworkExposureSettings({ reloadPage = reloadWholePage }: { open?: boolean; reloadPage?: () => void }) {
  const reading = useReading<NetworkExposure>(ADDRESS, request, VERSIONS);
  return <WhenRead from={reading} usually={USUALLY}>{(running) => <Exposure running={running} reading={reading} reloadPage={reloadPage} />}</WhenRead>;
}

function Exposure({ running, reading, reloadPage }: { running: NetworkExposure; reading: Reading<NetworkExposure>; reloadPage: () => void }) {
  const { t } = useI18n();
  const [waiting, setWaiting] = useState<ExposureMode>();
  const [notSaved, setNotSaved] = useState<unknown>();
  const chosen = waiting ?? running.chosen;
  const isOpen = chosen !== 'localhost';
  const needsSignIn = isOpen && !running.isSignInSetUp;
  const needsAppViewAddress = running.appViewAddressSet || window.location.protocol === 'https:'
    || (running.active !== 'localhost' && isOpen);

  const choose = async (next: ExposureMode) => {
    if (next !== 'localhost' && !running.isSignInSetUp) {
      setWaiting(next);
      return false;
    }
    reading.show(await save({ chosen: next }));
    setWaiting(undefined);
    if (notSaved) reloadPage();
  };
  const saveWhatWaits = async () => {
    try {
      await save({ chosen });
      reloadPage();
    } catch (cause) {
      setNotSaved(cause);
      setWaiting(undefined);
      await reading.readAgain();
    }
  };

  return (
    <>
      <ChoiceRow<ExposureMode>
        name="exposure"
        label={t('settings.network.aria')}
        description={t(EXPLANATIONS[chosen])}
        stored={chosen}
        save={choose}
        options={[
          { value: 'localhost', label: t('settings.network.localhost') },
          { value: 'network', label: t('settings.network.localNetwork') },
          { value: 'public', label: t('settings.network.public') },
        ]}
      />
      {notSaved !== undefined && <NotSaved cause={notSaved} />}
      {needsSignIn && (
        <Box sx={{ mt: 1 }}>
          <Typography sx={{ mb: 2 }}>{t('people.reach.signInFirst')}</Typography>
          <TurnOnForm reloadPage={() => void saveWhatWaits()} />
        </Box>
      )}
      {!needsSignIn && running.active !== chosen && <Box sx={{ mt: 1 }}><StartAgain why={t('settings.network.restartRequired')} /></Box>}
      {!waiting && isOpen && <CloseForOthers exposure={running} readAgain={reading.readAgain} />}
      {running.installMode === 'container' && isOpen && <Typography color="textSecondary" sx={{ mt: 1 }}>{t('settings.network.containerPorts')}</Typography>}
      <QuietButton href="/phone" sx={{ ml: -1.5 }}>{t('phone.title')}</QuietButton>
      {needsAppViewAddress && (
        <ServerAddressField
          name="FLUJO_MCP_APP_SANDBOX_PUBLIC_URL"
          label={t('settings.network.appViewAddress')}
          help={t('settings.network.appViewAddressHelp', { port: running.appViewPort })}
          placeholder="https://apps.example.com"
          onSaved={() => sandboxEndpointCache.clear()}
        />
      )}
      {(needsAppViewAddress || running.acceptsAllPages) && (
        <SwitchRow
          name="all-app-content"
          label={t('settings.network.allowAllMcpAppContent')}
          description={t('settings.network.allowAllMcpAppContentDescription')}
          stored={running.acceptsAllPages}
          save={async (acceptsAllPages) => reading.show(await save({ acceptsAllPages }))}
        />
      )}
    </>
  );
}
