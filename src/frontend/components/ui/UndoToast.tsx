"use client";

import React, { useEffect, useEffectEvent, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import CloseRounded from '@mui/icons-material/CloseRounded';
import { Box, IconButton, Stack, Typography } from '@mui/material';
import { visuallyHidden } from '@mui/utils';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useTimeout } from '@/frontend/hooks/timing';
import { useKeyNames } from '@/frontend/hooks/useKeyNames';
import { goesOnWorking, isUndoKey } from '@/frontend/utils/keyboard';
import CutText from './CutText';
import QuietButton from './QuietButton';
import { useToastPlace } from './toastPlace';
import { newestOffer, useOffers, useUndoPile, type UndoOffer, type UndoToastProps } from './undoPile';

const UNDO_TIME_MS = 10_000;

function Toast({ offer: { id, message, more, isUnderWay = false, isComingBack = false, onDismiss, endsByItself }, onUndo }: { offer: UndoOffer; onUndo: () => void }) {
  const { t } = useI18n();
  const { nameOf } = useKeyNames();
  const toast = useRef<HTMLDivElement>(null);
  const cameFrom = useRef<Element>(null);
  const [wentOn, setWentOn] = useState(endsByItself);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [remaining, setRemaining] = useState(UNDO_TIME_MS);
  const running = !hovered && !focused && !isUnderWay;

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

  useTimeout(() => onDismiss(id), running && wentOn ? remaining : null);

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
      <Box sx={{ minWidth: 0, flex: 1, overflowWrap: 'anywhere' }}>
        <CutText lines={4} sx={{ fontWeight: 'fontWeightMedium' }}>{message}</CutText>
        {more && <Typography component="div">{more}</Typography>}
      </Box>
      <QuietButton disabled={isComingBack} onClick={() => goBackAnd(onUndo)} sx={{ flexShrink: 0 }}>{t('ui.undo')}</QuietButton>
      <Typography component="kbd" variant="body2" color="textSecondary" sx={{ flexShrink: 0, fontFamily: 'inherit', '@media (pointer: coarse)': { display: 'none' } }}>
        {nameOf('Ctrl+Z')}
      </Typography>
      <IconButton aria-label={t('ui.close')} onClick={() => goBackAnd(() => onDismiss(id))}>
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
function Pile() {
  const place = useToastPlace();
  const offers = useUndoPile();
  const { t } = useI18n();
  const [undone, setUndone] = useState<UndoOffer>();
  const undo = async (offer: UndoOffer) => {
    const answer = offer.onUndo(offer.id);
    if (!answer || await answer !== false) setUndone(offer);
  };
  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const newest = newestOffer();
    if (event.defaultPrevented || !newest || !isUndoKey(event)) return;
    event.preventDefault();
    void undo(newest);
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => onKey(event);
    window.addEventListener('keydown', listen);
    return () => window.removeEventListener('keydown', listen);
  }, []);
  return place && createPortal(
    <Box
      aria-live="polite"
      sx={place === document.body ? ON_THE_PAGE : IN_A_SHEET}
    >
      {undone && <Box component="span" key={undone.owner + undone.id} sx={visuallyHidden}>{t('ui.undone')}</Box>}
      {offers.map((offer) => <Toast key={offer.owner + offer.id} offer={offer} onUndo={() => void undo(offer)} />)}
    </Box>,
    place,
  );
}

/**
 * Offers Undo for what was just done. All that is offered on the page stands in one pile, the newest at the end.
 * Render it all the time, also with no items: a screen reader only announces what is added to a region it knows.
 */
export default function UndoToast(props: UndoToastProps) {
  return useOffers(props) && <Pile />;
}
