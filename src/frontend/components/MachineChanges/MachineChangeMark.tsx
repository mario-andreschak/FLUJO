'use client';

import { useState } from 'react';
import { Box, Typography } from '@mui/material';
import DevicesRounded from '@mui/icons-material/DevicesRounded';
import type { MachineChangeKind } from '@/shared/types/fleet';
import { QuietButton } from '@/frontend/components/ui';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { changeLine } from './changeWords';
import MachineChangeSheet from './MachineChangeSheet';
import { useMachineChangesState } from './machineChanges';

/** "Changed by Studio PC, 10:42" on an item another machine's work changed; opens the difference and Undo (#1926). */
export default function MachineChangeMark({ kind, itemId }: { kind: MachineChangeKind; itemId: string }) {
  const { changes, stale } = useMachineChangesState();
  const change = changes.find(entry => entry.kind === kind && entry.itemId === itemId);
  const { t, formatNearTime } = useI18n();
  const [open, setOpen] = useState(false);
  if (!change) return null;
  const line = changeLine(change, t, formatNearTime);
  return (
    <Box onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()} sx={{ minWidth: 0 }}>
      <QuietButton size="small" startIcon={<DevicesRounded />} aria-haspopup="dialog" onClick={() => setOpen(true)} sx={{ ml: -1, textAlign: 'left' }}>
        {line}
      </QuietButton>
      {stale && <Typography variant="caption" color="warning.main" sx={{ display: 'block' }}>{t('machineChange.stale')}</Typography>}
      {open && <MachineChangeSheet change={change} onClose={() => setOpen(false)} />}
    </Box>
  );
}
