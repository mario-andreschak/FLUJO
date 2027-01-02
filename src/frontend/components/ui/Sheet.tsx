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
import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { offerToastPlace } from './toastPlace';

export interface SheetProps {
  open: boolean;
  title: React.ReactNode;
  /** `left`: the column of the app. It brings its own head with a way to close it. */
  side?: 'left' | 'right';
  /** Beside the title, for the whole sheet. */
  action?: React.ReactNode;
  /** The content brings its own room to the edges, like a page in a frame. */
  isFilled?: boolean;
  /** `md`: room for two columns. `lg`: and for a third one beside them. */
  width?: 'sm' | 'md' | 'lg';
  onClose: () => void;
  children: React.ReactNode;
}

export function SheetFooter({ children }: { children: React.ReactNode }) {
  return (
    <Stack
      data-sheet-footer
      direction="row"
      useFlexGap
      spacing={1}
      sx={{
        position: 'sticky',
        bottom: -16,
        zIndex: 1,
        '&&': { mx: -2, mb: -2, mt: 2 },
        px: 2,
        py: 1.5,
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        alignItems: 'center',
        alignSelf: 'stretch',
        bgcolor: 'background.paper',
        borderTop: 1,
        borderColor: 'divider',
      }}
    >
      {children}
    </Stack>
  );
}

const WIDTHS = { sm: 480, md: 900, lg: 1200 };

export default function Sheet({ open, title, side = 'right', action, isFilled, width = 'sm', onClose, children }: SheetProps) {
  const theme = useTheme();
  const phone = useMediaQuery(theme.breakpoints.down('sm'));
  const { t } = useI18n();
  const titleId = useId();
  const toastPlace = open && <div ref={offerToastPlace} />;

  if (side === 'left') {
    return (
      <Drawer
        open={open}
        onClose={onClose}
        anchor="left"
        slotProps={{ paper: { role: 'dialog', 'aria-modal': true, 'aria-labelledby': titleId } }}
        sx={{ '& .MuiDrawer-paper': { width: 'min(340px, calc(100% - 44px))' } }}
      >
        <Box component="h2" id={titleId} sx={visuallyHidden}>{title}</Box>
        {children}
        {toastPlace}
      </Drawer>
    );
  }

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
          width: phone ? '100%' : `min(${WIDTHS[width]}px, 100%)`,
          height: '100%',
        },
      }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', p: 2, borderBottom: 1, borderColor: 'divider' }}>
        <Typography id={titleId} component="h2" variant="h2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        {action}
        <IconButton aria-label={t('ui.close')} onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </Stack>
      <Box sx={{ minHeight: 0, flex: 1, overflow: 'auto', p: isFilled ? 0 : 2 }}>
        {children}
      </Box>
      {toastPlace}
    </Drawer>
  );
}
