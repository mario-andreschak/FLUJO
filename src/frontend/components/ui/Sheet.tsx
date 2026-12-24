"use client";

import React, { useId } from 'react';
import CloseRounded from '@mui/icons-material/CloseRounded';
import {
  Box,
  Drawer,
  IconButton,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { offerToastPlace } from './toastPlace';

export interface SheetProps {
  open: boolean;
  title: React.ReactNode;
  onClose: () => void;
  children: React.ReactNode;
}

export default function Sheet({ open, title, onClose, children }: SheetProps) {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  const { t } = useI18n();
  const titleId = useId();

  return (
    <Drawer
      open={open}
      onClose={onClose}
      anchor="right"
      slotProps={{
        paper: {
          role: 'dialog',
          'aria-modal': true,
          'aria-labelledby': titleId,
        },
      }}
      sx={{
        '& .MuiDrawer-paper': {
          width: phone ? '100%' : 'min(480px, 100%)',
          height: '100%',
        },
      }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', p: 2, borderBottom: 1, borderColor: 'divider' }}>
        <Typography id={titleId} component="h2" variant="h2" sx={{ minWidth: 0, overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        <IconButton aria-label={t('ui.close')} onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </Stack>
      <Box sx={{ minHeight: 0, flex: 1, overflow: 'auto', p: 2 }}>
        {children}
      </Box>
      {open ? <div ref={offerToastPlace} /> : null}
    </Drawer>
  );
}
