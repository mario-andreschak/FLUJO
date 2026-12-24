"use client";

import React from 'react';
import { Alert } from '@mui/material';
import { sandboxEndpointCache } from '@/frontend/components/Chat/appViewEndpoints';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useReading } from '@/frontend/hooks/useReading';
import type { ExposureMode } from '@/shared/types/storage';
import { ChoiceRow, SwitchRow } from './SavedRow';
import ServerAddressField from './ServerAddressField';

interface RunningExposure {
  active: ExposureMode;
  installMode: 'git' | 'container' | 'npm' | 'desktop';
  appViewPort: number;
  appViewAddressSet: boolean;
}

const EXPLANATIONS = {
  localhost: 'settings.network.localhostDescription',
  network: 'settings.network.networkWarning',
  public: 'settings.network.publicWarning',
} as const;

/** Who can open this FLUJO: this computer, the devices at home, or everybody. */
export default function NetworkExposureSettings() {
  const { settings, updateSettings } = useStorage();
  const { t } = useI18n();
  const reading = useReading<RunningExposure>('/api/network-exposure');
  const running = reading.value;
  const saved = settings.network?.exposure ?? running?.active;
  if (!saved) return <WhenRead from={reading}>{() => null}</WhenRead>;
  const isOpen = saved !== 'localhost';
  const acceptsAllPages = settings.network?.allowAllMcpAppContent === true;
  const needsAppViewAddress = running && (running.appViewAddressSet || window.location.protocol === 'https:'
    || (running.active !== 'localhost' && isOpen));

  return (
    <>
      <ChoiceRow<ExposureMode>
        name="exposure"
        label={t('settings.network.aria')}
        description={t(EXPLANATIONS[saved])}
        stored={saved}
        save={(exposure) => updateSettings((now) => ({ ...now, network: { ...now.network, exposure } }))}
        options={[
          { value: 'localhost', label: t('settings.network.localhost') },
          { value: 'network', label: t('settings.network.localNetwork') },
          { value: 'public', label: t('settings.network.public') },
        ]}
      />
      {running && running.active !== saved && <Alert severity="info">{t('settings.network.restartRequired')}</Alert>}
      {running?.installMode === 'container' && isOpen && <Alert severity="warning" sx={{ mt: 1 }}>{t('settings.network.containerPorts')}</Alert>}
      {needsAppViewAddress && (
        <ServerAddressField
          name="FLUJO_MCP_APP_SANDBOX_PUBLIC_URL"
          label={t('settings.network.appViewAddress')}
          help={t('settings.network.appViewAddressHelp', { port: running.appViewPort })}
          placeholder="https://apps.example.com"
          onSaved={() => sandboxEndpointCache.clear()}
        />
      )}
      {(needsAppViewAddress || acceptsAllPages) && (
        <SwitchRow
          name="all-app-content"
          label={t('settings.network.allowAllMcpAppContent')}
          description={t('settings.network.allowAllMcpAppContentDescription')}
          stored={acceptsAllPages}
          save={(allowAllMcpAppContent) => updateSettings((now) => ({
            ...now,
            network: { ...now.network, exposure: now.network?.exposure ?? saved, allowAllMcpAppContent },
          }))}
        />
      )}
    </>
  );
}
