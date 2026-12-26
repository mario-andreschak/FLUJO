"use client";

import React, { useRef, useState } from 'react';
import ArrowBackIosNewRounded from '@mui/icons-material/ArrowBackIosNewRounded';
import ArrowForwardIosRounded from '@mui/icons-material/ArrowForwardIosRounded';
import CloseRounded from '@mui/icons-material/CloseRounded';
import DownloadRounded from '@mui/icons-material/DownloadRounded';
import { Dialog, IconButton } from '@mui/material';
import { useI18n } from '@/frontend/contexts/I18nContext';
import CutText from './CutText';
import styles from './Picture.module.css';

interface Shown {
  src: string;
  name: string;
}

const LARGEST = 8;
const ENLARGED = 2.5;
/** A finger that moved less has only touched. */
const TOUCH_MOVES = 10;
const SWIPE_FROM = 60;
const AS_IT_IS = { scale: 1, x: 0, y: 0 };

interface Point {
  x: number;
  y: number;
}

const middleOf = (points: Point[]): Point => ({
  x: points.reduce((sum, { x }) => sum + x, 0) / points.length,
  y: points.reduce((sum, { y }) => sum + y, 0) / points.length,
});
const spreadOf = ([one, other]: Point[]) => other ? Math.hypot(one.x - other.x, one.y - other.y) : 0;

/** Two fingers, the wheel or a double touch enlarge the picture. One finger moves an enlarged one, and otherwise leads to the next. */
function Large({ picture, onStep }: { picture: Shown; onStep: (step: 1 | -1) => void }) {
  const [view, setView] = useState(AS_IT_IS);
  const fingers = useRef(new Map<number, Point>());
  const start = useRef<Point>({ x: 0, y: 0 });
  const stage = useRef<HTMLDivElement>(null);

  /** Whatever lies at `from` lies at `to` afterwards. Something of the picture always stays in the middle. */
  const change = (factor: number, from: Point, to = from) => setView(({ scale, x, y }) => {
    const { left, top, width, height } = stage.current!.getBoundingClientRect();
    const next = Math.min(LARGEST, Math.max(1, scale * factor));
    if (next === 1) return AS_IT_IS;
    const centre = { x: left + width / 2, y: top + height / 2 };
    const moved = (place: number, was: number, is: number, middle: number, room: number) => {
      const limit = room * (next - 1) / 2;
      return Math.min(limit, Math.max(-limit, is - middle - (was - middle - place) * next / scale));
    };
    return { scale: next, x: moved(x, from.x, to.x, centre.x, width), y: moved(y, from.y, to.y, centre.y, height) };
  });

  const lift = ({ pointerId, clientX, clientY }: React.PointerEvent) => {
    const wasAlone = fingers.current.size === 1;
    if (!fingers.current.delete(pointerId) || !wasAlone || view.scale > 1) return;
    const across = clientX - start.current.x;
    if (Math.abs(across) > SWIPE_FROM && Math.abs(across) > Math.abs(clientY - start.current.y)) onStep(across < 0 ? 1 : -1);
  };

  return (
    <div
      ref={stage}
      className={styles.stage}
      onPointerDown={({ pointerId, clientX: x, clientY: y, currentTarget }) => {
        currentTarget.setPointerCapture?.(pointerId);
        fingers.current.set(pointerId, { x, y });
        start.current = fingers.current.size === 1 ? { x, y } : { x: Number.NaN, y: Number.NaN };
      }}
      onPointerMove={({ pointerId, clientX: x, clientY: y }) => {
        if (!fingers.current.has(pointerId)) return;
        const before = [...fingers.current.values()];
        fingers.current.set(pointerId, { x, y });
        const now = [...fingers.current.values()];
        if (now.length === 1 && view.scale === 1) return;
        change(now.length > 1 ? spreadOf(now) / spreadOf(before) : 1, middleOf(before), middleOf(now));
      }}
      onPointerUp={lift}
      onPointerCancel={({ pointerId }) => fingers.current.delete(pointerId)}
      onWheel={({ deltaY, clientX: x, clientY: y }) => change(Math.exp(-deltaY / 300), { x, y })}
      onDoubleClick={({ clientX: x, clientY: y }) => {
        if (Math.abs(x - start.current.x) < TOUCH_MOVES) change(view.scale > 1 ? 1 / view.scale : ENLARGED, { x, y });
      }}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- a picture of a person or an AI has no known size and may be a data URL */}
      <img
        src={picture.src}
        alt={picture.name}
        draggable={false}
        className={styles.large}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
      />
    </div>
  );
}

/** Everything in the same list as this picture, or on the page, in the order it stands there. */
function picturesAround(button: HTMLElement): HTMLElement[] {
  return [...(button.closest('[data-pictures]') ?? document).querySelectorAll<HTMLElement>('button[data-picture]')];
}

const shownIn = (button: HTMLElement): Shown => {
  const { src, alt } = button.querySelector('img')!;
  return { src, name: alt };
};

/** A picture that opens in full size when it is touched, on every device alike. The others around it follow with a swipe or the arrow keys. */
export default function Picture({ src, name, className }: { src: string; name: string; className?: string }) {
  const { t } = useI18n();
  const [around, setAround] = useState<{ pictures: Shown[]; at: number }>();
  const shown = around?.pictures[around.at];
  const step = (by: 1 | -1) => setAround(now => now && now.pictures[now.at + by] ? { ...now, at: now.at + by } : now);
  const arrow = (by: 1 | -1, label: string, icon: React.ReactNode) => around?.pictures[around.at + by] && (
    <IconButton className={by === 1 ? styles.next : styles.previous} aria-label={label} onClick={() => step(by)}>{icon}</IconButton>
  );
  return (
    <>
      <button
        type="button"
        data-picture
        className={styles.small}
        aria-label={t('ui.picture.enlarge', { name })}
        onClick={({ currentTarget }) => {
          const buttons = picturesAround(currentTarget);
          setAround({ pictures: buttons.map(shownIn), at: buttons.indexOf(currentTarget) });
        }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a picture of a person or an AI has no known size and may be a data URL */}
        <img className={className} src={src} alt={name} />
      </button>
      <Dialog
        fullScreen
        open={shown !== undefined}
        onClose={() => setAround(undefined)}
        onKeyDown={({ key }) => {
          if (key === 'ArrowRight') step(1);
          if (key === 'ArrowLeft') step(-1);
        }}
        slotProps={{ paper: { className: styles.page, 'aria-label': shown?.name } }}
      >
        {shown && around && (
          <>
            <div className={styles.row}>
              <CutText className={styles.name}>{shown.name}</CutText>
              <IconButton component="a" href={shown.src} download={shown.name} aria-label={t('ui.picture.download')}><DownloadRounded /></IconButton>
              <IconButton autoFocus aria-label={t('ui.close')} onClick={() => setAround(undefined)}><CloseRounded /></IconButton>
            </div>
            <Large key={around.at} picture={shown} onStep={step} />
            {arrow(-1, t('ui.picture.previous'), <ArrowBackIosNewRounded />)}
            {arrow(1, t('ui.picture.next'), <ArrowForwardIosRounded />)}
          </>
        )}
      </Dialog>
    </>
  );
}
