'use client';

import React, { useState } from 'react';
import { Box, Chip } from '@mui/material';
import DevicesRounded from '@mui/icons-material/DevicesRounded';
import type { MachineChangeKind } from '@/shared/types/fleet';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { changeLine } from './changeWords';
import MachineChangeDialog from './MachineChangeDialog';
import { useMachineChanges } from './machineChanges';

/** "Changed by Studio PC, 10:42" on an item another machine's work changed; opens the difference and Undo (#1926). */
export default function MachineChangeMark({ kind, itemId }: { kind: MachineChangeKind; itemId: string }) {
  const change = useMachineChanges().find(entry => entry.kind === kind && entry.itemId === itemId);
  const { t, formatDate } = useI18n();
  const [open, setOpen] = useState(false);
  if (!change) return null;
  const line = changeLine(change, t, formatDate);
  return (
    <Box onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} sx={{ minWidth: 0 }}>
      <Chip
        size="small"
        color="info"
        variant="outlined"
        icon={<DevicesRounded />}
        label={line}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        sx={{ maxWidth: '100%', height: 'auto', minHeight: 24, fontSize: '0.72rem', '& .MuiChip-label': { whiteSpace: 'normal', py: 0.25 } }}
      />
      {open && <MachineChangeDialog change={change} onClose={() => setOpen(false)} />}
    </Box>
  );
}
