'use client';

import React, { useId } from 'react';
import { Box, Button, CircularProgress, Tooltip, type ButtonProps } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import type { FleetControlState } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { controlWhy } from './fleetText';

export interface ControlButtonProps extends Omit<ButtonProps, 'disabled'> {
  control: FleetControlState | undefined;
  busy?: boolean;
  label: string;
}

/**
 * A machine control as the server describes it: enabled when available, otherwise disabled with the reason as a
 * tooltip for the mouse and as the button's description for screen readers.
 */
export default function ControlButton({ control, busy = false, label, startIcon, sx, ...props }: ControlButtonProps) {
  const { t } = useI18n();
  const whyId = useId();
  const available = control?.available ?? false;
  const why = controlWhy(control, t);
  const button = (
    <Button
      {...props}
      disabled={!available || busy}
      aria-describedby={why ? whyId : undefined}
      startIcon={busy ? <CircularProgress size={14} color="inherit" /> : startIcon}
      sx={{ textTransform: 'none', fontWeight: 650, whiteSpace: 'nowrap', ...sx }}
    >
      {label}
    </Button>
  );
  if (!why) return button;
  return (
    <Tooltip title={why} arrow>
      <Box component="span" sx={{ display: 'inline-flex', '& > .MuiButton-root': { flex: 1 } }}>
        {button}
        <Box component="span" id={whyId} sx={visuallyHidden}>
          {why}
        </Box>
      </Box>
    </Tooltip>
  );
}
