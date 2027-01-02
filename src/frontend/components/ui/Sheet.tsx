"use client";

import React, { useId } from 'react';
import CloseRounded from '@mui/icons-material/CloseRounded';
import {
  Box,
  Dialog,
  Drawer,
  IconButton,
  Stack,
  Typography,
  useMediaQuery,
  useTheme,
} from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import NewEachTime from './NewEachTime';
import { offerToastPlace } from './toastPlace';

export interface SheetProps {
  open: boolean;
  title: React.ReactNode;
  /** `left`: the column of the app. It brings its own head with a way to close it. Everything else is a window in the middle, and the whole screen on a phone. */
  side?: 'left';
  /** Beside the title, for the whole sheet. */
  action?: React.ReactNode;
  /** The content brings its own room to the edges, like a page in a frame. It gets the whole height there is. */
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

export default function Sheet({ open, title, side, action, isFilled = false, width = 'sm', onClose, children }: SheetProps) {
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
        <NewEachTime open={open}>{children}</NewEachTime>
        {toastPlace}
      </Drawer>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullScreen={phone}
      fullWidth
      maxWidth={width}
      aria-labelledby={titleId}
      slotProps={{ paper: { sx: isFilled && !phone ? { height: '100%' } : undefined } }}
    >
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, px: 2, py: 1.5, borderBottom: 1, borderColor: 'divider' }}>
        <Typography id={titleId} component="h2" variant="h2" sx={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
          {title}
        </Typography>
        {action}
        <IconButton aria-label={t('ui.close')} onClick={onClose}>
          <CloseRounded />
        </IconButton>
      </Stack>
      <Box sx={{ minHeight: 0, flex: 1, overflow: 'auto', p: isFilled ? 0 : 2 }}>
        <NewEachTime open={open}>{children}</NewEachTime>
      </Box>
      {toastPlace}
    </Dialog>
  );
}
