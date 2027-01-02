"use client";

import React from 'react';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { Alert, IconButton } from '@mui/material';
import { QuietButton, Reason } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { personasService } from '@/frontend/services/personas';
import { useThisAgent, type Problem } from './AgentContext';
import { reasonOf, RequestError } from '@/frontend/utils/request';
import { isTurnedOff } from '@/shared/utils/agentWork';

/** What a failed button did not do, what to do now, and the words of the server for whoever wants them. */
export default function ProblemNote({ problem: { cause, action, undo }, onClose }: { problem: Problem; onClose: () => void }) {
  const { t } = useI18n();
  const { id, persona, act } = useThisAgent();
  const code = cause instanceof RequestError ? cause.code : undefined;
  const off = code === 'PERSONA_RUNTIME_UNAVAILABLE' && isTurnedOff(persona);
  const turnOnAndTry = async () => {
    await personasService.update(id, { lifecycleState: 'idle' });
    return action();
  };
  return (
    <Alert
      severity={off ? 'warning' : 'error'}
      action={(
        <>
          <QuietButton changes onClick={() => void act(off ? turnOnAndTry : action, undo)}>
            {t(off ? 'agentPage.turnOnAndTry' : 'ui.tryAgain')}
          </QuietButton>
          <IconButton aria-label={t('ui.close')} onClick={onClose}><CloseRounded fontSize="small" /></IconButton>
        </>
      )}
    >
      {off ? t('agentPage.isOff') : <Reason says={t('agentPage.failed')}>{reasonOf(cause)}</Reason>}
    </Alert>
  );
}
