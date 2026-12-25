'use client';

import { Box, CircularProgress, Stack, Typography } from '@mui/material';
import CheckRounded from '@mui/icons-material/CheckRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { Fold } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { FLEET_CREATION_STEPS } from '@/shared/types/fleet';
import { STEP_HELP, STEP_LABELS, stepStatuses, type CreationProgress, type StepStatus } from '../cloudSteps';

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'running') return <CircularProgress size={14} thickness={5} />;
  if (status === 'done') return <CheckRounded color="success" fontSize="small" />;
  if (status === 'failed') return <CloseRounded color="error" fontSize="small" />;
  return <Box sx={{ width: 6, height: 6, borderRadius: '50%', bgcolor: 'text.disabled' }} />;
}

/** The steps of making a rented machine: done, the one it is on, still to come. */
export default function CreationSteps({ progress, withCopy }: { progress: CreationProgress; withCopy: boolean }) {
  const { t } = useI18n();
  const statuses = stepStatuses(progress);
  return (
    <div>
      <Stack component="ol" aria-label={t('fleet.cloud.steps')} aria-live="polite" spacing={1} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {FLEET_CREATION_STEPS.filter((step) => withCopy || step !== 'copy').map((step) => {
          const status = statuses[step];
          return (
            <Box component="li" key={step} data-step={step} data-status={status} sx={{ display: 'flex', gap: 1.25 }}>
              <Box sx={{ width: 20, height: 22, flex: '0 0 auto', display: 'grid', placeItems: 'center' }}><StepIcon status={status} /></Box>
              <div>
                <Typography color={status === 'waiting' ? 'textSecondary' : status === 'failed' ? 'error' : undefined}>{t(STEP_LABELS[step])}</Typography>
                {status === 'running' && <Typography variant="body2" color="textSecondary">{t(STEP_HELP[step])}</Typography>}
              </div>
            </Box>
          );
        })}
      </Stack>
      {progress.text && <Fold title={t('ui.details')}><Typography variant="body2" color="textSecondary" sx={{ overflowWrap: 'anywhere' }}>{progress.text}</Typography></Fold>}
    </div>
  );
}
