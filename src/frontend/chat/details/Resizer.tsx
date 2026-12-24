'use client';

import { useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDetails } from './place';
import styles from './Details.module.css';

const STEP = 16;
/** The same widths stand in Details.module.css, so a narrower window never needs the saved width changed. */
const MIN_PANEL = 320;
const MIN_TALK = 420;

/** The edge between talk and panel. Dragging changes only the width; it is saved once, at the end. */
export function Resizer({ page }: { page: RefObject<HTMLDivElement | null> }) {
  const { t } = useI18n();
  const { width, setWidth } = useDetails();
  const [most, setMost] = useState(width);
  const [drag, setDrag] = useState<{ from: number; width: number }>();

  const measure = (element: HTMLElement) => {
    const room = Math.max(MIN_PANEL, page.current!.clientWidth - MIN_TALK);
    setMost(room);
    return { room, now: element.parentElement!.getBoundingClientRect().width };
  };
  const within = (wanted: number, room: number) => Math.round(Math.min(room, Math.max(MIN_PANEL, wanted)));
  const widthAt = (event: PointerEvent) => within(drag!.width + drag!.from - event.clientX, most);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { room, now } = measure(event.currentTarget);
    const to = { ArrowLeft: now + STEP, ArrowRight: now - STEP, Home: MIN_PANEL, End: room }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setWidth(within(to, room));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('chat.details.width')}
      aria-valuenow={Math.min(width, most)}
      aria-valuemin={MIN_PANEL}
      aria-valuemax={most}
      tabIndex={0}
      className={styles.resizer}
      onFocus={event => measure(event.currentTarget)}
      onKeyDown={onKeyDown}
      onPointerDown={event => {
        const { now } = measure(event.currentTarget);
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ from: event.clientX, width: now });
      }}
      onPointerMove={event => {
        if (drag) page.current!.style.setProperty('--details-width', `${widthAt(event)}px`);
      }}
      onPointerUp={event => {
        if (drag) setWidth(widthAt(event));
        setDrag(undefined);
      }}
      onPointerCancel={() => {
        page.current!.style.setProperty('--details-width', `${width}px`);
        setDrag(undefined);
      }}
    />
  );
}
