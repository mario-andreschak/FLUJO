"use client";

import React from 'react';
import { Alert, Typography } from '@mui/material';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { useAgentPage } from './AgentContext';

export default function StuckNote() {
  const { t } = useI18n();
  const { detail, act } = useAgentPage();
  const { projection, detectedStuckIndicators, reconciliation } = detail.runtime;
  if (!projection.stuck) return null;
  const canRepair = detectedStuckIndicators.length > 0 || reconciliation.remainingStuck
    || projection.leaseStatus === 'expired' || projection.leaseStatus === 'active';
  const answer = (value: boolean) => t(value ? 'common.yes' : 'common.no');
  return (
    <Alert
      severity="warning"
      action={canRepair ? (
        <QuietButton changes onClick={() => void act(() => personasService.recoverRuntime(detail.persona.id))}>{t('agentPage.stuck.repair')}</QuietButton>
      ) : undefined}
    >
      <Typography>{t('agentPage.stuck.text')}</Typography>
      <Fold title={t('ui.details')}>
        {detectedStuckIndicators.map((indicator) => <Typography key={indicator} variant="body2">{indicator}</Typography>)}
        <Typography variant="body2">
          {t('personas.now.runtimeState', {
            status: t(`personas.now.leaseStatus.${projection.leaseStatus}`),
            queued: projection.mailbox.queued,
            ready: projection.mailbox.ready,
          })}
        </Typography>
        <Typography variant="body2">
          {t('personas.now.reconciliation', {
            attempted: answer(reconciliation.attempted),
            changed: answer(reconciliation.changed),
            remaining: answer(reconciliation.remainingStuck),
          })}
        </Typography>
      </Fold>
    </Alert>
  );
}
