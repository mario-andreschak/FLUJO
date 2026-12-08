"use client";

import React from 'react';
import { AutoAwesomeRounded } from '@mui/icons-material';
import { Button, IconButton, Tooltip, useMediaQuery } from '@mui/material';
import { useTheme } from '@mui/material/styles';
import { useAskFlujo } from '@/frontend/contexts/AskFlujoContext';
import { useStorage } from '@/frontend/contexts/StorageContext';
import { useI18n } from '@/frontend/contexts/I18nContext';

export default function AskFlujoButton() {
  const { t } = useI18n();
  const { open, toggleDock } = useAskFlujo();
  const { settings } = useStorage();
  const theme = useTheme();
  const compact = useMediaQuery(theme.breakpoints.down('sm'));

  // Ask FLUJO runs on Quick Chat, so this button would lead nowhere once that is off.
  if (settings?.modelAccess?.quickChat === false) return null;

  if (compact) {
    return (
      <Tooltip title={t('askFlujo.name')}>
        <IconButton
          color={open ? 'primary' : 'inherit'}
          onClick={toggleDock}
          aria-label={t('askFlujo.name')}
          aria-expanded={open}
          sx={{ border: 1, borderColor: open ? 'primary.main' : 'divider' }}
        >
          <AutoAwesomeRounded fontSize="small" />
        </IconButton>
      </Tooltip>
    );
  }

  return (
    <Button
      size="small"
      variant={open ? 'contained' : 'outlined'}
      startIcon={<AutoAwesomeRounded fontSize="small" />}
      onClick={toggleDock}
      aria-expanded={open}
      sx={{ height: 36, whiteSpace: 'nowrap', borderRadius: 2.5 }}
    >
      {t('askFlujo.name')}
    </Button>
  );
}

