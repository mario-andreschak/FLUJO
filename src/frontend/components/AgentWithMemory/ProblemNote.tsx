"use client";

import React from 'react';
import { Alert, Typography } from '@mui/material';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PersonasApiError } from '@/frontend/services/personas';
import type { Problem } from './AgentContext';

/** What a failed button did not do, what to do now, and the words of the server for whoever wants them. */
export default function ProblemNote({ problem: { cause }, retry, onClose }: {
  problem: Problem;
  retry: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const full = cause instanceof PersonasApiError && cause.code === 'core_memory_capacity';
  return (
    <Alert
      severity="error"
      onClose={full ? onClose : undefined}
      action={full ? undefined : <QuietButton onClick={retry}>{t('ui.tryAgain')}</QuietButton>}
    >
      {full
        ? t('agentPage.memory.importantFull', { max: String(cause.details?.maxCoreItems ?? '') })
        : t('agentPage.failed')}
      {cause instanceof Error && !full ? (
        <Fold title={t('ui.details')}>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{cause.message}</Typography>
        </Fold>
      ) : null}
    </Alert>
  );
}
