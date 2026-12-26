"use client";

import React from 'react';
import { Alert, Typography } from '@mui/material';
import WhenRead from '@/frontend/components/shared/WhenRead';
import { Fold } from '@/frontend/components/ui';
import Needs from '@/frontend/access/Needs';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useReading } from '@/frontend/hooks/useReading';
import { request } from '@/frontend/utils/request';
import CredentialMigrationSettings from './CredentialMigrationSettings';
import { ChangePasswordForm, SetPasswordForm } from './PasswordForms';
import SystemKeySettings, { parseSystemKeyStatus, STORE_NAME_KEYS, type SystemKeyStatus } from './SystemKeySettings';

const PROTECTIONS = ['uninitialized', 'legacy-default', 'passphrase', 'operator-file', 'os-store'] as const;
type Protection = typeof PROTECTIONS[number];

interface Status {
  initialized: boolean;
  protection: Protection;
  locked: boolean;
  lostKeys: boolean;
  systemKey: SystemKeyStatus | null;
}

const USUALLY: Status = {
  initialized: true,
  protection: 'os-store',
  locked: false,
  lostKeys: false,
  systemKey: { available: 'windows', keptIn: 'windows', recoveryKeySaved: false, problem: null },
};

async function readStatus(address: string): Promise<Status> {
  const answer = await request<Record<string, unknown>>(address);
  const protection = PROTECTIONS.find((known) => known === answer.protection);
  if (typeof answer.initialized !== 'boolean' || !protection) throw new Error('Encryption status unavailable');
  return {
    initialized: answer.initialized,
    protection,
    locked: answer.locked === true,
    lostKeys: answer.lostKeys === true,
    systemKey: parseSystemKeyStatus(answer.systemKey),
  };
}

/** How the keys of this workspace are protected, and the password that protects them. */
export default function EncryptionSettings({ open }: { open: boolean }) {
  const reading = useReading('/api/encryption/secure', readStatus);
  return <WhenRead from={reading} usually={USUALLY}>{(status) => <Protected {...status} open={open} />}</WhenRead>;
}

function Protected({ initialized, protection, locked, lostKeys, systemKey, open }: Status & { open: boolean }) {
  const { t } = useI18n();
  const isDefault = protection === 'legacy-default';
  const store = t(STORE_NAME_KEYS[systemKey?.keptIn ?? systemKey?.available ?? 'windows']);
  const names: Readonly<Record<Protection, string>> = {
    uninitialized: t('settings.encryption.statusNone'),
    'legacy-default': t('settings.encryption.statusDefault'),
    passphrase: t('settings.encryption.statusCustom'),
    'operator-file': t('settings.encryption.statusOperator'),
    'os-store': t('settings.systemKey.status', { store }),
  };

  return (
    <>
      {(initialized || !lostKeys) && <Typography sx={{ fontWeight: 570, mb: 1 }}>{names[protection]}</Typography>}
      {lostKeys && <Alert severity="warning" sx={{ mb: 1 }}>{t('settings.encryption.lostKeys')}</Alert>}
      <SystemKeySettings protection={protection} locked={locked} status={systemKey} />
      {protection === 'operator-file' && <Typography color="textSecondary">{t('settings.encryption.operatorHelp')}</Typography>}
      {protection === 'uninitialized' && (
        <>
          <Typography color="textSecondary">{t('settings.encryption.newHelp')}</Typography>
          <Needs right="admin"><SetPasswordForm /></Needs>
        </>
      )}
      {isDefault && <Needs right="admin"><SetPasswordForm locksSavedKeys /></Needs>}
      {protection === 'passphrase' && (
        <>
          <Typography color="textSecondary">{t('settings.encryption.lostPassword')}</Typography>
          <Fold title={t('settings.encryption.changeTitle')} defaultOpen={open}><Needs right="admin"><ChangePasswordForm /></Needs></Fold>
        </>
      )}
      {initialized && (
        <Fold title={t(isDefault ? 'settings.encryption.more' : 'settings.migration.title')}>
          {protection === 'os-store' && <Typography color="textSecondary" sx={{ mb: 1 }}>{t('settings.systemKey.passwordInstead')}</Typography>}
          <Needs right="admin"><CredentialMigrationSettings /></Needs>
        </Fold>
      )}
    </>
  );
}
