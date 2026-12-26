'use client';

import type { ReactNode } from 'react';
import { Box, LinearProgress, Typography } from '@mui/material';
import { StatusLabel } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import type { Shown } from './machineWords';
import type { Progress } from './teamWords';

/** As wide in every row, so a new state never moves the rows: beside the name, or on a line of its own where that is too narrow. */
const BESIDE_OR_BELOW = 'max(200px, (420px - 100%) * 999)';

export function StateWords({ shown }: { shown: Shown }) {
  return shown.state
    ? <StatusLabel state={shown.state} label={shown.text} />
    : <Typography component="span" variant="body2" color="textSecondary">{shown.text}</Typography>;
}

export function ProgressBar({ done, total }: Progress) {
  const { t } = useI18n();
  return (
    <LinearProgress
      variant="determinate"
      value={(100 * done) / total}
      aria-label={t('machines.team.progress')}
      aria-valuetext={t('machines.team.tasksDone', { done, total })}
      sx={{ display: 'inline-block', width: 120, height: 4, borderRadius: 1, bgcolor: 'action.hover' }}
    />
  );
}

export default function RowState({ children }: { children: ReactNode }) {
  return <Box sx={{ flex: `0 0 ${BESIDE_OR_BELOW}`, maxWidth: '100%', minWidth: 0 }}>{children}</Box>;
}
