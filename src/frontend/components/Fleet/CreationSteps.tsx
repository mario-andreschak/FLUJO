'use client';

import React, { useState } from 'react';
import { Box, Button, CircularProgress, Collapse, List, ListItem, ListItemIcon, ListItemText, Typography } from '@mui/material';
import CheckCircleRounded from '@mui/icons-material/CheckCircleRounded';
import ErrorOutlineRounded from '@mui/icons-material/ErrorOutlineRounded';
import RadioButtonUncheckedRounded from '@mui/icons-material/RadioButtonUncheckedRounded';
import { FLEET_CREATION_STEPS } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { STEP_HELP, STEP_LABELS, stepStatuses, type CreationProgress, type StepStatus } from './cloudSteps';

export { STEP_HELP, STEP_LABELS };

function StepIcon({ status }: { status: StepStatus }) {
  if (status === 'running') return <CircularProgress size={16} thickness={5} />;
  if (status === 'done') return <CheckCircleRounded color="success" fontSize="small" />;
  if (status === 'failed') return <ErrorOutlineRounded color="error" fontSize="small" />;
  return <RadioButtonUncheckedRounded fontSize="small" sx={{ color: 'text.disabled' }} />;
}

/** The steps of making a cloud machine as a checklist: done, the one it is on (with what happens there), still to come. */
export default function CreationSteps({ progress, withCopy }: { progress: CreationProgress; withCopy: boolean }) {
  const { t } = useI18n();
  const [details, setDetails] = useState(false);
  const statuses = stepStatuses(progress);
  const steps = FLEET_CREATION_STEPS.filter((step) => withCopy || step !== 'copy');
  return (
    <Box>
      <List dense aria-label={t('fleet.cloud.steps')} aria-live="polite" sx={{ py: 0 }}>
        {steps.map((step) => {
          const status = statuses[step];
          const current = status === 'running' || status === 'failed';
          return (
            <ListItem key={step} disableGutters sx={{ alignItems: 'flex-start' }}>
              <ListItemIcon sx={{ minWidth: 32, mt: 0.4 }}><StepIcon status={status} /></ListItemIcon>
              <ListItemText
                primary={t(STEP_LABELS[step])}
                secondary={current && status === 'running' ? t(STEP_HELP[step]) : undefined}
                slotProps={{
                  primary: { sx: { fontWeight: current ? 750 : 500, color: status === 'failed' ? 'error.main' : status === 'waiting' ? 'text.secondary' : 'text.primary' } },
                }}
              />
            </ListItem>
          );
        })}
      </List>
      {progress.text && (
        <Box sx={{ pb: 0.5 }}>
          <Button size="small" onClick={() => setDetails((open) => !open)} aria-expanded={details} sx={{ px: 0.5, minWidth: 0, textTransform: 'none' }}>
            {details ? t('fleet.problem.hideDetails') : t('fleet.problem.showDetails')}
          </Button>
          <Collapse in={details} unmountOnExit>
            <Typography variant="caption" component="p" color="text.secondary" sx={{ fontFamily: 'var(--font-geist-mono, monospace)', overflowWrap: 'anywhere', m: 0 }}>
              {progress.text}
            </Typography>
          </Collapse>
        </Box>
      )}
    </Box>
  );
}
