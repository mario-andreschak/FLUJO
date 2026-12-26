"use client";

import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { Box, IconButton, Stack, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useLatest } from '@/frontend/hooks/useLatest';
import { useKeyNames } from '@/frontend/hooks/useKeyNames';
import { goesOnWorking, isUndoKey } from '@/frontend/utils/keyboard';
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
  /** For what is only done once Undo is gone: it goes after its time also while nobody does anything. */
  endsByItself?: boolean;
}

function Toast({ item, onUndo, onDismiss, endsByItself }: {
  item: UndoToastItem;
  onUndo: () => void;
  onDismiss: (id: string) => void;
  endsByItself: boolean;
}) {
  const { t } = useI18n();
  const { nameOf } = useKeyNames();
  const toast = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<Element>(null);
  const [wentOn, setWentOn] = useState(endsByItself);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [remaining, setRemaining] = useState(UNDO_TIME_MS);
  const running = !hovered && !focused;

  useEffect(() => {
    if (wentOn) return undefined;
    const notice = (event: Event) => {
      if (!toast.current?.contains(event.target as Node) && goesOnWorking(event)) setWentOn(true);
    };
    document.addEventListener('pointerdown', notice, true);
    document.addEventListener('keydown', notice, true);
    return () => {
      document.removeEventListener('pointerdown', notice, true);
      document.removeEventListener('keydown', notice, true);
    };
  }, [wentOn]);

  useEffect(() => {
    if (!running) return undefined;
    const startedAt = Date.now();
    return () => setRemaining((value) => Math.max(0, value - (Date.now() - startedAt)));
  }, [running, wentOn]);

  useTimeout(() => onDismiss(item.id), running && wentOn ? remaining : null);

  const goBackAnd = (act: () => void) => {
    if (cameFrom.current instanceof HTMLElement) cameFrom.current.focus();
    act();
  };

  return (
    <Stack
      ref={toast}
      direction="row"
      spacing={1}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) cameFrom.current = event.relatedTarget;
        setFocused(true);
      }}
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
      <QuietButton onClick={() => goBackAnd(onUndo)} sx={{ flexShrink: 0 }}>{t('ui.undo')}</QuietButton>
      <Typography component="kbd" variant="body2" color="textSecondary" sx={{ flexShrink: 0, fontFamily: 'inherit', '@media (pointer: coarse)': { display: 'none' } }}>
        {nameOf('Ctrl+Z')}
      </Typography>
      <IconButton aria-label={t('ui.close')} onClick={() => goBackAnd(() => onDismiss(item.id))}>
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
const IN_A_SHEET = { display: 'grid', gap: 1, p: 1, '&:not(:has(button))': { p: 0 } };

/** Its key undoes the newest one, wherever the focus is. */
export default function UndoToast({ items, onDismiss, endsByItself = false }: UndoToastProps) {
  const place = useToastPlace();
  const { t } = useI18n();
  const [undone, setUndone] = useState<string>();
  const undo = useLatest((item: UndoToastItem | undefined) => {
    if (!item) return;
    setUndone(item.id);
    item.onUndo(item.id);
  });
  const newest = useLatest(items.at(-1));
  const isOffered = items.length > 0;
  useEffect(() => {
    if (!isOffered) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !newest.current || !isUndoKey(event)) return;
      event.preventDefault();
      undo.current(newest.current);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isOffered, newest, undo]);
  return place && createPortal(
    <Box
      aria-live="polite"
      sx={place === document.body ? ON_THE_PAGE : IN_A_SHEET}
    >
      {undone && <Box component="span" key={undone} sx={visuallyHidden}>{t('ui.undone')}</Box>}
      {items.map((item) => <Toast key={item.id} item={item} onUndo={() => undo.current(item)} onDismiss={onDismiss} endsByItself={endsByItself} />)}
    </Box>,
    place,
  );
}
