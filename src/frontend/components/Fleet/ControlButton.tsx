'use client';

import React, { useId } from 'react';
import { Box, Button, CircularProgress, Tooltip, type ButtonProps } from '@mui/material';
import type { FleetControlState } from '@/shared/types/fleet';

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
  const whyId = useId();
  const available = control?.available ?? false;
  const why = available ? undefined : control?.why;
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
        <Box component="span" id={whyId} sx={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>
          {why}
        </Box>
      </Box>
    </Tooltip>
  );
}
