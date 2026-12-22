'use client';

import React from 'react';
import { Alert, AlertTitle, Typography } from '@mui/material';
import type { FleetSecretsView } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import FleetProblemAlert from './FleetProblemAlert';

export interface FleetSecretsNoticeProps {
  secrets?: FleetSecretsView;
  onRetry: () => void;
}

/**
 * Says how Fleet's own keys are protected when that is weaker than a key store (because this computer has none, or
 * because its key store did not answer), or when the protection they need does not answer just now. Fleet keeps
 * working with basic protection, so that note never blocks the page.
 */
export default function FleetSecretsNotice({ secrets, onRetry }: FleetSecretsNoticeProps) {
  const { t } = useI18n();
  if (secrets?.problem) {
    return <FleetProblemAlert dense severity="warning" problem={secrets.problem} heading={t('fleet.secrets.problemTitle')} onRetry={onRetry} />;
  }
  if (secrets?.protection !== 'basic') return null;
  return (
    <Alert
      severity="info"
      variant="outlined"
      data-testid="fleet-secrets-basic"
      sx={{ borderRadius: 2.5, py: 0.25, bgcolor: 'background.paper', '& .MuiAlert-message': { minWidth: 0, flex: 1 } }}
    >
      <AlertTitle sx={{ fontWeight: 700, mb: 0.4, fontSize: '0.85rem' }}>{t('fleet.secrets.basicTitle')}</AlertTitle>
      <Typography variant="body2" sx={{ fontSize: '0.8rem' }}>
        {t(secrets.keyStore === 'not-answering' ? 'fleet.secrets.basicTextNotAnswering' : 'fleet.secrets.basicText')}
      </Typography>
    </Alert>
  );
}
