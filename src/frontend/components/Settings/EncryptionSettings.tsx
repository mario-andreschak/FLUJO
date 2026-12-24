"use client";

import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Typography } from '@mui/material';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useInterval } from '@/frontend/hooks/timing';
import { request } from './api';
import CredentialMigrationSettings from './CredentialMigrationSettings';
import { ChangePasswordForm, SetPasswordForm } from './PasswordForms';
import SystemKeySettings, { parseSystemKeyStatus, STORE_NAME_KEYS, type SystemKeyStatus } from './SystemKeySettings';

const PROTECTIONS = ['uninitialized', 'legacy-default', 'passphrase', 'operator-file', 'os-store'] as const;
type Protection = typeof PROTECTIONS[number];

const TRY_AGAIN_MS = 5_000;

interface Status {
  initialized: boolean;
  protection: Protection;
  locked: boolean;
  systemKey: SystemKeyStatus | null;
}

async function readStatus(): Promise<Status> {
  const answer = await request<Record<string, unknown>>('/api/encryption/secure', 'POST', { action: 'status' });
  const protection = PROTECTIONS.find((known) => known === answer.protection);
  if (typeof answer.initialized !== 'boolean' || !protection) throw new Error('Encryption status unavailable');
  return {
    initialized: answer.initialized,
    protection,
    locked: answer.locked === true,
    systemKey: parseSystemKeyStatus(answer.systemKey),
  };
}

/** How the keys of this workspace are protected, and the password that protects them. */
export default function EncryptionSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  const [status, setStatus] = useState<Status | null>(null);
  const [hasFailed, setHasFailed] = useState(false);
  const read = useCallback(() => readStatus().then(
    (answer) => {
      setStatus(answer);
      setHasFailed(false);
    },
    () => setHasFailed(true),
  ), []);
  useEffect(() => { void read(); }, [read]);
  useInterval(() => void read(), hasFailed ? TRY_AGAIN_MS : null);

  if (!status) return hasFailed ? <Alert severity="error">{t('encryption.unlock.error')}</Alert> : null;
  const { initialized, protection, locked, systemKey } = status;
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
      <Typography sx={{ fontWeight: 570, mb: 1 }}>{names[protection]}</Typography>
      <SystemKeySettings protection={protection} locked={locked} status={systemKey} />
      {protection === 'operator-file' && <Typography color="textSecondary">{t('settings.encryption.operatorHelp')}</Typography>}
      {protection === 'legacy-default' && <Alert severity="warning">{t('settings.encryption.migrationRequired')}</Alert>}
      {protection === 'uninitialized' && (
        <>
          <Typography color="textSecondary">{t('settings.encryption.newHelp')}</Typography>
          <SetPasswordForm />
        </>
      )}
      {protection === 'passphrase' && (
        <>
          <Typography color="textSecondary">{t('settings.encryption.lostPassword')}</Typography>
          <Fold title={t('settings.encryption.changeTitle')} defaultOpen={open}><ChangePasswordForm /></Fold>
        </>
      )}
      {initialized && (
        <Fold title={t('settings.migration.title')} defaultOpen={open || protection === 'legacy-default'}>
          {protection === 'os-store' && <Typography color="textSecondary" sx={{ mb: 1 }}>{t('settings.systemKey.passwordInstead')}</Typography>}
          <CredentialMigrationSettings />
        </Fold>
      )}
    </>
  );
}
