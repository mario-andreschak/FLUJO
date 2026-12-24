"use client";

import React from 'react';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { Alert, IconButton, Typography } from '@mui/material';
import { Fold, QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { PersonasApiError, personasService } from '@/frontend/services/personas';
import { useAgentPage, type Problem } from './AgentContext';
import { isTurnedOff } from './agentStatus';

/** What a failed button did not do, what to do now, and the words of the server for whoever wants them. */
export default function ProblemNote({ problem: { cause, action, undo }, onClose }: { problem: Problem; onClose: () => void }) {
  const { t } = useI18n();
  const { id, detail, act } = useAgentPage();
  const code = cause instanceof PersonasApiError ? cause.code : undefined;
  const full = code === 'core_memory_capacity';
  const off = code === 'PERSONA_RUNTIME_UNAVAILABLE' && isTurnedOff(detail);
  const turnOnAndTry = async () => {
    await personasService.update(id, { lifecycleState: 'idle' });
    return action();
  };
  return (
    <Alert
      severity={off ? 'warning' : 'error'}
      action={(
        <>
          {full ? null : (
            <QuietButton onClick={() => void act(off ? turnOnAndTry : action, undo)}>
              {t(off ? 'agentPage.turnOnAndTry' : 'ui.tryAgain')}
            </QuietButton>
          )}
          <IconButton aria-label={t('ui.close')} onClick={onClose}><CloseRounded fontSize="small" /></IconButton>
        </>
      )}
    >
      {full
        ? t('agentPage.memory.importantFull', { max: String((cause as PersonasApiError).details?.maxCoreItems ?? '') })
        : t(off ? 'agentPage.isOff' : 'agentPage.failed')}
      {cause instanceof Error && !full && !off ? (
        <Fold title={t('ui.details')}>
          <Typography variant="body2" sx={{ overflowWrap: 'anywhere' }}>{cause.message}</Typography>
        </Fold>
      ) : null}
    </Alert>
  );
}
