'use client';

import React, { useState } from 'react';
import { Box, ButtonBase, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { changedItem } from '@/frontend/components/Fleet/settingNames';
import { changeLine } from './changeWords';
import MachineChangeSheet from './MachineChangeSheet';
import { useMachineChanges } from './machineChanges';

/** Everything other machines' work changed here and the person has not settled, also deleted items and project folders. */
export default function MachineChangesList({ onNotice }: { onNotice: (text: string) => void }) {
  const { t, formatDate } = useI18n();
  const changes = useMachineChanges();
  const [openId, setOpenId] = useState<string | null>(null);
  const open = changes.find(change => change.id === openId);
  if (changes.length === 0) return null;
  return (
    <Box component="section" aria-labelledby="machine-changes-title">
      <Typography id="machine-changes-title" variant="subtitle2" component="h2" sx={{ fontWeight: 780, mb: 0.5 }}>
        {t('machineChange.listTitle', { count: changes.length })}
      </Typography>
      <Box component="ul" sx={{ m: 0, p: 0, listStyle: 'none' }}>
        {changes.map(change => (
          <li key={change.id}>
            <ButtonBase
              aria-haspopup="dialog"
              onClick={() => setOpenId(change.id)}
              sx={{ width: '100%', display: 'block', textAlign: 'left', px: 1, py: 0.75, mx: -1, borderRadius: 1.5, '&:hover, &.Mui-focusVisible': { bgcolor: 'action.hover' } }}
            >
              <Typography variant="body2" sx={{ fontWeight: 650, overflowWrap: 'anywhere' }}>{changedItem(change, t)}</Typography>
              <Typography variant="caption" color="text.secondary">{changeLine(change, t, formatDate)}</Typography>
            </ButtonBase>
          </li>
        ))}
      </Box>
      {open && <MachineChangeSheet key={open.id} change={open} onClose={() => setOpenId(null)} onNotice={onNotice} />}
    </Box>
  );
}
