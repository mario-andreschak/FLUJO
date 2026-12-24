'use client';

import { useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useDetails } from './place';
import styles from './Details.module.css';

const STEP = 16;

/** The edge between talk and panel. Dragging changes only the width; it is saved once, at the end. */
export function Resizer({ page }: { page: RefObject<HTMLDivElement | null> }) {
  const { t } = useI18n();
  const { width, setWidth } = useDetails();
  const [limits, setLimits] = useState({ least: width, most: width });
  const [drag, setDrag] = useState<{ from: number; width: number }>();

  /** Only the styles know how much room the panel has in the layout of this window. */
  const measure = (element: HTMLElement) => {
    const pageStyle = getComputedStyle(page.current!);
    const least = Number.parseFloat(pageStyle.getPropertyValue('--panel-least'));
    const most = Math.max(least, page.current!.clientWidth - Number.parseFloat(pageStyle.getPropertyValue('--talk-least')));
    setLimits({ least, most });
    return { least, most, now: element.parentElement!.getBoundingClientRect().width };
  };
  const within = (wanted: number, { least, most }: typeof limits) => Math.round(Math.min(most, Math.max(least, wanted)));
  const widthAt = (event: PointerEvent) => within(drag!.width + drag!.from - event.clientX, limits);
  const show = (shown: number) => page.current!.style.setProperty('--details-width', `${shown}px`);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { now, ...room } = measure(event.currentTarget);
    const to = { ArrowLeft: now + STEP, ArrowRight: now - STEP, Home: room.least, End: room.most }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    setWidth(within(to, room));
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={t('chat.details.width')}
      aria-valuenow={within(width, limits)}
      aria-valuemin={limits.least}
      aria-valuemax={limits.most}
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
        if (drag) show(widthAt(event));
      }}
      onPointerUp={event => {
        if (drag && event.clientX !== drag.from) setWidth(widthAt(event));
        else show(width);
        setDrag(undefined);
      }}
      onPointerCancel={() => {
        show(width);
        setDrag(undefined);
      }}
    />
  );
}
