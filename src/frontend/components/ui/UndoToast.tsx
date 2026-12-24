"use client";

import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { Box, IconButton, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import QuietButton from './QuietButton';
import { useToastPlace } from './toastPlace';

const UNDO_TIME_MS = 10_000;

export interface UndoToastItem {
  id: string;
  message: React.ReactNode;
  onUndo: (id: string) => void;
}

/** Render it all the time, also with no items: a screen reader only announces what is added to a region it knows. */
export interface UndoToastProps {
  items: UndoToastItem[];
  onDismiss: (id: string) => void;
}

function Toast({ item, onDismiss }: { item: UndoToastItem; onDismiss: (id: string) => void }) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [remaining, setRemaining] = useState(UNDO_TIME_MS);
  const running = !hovered && !focused;

  useEffect(() => {
    if (!running) return undefined;
    const startedAt = Date.now();
    return () => setRemaining((value) => Math.max(0, value - (Date.now() - startedAt)));
  }, [running]);

  useTimeout(() => onDismiss(item.id), running ? remaining : null);

  return (
    <Stack
      direction="row"
      spacing={1}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => setFocused(event.currentTarget.contains(event.relatedTarget))}
      sx={{
        alignItems: 'center',
        py: 0.75,
        pl: 2,
        pr: 0.75,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1.25,
        bgcolor: 'background.paper',
        boxShadow: 'var(--overlay-shadow)',
      }}
    >
      <Typography component="div" sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>{item.message}</Typography>
      <QuietButton onClick={() => item.onUndo(item.id)} sx={{ flexShrink: 0 }}>{t('ui.undo')}</QuietButton>
      <IconButton aria-label={t('ui.close')} onClick={() => onDismiss(item.id)}>
        <CloseRounded fontSize="small" />
      </IconButton>
    </Stack>
  );
}

const ON_THE_PAGE = {
  position: 'fixed',
  zIndex: 'snackbar',
  right: 16,
  bottom: 16,
  display: 'grid',
  gap: 1,
  width: 'min(420px, calc(100vw - 32px))',
  pointerEvents: 'none',
  '& > *': { pointerEvents: 'auto' },
};

/** Below the content, so it never lies over "Save". */
const IN_A_SHEET = { display: 'grid', gap: 1, p: 1, '&:empty': { p: 0 } };

export default function UndoToast({ items, onDismiss }: UndoToastProps) {
  const place = useToastPlace();
  return place && createPortal(
    <Box
      aria-live="polite"
      sx={place === document.body ? ON_THE_PAGE : IN_A_SHEET}
    >
      {items.map((item) => <Toast key={item.id} item={item} onDismiss={onDismiss} />)}
    </Box>,
    place,
  );
}
