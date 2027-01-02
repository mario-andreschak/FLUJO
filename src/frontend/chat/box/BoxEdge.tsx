'use client';

import { useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { useI18n } from '@/frontend/contexts/I18nContext';
import { useSharedUiPreference } from '@/frontend/hooks/useUiPreference';
import styles from './MessageBox.module.css';

const STEP = 26;
/** As high as its text. */
const USUAL = 0;
/** The same as in the styles of the text. */
const LEAST = 46;
const MOST_OF_WINDOW = 0.6;
const HEIGHT = '--text-height';

export const useBoxHeight = () => useSharedUiPreference<number>('flujo-ui:chat:box-height', USUAL);
export const styleOfHeight = (height: number) => height === USUAL ? undefined : { [HEIGHT]: `${height}px` } as CSSProperties;

/** The upper edge of the message box. Dragging changes only the height; it is saved once, at the end. */
export function BoxEdge({ dock, field }: { dock: RefObject<HTMLDivElement | null>; field: RefObject<HTMLElement | null> }) {
  const { t } = useI18n();
  const [height, setHeight] = useBoxHeight();
  const [limits, setLimits] = useState({ least: LEAST, most: Math.max(LEAST, height) });
  const [drag, setDrag] = useState<{ from: number; height: number }>();

  const measure = () => {
    const room = { least: LEAST, most: Math.max(LEAST, Math.floor((window.visualViewport?.height ?? window.innerHeight) * MOST_OF_WINDOW)) };
    setLimits(room);
    return { ...room, now: field.current!.parentElement!.getBoundingClientRect().height };
  };
  const within = (wanted: number, { least, most }: typeof limits) => Math.round(Math.min(most, Math.max(least, wanted)));
  const heightAt = (event: PointerEvent) => within(drag!.height + drag!.from - event.clientY, limits);
  const show = (shown: number) => dock.current!.style.setProperty(HEIGHT, shown === USUAL ? '' : `${shown}px`);

  const keep = (wanted: number) => setHeight(wanted > LEAST ? wanted : USUAL);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { now, ...room } = measure();
    const to = { ArrowUp: now + STEP, ArrowDown: now - STEP, Home: room.least, End: room.most }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    keep(within(to, room));
  };

  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      aria-label={t('chat.box.height')}
      aria-valuenow={within(height, limits)}
      aria-valuemin={limits.least}
      aria-valuemax={limits.most}
      tabIndex={0}
      className={styles.edge}
      onFocus={measure}
      onKeyDown={onKeyDown}
      onDoubleClick={() => setHeight(USUAL)}
      onPointerDown={event => {
        const { now } = measure();
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({ from: event.clientY, height: now });
      }}
      onPointerMove={event => {
        if (drag) show(heightAt(event));
      }}
      onPointerUp={event => {
        if (drag && event.clientY !== drag.from) keep(heightAt(event));
        else show(height);
        setDrag(undefined);
      }}
      onPointerCancel={() => {
        show(height);
        setDrag(undefined);
      }}
    />
  );
}
