'use client';

import { useState, type PointerEvent } from 'react';
import { Box } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';

const KEY_STEP = 24;

/** The edge between a list and its details. It is dragged, or moved with the arrow keys, and a double click gives back the usual width. */
export default function Splitter({ narrowest, keeps, onWidth }: {
  /** The details never get narrower than this. */
  narrowest: number;
  /** What the list beside them keeps. */
  keeps: number;
  /** `isDone` once the person lets go. Without a width it is the usual one again. */
  onWidth: (width: number | undefined, isDone: boolean) => void;
}) {
  const { t } = useI18n();
  const [grip, setGrip] = useState<{ at: number; width: number }>();
  const [room, setRoom] = useState({ now: narrowest, widest: narrowest });
  const measure = (edge: HTMLElement) => {
    const details = edge.closest<HTMLElement>('[data-pane]')!;
    const sides = Number.parseFloat(getComputedStyle(details).marginLeft) || 0;
    const now = details.getBoundingClientRect().width + sides;
    const widest = Math.max(narrowest, details.parentElement!.getBoundingClientRect().width - keeps);
    setRoom({ now: Math.round(now), widest: Math.round(widest) });
    return { now, widest };
  };
  const within = (width: number, widest: number) => Math.round(Math.min(widest, Math.max(narrowest, width)));
  const widthAt = ({ clientX }: PointerEvent, from: NonNullable<typeof grip>) => within(from.width + from.at - clientX, room.widest);
  return (
    <Box
      role="separator"
      aria-orientation="vertical"
      aria-label={t('ui.details.width')}
      aria-valuemin={narrowest}
      aria-valuemax={room.widest}
      aria-valuenow={room.now}
      tabIndex={0}
      data-moving={grip ? true : undefined}
      onFocus={event => measure(event.currentTarget)}
      onPointerDown={event => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setGrip({ at: event.clientX, width: measure(event.currentTarget).now });
      }}
      onPointerMove={event => { if (grip) onWidth(widthAt(event, grip), false); }}
      onPointerUp={event => {
        if (grip && event.clientX !== grip.at) onWidth(widthAt(event, grip), true);
        setGrip(undefined);
      }}
      onPointerCancel={() => setGrip(undefined)}
      onDoubleClick={() => onWidth(undefined, true)}
      onKeyDown={event => {
        const { now, widest } = measure(event.currentTarget);
        const next = { ArrowLeft: now + KEY_STEP, ArrowRight: now - KEY_STEP, Home: narrowest, End: widest }[event.key];
        if (next === undefined) return;
        event.preventDefault();
        const width = within(next, widest);
        setRoom({ now: width, widest: Math.round(widest) });
        onWidth(width, true);
      }}
      sx={{
        position: 'absolute',
        insetBlock: 0,
        left: -7,
        width: 13,
        zIndex: 1,
        cursor: 'col-resize',
        touchAction: 'none',
        '&::after': { content: '""', position: 'absolute', insetBlock: 0, left: 5, width: 3, bgcolor: 'transparent' },
        '&:hover::after, &[data-moving]::after, &:focus-visible::after': { bgcolor: 'primary.main' },
        '&:focus-visible': { outline: 'none' },
      }}
    />
  );
}
