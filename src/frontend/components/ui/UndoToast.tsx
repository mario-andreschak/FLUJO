"use client";

import React, { useEffect, useRef, useState } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';

const UNDO_TIME_MS = 10_000;

export interface UndoToastItem {
  id: string;
  message: React.ReactNode;
  onUndo: (id: string) => void;
}

export interface UndoToastProps {
  items: UndoToastItem[];
  onDismiss: (id: string) => void;
}

function Toast({
  item,
  onDismiss,
}: {
  item: UndoToastItem;
  onDismiss: (id: string) => void;
}) {
  const { t } = useI18n();
  const [paused, setPaused] = useState(false);
  const [remaining, setRemaining] = useState(UNDO_TIME_MS);
  const startedAt = useRef<number | null>(null);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    startedAt.current = Date.now();
  }, [item.id]);

  useTimeout(
    () => onDismiss(item.id),
    paused ? null : remaining,
    `${item.id}:${remaining}:${paused}`,
  );

  const pause = () => {
    if (paused) return;
    const elapsed = startedAt.current === null ? 0 : Date.now() - startedAt.current;
    setRemaining((value) => Math.max(0, value - elapsed));
    setPaused(true);
  };

  const resume = () => {
    startedAt.current = Date.now();
    setPaused(false);
  };

  const onBlur = (event: React.FocusEvent) => {
    if (root.current?.contains(event.relatedTarget as Node | null)) return;
    resume();
  };

  return (
    <Box
      ref={root}
      data-undo-toast
      role="status"
      onMouseEnter={pause}
      onMouseLeave={resume}
      onFocus={pause}
      onBlur={onBlur}
      sx={{
        minWidth: 280,
        maxWidth: 'min(420px, calc(100vw - 32px))',
        p: 1.5,
        border: 1,
        borderColor: 'divider',
        borderRadius: 1.25,
        color: 'text.primary',
        backgroundColor: 'background.paper',
        boxShadow: 2,
      }}
    >
      <Stack direction="row" spacing={2} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
        <Typography>{item.message}</Typography>
        <Button variant="text" onClick={() => item.onUndo(item.id)}>
          {t('ui.undo')}
        </Button>
      </Stack>
    </Box>
  );
}

export default function UndoToast({ items, onDismiss }: UndoToastProps) {
  return (
    <Stack
      aria-live="polite"
      spacing={1}
      sx={{
        position: 'fixed',
        zIndex: 'snackbar',
        right: 16,
        bottom: 16,
        alignItems: 'flex-end',
      }}
    >
      {items.map((item) => (
        <Toast key={item.id} item={item} onDismiss={onDismiss} />
      ))}
    </Stack>
  );
}
