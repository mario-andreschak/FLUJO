"use client";

import React from 'react';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import CredentialTransferSettings from './CredentialTransferSettings';
import PersonaRecoverySettings from './PersonaRecoverySettings';

/** What a backup leaves out: keys, and agents with their memory. */
export default function TransferSettings({ open }: { open: boolean }) {
  const { t } = useI18n();
  return (
    <>
      <Fold title={t('settings.credentialTransfer.title')} defaultOpen={open}><CredentialTransferSettings /></Fold>
      <Fold title={t('settings.personaRecovery.title')} defaultOpen={open}><PersonaRecoverySettings /></Fold>
    </>
  );
}
